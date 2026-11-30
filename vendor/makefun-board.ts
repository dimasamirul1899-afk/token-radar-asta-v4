// Build the makefun/dossier/v1 artifact using only Node's standard library.
// The scorer reconstructs this artifact from dashboard/ and screenshots/ and
// compares its bytes. Keep ordering, canonical JSON and UTF-8 budgets stable.
// Screenshot and dashboard caps reject inputs; only text_max_bytes changes text.
// Source sections are included in path order. At the first overflow, retain the
// largest complete-line prefix that fits with its fence and omission notices.
// Filesystem checks deliberately reject links and unsupported dashboard entries.

import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { join } from 'node:path';

export const DOSSIER_SCHEMA = 'makefun/dossier/v1';
export const DOSSIER_MAX_BYTES = 4 * 1024 * 1024;
export const DOSSIER_MAX_IMAGES = 8;
export const PLAIN_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
export const TEXT_FILE = /\.(?:html|css|js|json|mjs|svg|md|txt)$/;

export interface DossierCaps {
  text_max_bytes: number;
  screenshots?: { max: number; max_bytes: number };
  dashboard?: { max_files: number; max_bytes: number };
}

export class DossierError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DossierError';
  }
}

// Resolve caps before touching the dashboard, then load images before source text.
export function buildDossier(dir: string, caps: DossierCaps): Uint8Array {
  const limits = resolveCaps(caps);
  const files = scanDashboard(join(dir, 'dashboard'), limits.dashboardLimits);
  const images = collectImages(join(dir, 'screenshots'), limits.imageCountLimit, limits.imageSizeLimit);
  const text = renderSource(dir, files, limits.max);
  const doc = { schema: DOSSIER_SCHEMA, cover: 0, text, images };
  const bytes = Buffer.from(canonicalJson(doc), 'utf8');
  if (bytes.length > DOSSIER_MAX_BYTES) throw new DossierError(`buildDossier: the dossier is ${bytes.length} bytes, over the ${DOSSIER_MAX_BYTES} one holds`);
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length);
}

const digestBytes = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const compareNames = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const utf8Size = (s: string): number => Buffer.byteLength(s, 'utf8');

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_MAGIC = [0xff, 0xd8, 0xff];

const hasSignature = (bytes: Uint8Array, magic: readonly number[]): boolean => bytes.length >= magic.length && magic.every((b, i) => bytes[i] === b);

function readBoundedFile(path: string, cap: number, what: string): Uint8Array {
  // Check both the directory entry and the opened descriptor to bound the read.
  let size: number;
  try {
    const st = lstatSync(path);
    if (!st.isFile()) throw new DossierError(`buildDossier: ${what} is not a regular file`);
    size = st.size;
  } catch (err) {
    if (err instanceof DossierError) throw err;
    throw new DossierError(`buildDossier: ${what} cannot be read`);
  }
  if (size > cap) throw new DossierError(`buildDossier: ${what} is ${size} bytes, over the ${cap} a dossier reads`);
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    throw new DossierError(`buildDossier: ${what} is not a regular file`);
  }
  try {
    const now = fstatSync(fd).size;
    if (now > cap) throw new DossierError(`buildDossier: ${what} is ${now} bytes, over the ${cap} a dossier reads`);
    const buf = Buffer.alloc(now);
    let at = 0;
    while (at < buf.length) {
      const n = readSync(fd, buf, at, buf.length - at, at);
      if (n === 0) break;
      at += n;
    }
    return new Uint8Array(buf.buffer, buf.byteOffset, at);
  } finally {
    closeSync(fd);
  }
}

function countLines(bytes: Uint8Array): number {
  if (bytes.length === 0) return 0;
  let n = 0;
  for (const b of bytes) if (b === 0x0a) n++;
  return bytes[bytes.length - 1] === 0x0a ? n : n + 1;
}

function chooseFence(body: string): string {
  let longest = 0;
  for (const run of body.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  return '`'.repeat(Math.max(3, longest + 1));
}

function sourceLanguage(path: string): string {
  const ext = path.slice(path.lastIndexOf('.') + 1);
  return ext === 'mjs' ? 'js' : ext;
}

// Arrays keep their positions; object keys use JavaScript code-unit order.
export function canonicalJson(value: unknown): string {
  if (value === null) return JSON.stringify(value);
  switch (typeof value) {
    case 'boolean':
    case 'string':
      return JSON.stringify(value);
    case 'number':
      if (Number.isFinite(value)) return JSON.stringify(value);
      throw new TypeError(`canonicalJson: ${value} is not a finite number`);
    case 'object': {
      if (Array.isArray(value)) {
        const elements = value.map(item => canonicalJson(item));
        return `[${elements.join(',')}]`;
      }
      const prototype = Object.getPrototypeOf(value);
      if (prototype !== Object.prototype && prototype !== null) {
        throw new TypeError('canonicalJson: only plain objects and arrays');
      }
      const record = value as Record<string, unknown>;
      const members = Object.keys(record).sort(compareNames).map(key => {
        return `${JSON.stringify(key)}:${canonicalJson(record[key])}`;
      });
      return `{${members.join(',')}}`;
    }
    default:
      throw new TypeError(`canonicalJson: a ${typeof value} has no JSON form`);
  }
}

interface DashboardEntry {
  path: string;
  size: number;
}

function scanDashboard(root: string, caps: { max_files: number; max_bytes: number } | null): DashboardEntry[] {
  let st: import('node:fs').Stats;
  try {
    st = lstatSync(root);
  } catch {
    throw new DossierError('buildDossier: no dashboard/ directory: the page and its source are what the judge reads');
  }
  if (!st.isDirectory()) throw new DossierError('buildDossier: dashboard is not a directory');
  const out: DashboardEntry[] = [];
  let bytes = 0;
  const stack: string[] = [''];
  while (stack.length > 0) {
    const rel = stack.pop()!;
    for (const e of readdirSync(rel === '' ? root : join(root, rel), { withFileTypes: true })) {
      const p = rel === '' ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (e.name.startsWith('.')) throw new DossierError(`buildDossier: dashboard/${p} is a dot-directory`);
        stack.push(p);
      } else if (e.isFile()) {
        if (!PLAIN_NAME.test(e.name)) throw new DossierError(`buildDossier: dashboard/${p}: a file's name is letters, digits and . _ -, 1 to 128 characters, not starting with . or -`);
        const size = lstatSync(join(root, p)).size;
        out.push({ path: p, size });
        bytes += size;
        if (caps !== null && out.length > caps.max_files) throw new DossierError(`buildDossier: dashboard/ holds more than the ${caps.max_files} files it may`);
        if (caps !== null && bytes > caps.max_bytes) throw new DossierError(`buildDossier: dashboard/'s files come to more than the ${caps.max_bytes} bytes they may`);
      } else {
        throw new DossierError(`buildDossier: dashboard/${p} is neither a file nor a directory`);
      }
    }
  }
  return out.sort((a, b) => compareNames(a.path, b.path));
}

function resolveCaps(caps: DossierCaps) {
  const max = caps.text_max_bytes;
  if (!Number.isSafeInteger(max) || max <= 0) throw new DossierError(`buildDossier: caps.text_max_bytes must be a positive integer, not ${String(max)}`);

  let imageCountLimit = { n: DOSSIER_MAX_IMAGES, whose: 'a dossier holds' };
  let imageSizeLimit = { n: DOSSIER_MAX_BYTES, whose: 'a dossier holds' };
  if (caps.screenshots !== undefined) {
    const s = caps.screenshots as { max?: unknown; max_bytes?: unknown } | null;
    if (typeof s !== 'object' || s === null) throw new DossierError('buildDossier: caps.screenshots must be an object {max, max_bytes}');
    for (const k of ['max', 'max_bytes'] as const) {
      const v = s[k];
      if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) throw new DossierError(`buildDossier: caps.screenshots.${k} must be a positive integer, not ${String(v)}`);
    }
    if ((s.max as number) < imageCountLimit.n) imageCountLimit = { n: s.max as number, whose: 'caps.screenshots.max allows' };
    if ((s.max_bytes as number) < imageSizeLimit.n) imageSizeLimit = { n: s.max_bytes as number, whose: 'caps.screenshots.max_bytes allows' };
  }
  let dashboardLimits: { max_files: number; max_bytes: number } | null = null;
  if (caps.dashboard !== undefined) {
    const d = caps.dashboard as { max_files?: unknown; max_bytes?: unknown } | null;
    if (typeof d !== 'object' || d === null) throw new DossierError('buildDossier: caps.dashboard must be an object {max_files, max_bytes}');
    for (const k of ['max_files', 'max_bytes'] as const) {
      const v = d[k];
      if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) throw new DossierError(`buildDossier: caps.dashboard.${k} must be a positive integer, not ${String(v)}`);
    }
    dashboardLimits = { max_files: d.max_files as number, max_bytes: d.max_bytes as number };
  }

  return { max, imageCountLimit, imageSizeLimit, dashboardLimits };
}

interface ImageLimit {
  n: number;
  whose: string;
}

function collectImages(shotsDir: string, imageCountLimit: ImageLimit, imageSizeLimit: ImageLimit) {
  let screenshotNames: string[];
  try {
    screenshotNames = readdirSync(shotsDir, { withFileTypes: true })
      .filter((e) => e.isFile() && !e.name.startsWith('.'))
      .map((e) => e.name)
      .sort(compareNames);
  } catch (err) {
    if ((err as { code?: string }).code === 'ENOENT') throw new DossierError('buildDossier: no screenshots/ directory: the first screenshot is the cover');
    throw new DossierError('buildDossier: screenshots/ cannot be read');
  }
  if (screenshotNames.length === 0) throw new DossierError('buildDossier: screenshots/ holds no image: the first is the cover');
  if (screenshotNames.length > imageCountLimit.n) throw new DossierError(`buildDossier: screenshots/ holds ${screenshotNames.length} files, over the ${imageCountLimit.n} ${imageCountLimit.whose}`);
  const images = screenshotNames.map((name) => {
    if (!PLAIN_NAME.test(name)) throw new DossierError(`buildDossier: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters, not starting with . or -`);
    const bytes = readBoundedFile(join(shotsDir, name), imageSizeLimit.n, `screenshots/${name}`);
    const media_type = hasSignature(bytes, PNG_MAGIC) ? 'image/png' : hasSignature(bytes, JPEG_MAGIC) ? 'image/jpeg' : null;
    if (media_type === null) throw new DossierError(`buildDossier: screenshots/${name} is neither a PNG nor a JPEG`);
    return { name, media_type, sha256: digestBytes(bytes), base64: Buffer.from(bytes).toString('base64') };
  });

  return images;
}

interface Section {
  heading: string;
  code: SourceBlock | null;
  size: number;
  bytes: number;
}

// Decode only source files, and choose a fence that cannot close inside the body.
function prepareSection(root: string, entry: DashboardEntry): Section {
  const content = readBoundedFile(join(root, entry.path), DOSSIER_MAX_BYTES, `dashboard/${entry.path}`);
  const lines = countLines(content);
  const heading = `### ${entry.path}\n\n${content.length} bytes, ${lines} line${lines === 1 ? '' : 's'}\n\n`;
  if (content.length === 0) {
    return { heading, code: null, size: utf8Size(heading), bytes: 0 };
  }
  const text = new TextDecoder('utf-8').decode(content);
  const fence = chooseFence(text);
  const lang = sourceLanguage(entry.path);
  const block = `${fence}${lang}\n${text}${text.endsWith('\n') ? '' : '\n'}${fence}\n\n`;
  const encodedSize = utf8Size(block);
  return {
    heading,
    code: { bytes: content, text, fence, lang, block, encodedSize, lines },
    size: utf8Size(heading) + encodedSize,
    bytes: content.length,
  };
}

function renderSource(dir: string, files: DashboardEntry[], max: number): string {
  const head = [
    '## Dashboard',
    '',
    `Files: ${files.length} (${files.reduce((n, f) => n + f.size, 0)} bytes)`,
    ...files.map((f) => `- ${f.path} (${f.size} bytes)`),
    '',
    '## Source',
    '',
    '',
  ].join('\n');
  const shown = files.filter((f) => TEXT_FILE.test(f.path));
  const sections = shown.map(entry => prepareSection(join(dir, 'dashboard'), entry));
  // Each slot excludes its own section: only later source files count here.
  const remainingBytes = new Array<number>(sections.length + 1).fill(0);
  for (let k = sections.length - 1; k >= 0; k--) remainingBytes[k] = remainingBytes[k + 1]! + (k + 1 < sections.length ? sections[k + 1]!.bytes : 0);

  const cutLine = (count: number, bytes: number): string => `[Cut at ${max} bytes: ${count} file${count === 1 ? '' : 's'} and ${bytes} bytes left out.]\n`;
  let out = head;
  let used = utf8Size(head);
  if (used + utf8Size(cutLine(0, 0)) > max) throw new DossierError(`buildDossier: caps.text_max_bytes ${max} cannot hold even the Dashboard block and the cut line`);
  let kept = 0;
  for (; kept < sections.length; kept++) {
    const section = sections[kept]!;
    const restCount = sections.length - kept - 1;
    const tail = restCount === 0 ? 0 : utf8Size(cutLine(restCount, remainingBytes[kept]!));
    if (used + section.size + tail > max) break;
    out += section.code === null ? section.heading : `${section.heading}${section.code.block}`;
    used += section.size;
  }
  if (kept < sections.length) {
    const first = sections[kept]!;
    const restCount = sections.length - kept - 1;
    const after = remainingBytes[kept]!;
    const part = first.code === null ? null : truncateSection(first.heading, first.code, max - used, (hidden) => cutLine(restCount, after + hidden));
    out += part ?? cutLine(restCount + 1, after + first.bytes);
  }
  if (utf8Size(out) > max) throw new DossierError(`buildDossier: caps.text_max_bytes ${max} cannot hold even the Dashboard block and the cut line`);

  return out.replace(/\n+$/, '\n');
}

interface SourceBlock {
  bytes: Uint8Array;
  text: string;
  fence: string;
  lang: string;
  block: string;
  encodedSize: number;
  lines: number;
}

// Evaluate every possible prefix: omission notices can change size as counts shrink.
// Track original byte offsets separately from decoded UTF-8 lengths.
function truncateSection(
  heading: string,
  code: SourceBlock,
  room: number,
  tail: (hidden: number) => string,
): string | null {
  const total = code.lines;
  const decodedLines = code.text.split('\n');
  const opening = `${code.fence}${code.lang}\n`;
  const closing = `${code.fence}\n\n`;
  const omitted = (retained: number): string =>
    `[${total - retained} of this file's ${total} lines not shown.]\n`;
  const framingBytes = utf8Size(heading) + utf8Size(opening) + utf8Size(closing);
  let selectedLines = 0;
  let selectedRawEnd = 0;
  let prefixBytes = 0;
  let rawEnd = 0;
  for (let retained = 1; retained < total; retained += 1) {
    prefixBytes += utf8Size(decodedLines[retained - 1]!) + 1;
    rawEnd = code.bytes.indexOf(0x0a, rawEnd) + 1;
    const required = framingBytes + prefixBytes + utf8Size(omitted(retained))
      + utf8Size(tail(code.bytes.length - rawEnd));
    if (required <= room) {
      selectedLines = retained;
      selectedRawEnd = rawEnd;
    }
  }
  if (selectedLines === 0) return null;
  const prefix = decodedLines.slice(0, selectedLines).map(line => `${line}\n`).join('');
  return `${heading}${opening}${prefix}${closing}${omitted(selectedLines)}${tail(code.bytes.length - selectedRawEnd)}`;
}
