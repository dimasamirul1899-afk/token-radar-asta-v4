# Token Radar — Radar 5

[![make.fun](https://make.fun/badge/token-radar-01.svg)](https://make.fun/c/token-radar-01)
[![Rank](https://make.fun/badge/token-radar-01/dimasamirul1899-afk/token-radar-asta-v4/rank.svg)](https://make.fun/c/token-radar-01)
[![Reward](https://make.fun/badge/token-radar-01/dimasamirul1899-afk/token-radar-asta-v4/reward.svg)](https://make.fun/c/token-radar-01)

A deterministic offline radar covering all 758 snapshot protocols. Pre-token and recorded-token views share global implied-value ranks. All forty watchlist protocols are included.

Run with Node 22.18 or later:

```sh
MAKEFUN_OUTPUT_DIR=output node main.ts --input /path/to/snapshot.json
python3 -m http.server 8080 --directory output
```

Open `/dashboard/?view=board`, `/dashboard/?view=detail&slug=SLUG`, or `/dashboard/?view=filtered&category=CATEGORY` on the local server.

Model: TVL × median live market-cap/TVL (category with at least three usable peers, global otherwise; clamp 0.05–1.50) × relative momentum (0.70–1.60) × listing-age window (0.70→1.00→0.80) × category TVL percentile (0.80–1.20) × conviction (0.85 with fewer than three category peers). Dates use civil-day arithmetic against snapshot `as_of`. Missing ages use the median known age; null growth is zero.

The board supports every factor sort, name/slug search, chain/category filters, token tabs, a watchlist toggle and pagination. Each protocol has all peer ratios and eight category-aware steps with gas, capital and time estimates. These estimates imply neither a token launch nor incentive eligibility.

`lib/model.ts` owns scoring and farm plans; `main.ts` validates ranks/coverage/plans and writes the board, shared data and dossier; `dashboard/` holds the offline interface; `screenshots/` contains locally captured browser views. The vendor dossier builder and anchor files are unchanged. Built output is excluded from git.
