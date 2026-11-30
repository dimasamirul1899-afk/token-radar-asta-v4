import {readFileSync,writeFileSync,mkdirSync,cpSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildRadar} from './lib/model.ts';
import {buildDossier} from './vendor/makefun-board.ts';
const root=fileURLToPath(new URL('.',import.meta.url));
const arg=(key,fallback)=>{const i=process.argv.indexOf('--'+key);return i<0?fallback:process.argv[i+1];};
const input=arg('input','/input/snapshot.json');
const out=arg('output',process.env.MAKEFUN_OUTPUT_DIR??'/output');
const snapshot=JSON.parse(readFileSync(input.endsWith('.json')?input:join(input,'snapshot.json'),'utf8'));
const radar=buildRadar(snapshot);
// Refuse incomplete or malformed output before publishing any artifact.
const slugs=new Set(radar.rows.map(r=>r.slug));
if(slugs.size!==snapshot.protocols.length || snapshot.watchlist.some(s=>!slugs.has(s))) throw new Error('Coverage mismatch');
for(const [i,r] of radar.rows.entries()) {
  if(r.rank!==i+1 || !Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd<1 || (i>0 && r.implied_value_usd>radar.rows[i-1].implied_value_usd)) throw new Error('Invalid ranking');
  if(r.farm_steps.length<3 || r.farm_steps.length>12 || r.farm_steps.some(s=>s.trim().length<20 || s.trim().length>600)) throw new Error('Invalid farm plan');
}
mkdirSync(out,{recursive:true});
writeFileSync(join(out,'board.json'),JSON.stringify({rows:radar.rows})+'\n');
writeFileSync(join(out,'data.js'),'window.RADAR='+JSON.stringify(radar)+';\n');
for(const folder of ['dashboard','screenshots']) cpSync(join(root,folder),join(out,folder),{recursive:true});
writeFileSync(join(out,'dossier.json'),buildDossier(out,{text_max_bytes:65536}));
console.log(`Radar 5: ${radar.rows.length} rows written to ${out}`);
