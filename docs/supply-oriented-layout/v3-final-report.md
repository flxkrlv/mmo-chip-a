# Placement v3 static benchmark — Gate A–F handoff report

Date: 2026-12-31. Local work on branch
`feature/placement-v3-static-benchmark` in both NetlistDraw and MMO-CHIP-A.
No push, merge, npm publication, deploy, GitHub Pages update or public default
switch was performed. The v3 placement is now the requested semantic path when
`layoutShape` is set (MMO Layout shape Analog/Compact/Wide/Custom), while a
fresh MMO install still defaults to Legacy and NetlistDraw/React callers that
omit `layoutShape` keep the old path. Manual owner acceptance is pending.

This report is the Gate F handoff. The previous v2 report is unchanged at
[`final-report.md`](final-report.md); v2 limitations remain in
[`limitations.md`](limitations.md).

## 1. Repositories, commits and versions

| Repository | Branch | Base commit | Final local code commit |
| --- | --- | --- | --- |
| NetlistDraw | `feature/placement-v3-static-benchmark` | `70ebc32c4ac669a74a6faa653f05648663fd308e` | `fa6e9495862de091a516f1dec068a04e9df93c38` |
| MMO-CHIP-A | `feature/placement-v3-static-benchmark` | `3896e72741585dd6f95a1886552a8e219ce3207a` | `b31bb676194deefbe1fdb5e8f721be8c114f16a7` |

MMO code commit `b31bb67` is the Gate F tooling commit plus a one-line-ending
fix in `manifest.ts` (`b31bb67` has parent `27ad539`; the benchmark summary
records `b31bb67`). Documentation is committed separately after the code.

Versions and built/local-link hashes (the linked `node_modules/netlistdraw`
and `node_modules/@netlistdraw/react` copy is byte-identical to the local
builds):

| Item | Version / size | SHA-256 |
| --- | --- | --- |
| MMO-CHIP-A | `2.3.0` | code commit `b31bb676194deefbe1fdb5e8f721be8c114f16a7` |
| NetlistDraw core (`netlistdraw`) | `0.2.3`, `dist/index.js` 511,453 B | `c80e670bfc60f9dffd578e808e8fdd2b79e896659fda802315ec15d841c6e751` |
| NetlistDraw core Node entry | `dist/node.js` 493,787 B | `62dfd756ae3d498cbef1084d74885ed449ef160089aa4e3e0f7451c67a5b16ca` |
| `@netlistdraw/react` | `0.2.5`, `dist/index.js` 89,980 B | `caee964fb3ba88a403e5a08609049ad77d3c9678c10b2d8a7de9240caa4fc9f1` |
| Demo manifest (`manifest.json`, 16,271 B) | `placement-v3-demo-manifest/v1` | `5c9b0b52b3a74b247dd88e54fa1048eeb27cbf5063fb4425daff43b629b5a8e6` |
| Frozen criteria (`criteria.json`, 6,879 B) | Gate E criteria | `a836fb18bb02ff8be3a60cb4b67485e019a3d2d3ae99625a5744ad69cba347a6` |
| Portable gallery ZIP | 2.43 MB, 983 files | `9daa488684b2aae37d321a0a64a52355c0d2e384ae583ea1d210e645f733f91f` |

`manifestSha256` in `criteria.json` matches the manifest hash above
(`manifestShaMatchesCriteria: true`).

## 2. Commands and reproducibility

Run from the MMO-CHIP-A repository root (Node 24.x, npm workspaces). Clear
`JWT_SECRET` and `MMOCHIP_TOKEN` before `npm test` if they are set in the shell.

| Purpose | Command |
| --- | --- |
| One-command clean-copy gallery build (checks deps, finds NetlistDraw, builds/link packages if needed, manifest check, full generate, verify, ZIP) | `npm run benchmark:v3:build` |
| Full static gallery generation (21 demos + 18 historical + 28 fixtures) | `npm run benchmark:v3:generate` |
| Fast demo-only generation (21 demos) | `npm run benchmark:v3:demo` |
| Published-composition / manifest / HTML / SVG verification | `npm run benchmark:v3:verify` |
| Portable ZIP + unpack-in-fresh-directory verify | `npm run benchmark:v3:zip` |
| Real-browser QA from a moved `file://` copy and loopback | `npm run benchmark:v3:qa` |
| Gate D1 browser integration test (real MMO frontend + Strict failures) | `npm run benchmark:v3:d1` |
| Frozen manifest reconstruct/check | `npm run benchmark:v3:manifest` |
| Full Gate E benchmark (writes gitignored `results/` + compact `summary.json`) | `npm run benchmark:v3:benchmark` |
| Re-summarize after trigger/sweep explanation edits | `npx tsx benchmarks/placement-v3-static/benchmark.ts --finalize` |
| Recompute D2 evidence | `npx tsx benchmarks/placement-v3-static/d2-evidence.ts` |
| Link local NetlistDraw packages (no lockfile change) | `npm run netlistdraw:link` |
| Rollback check / restore published packages | `npm run netlistdraw:rollback -- --check` / `npm run netlistdraw:rollback` |
| Loopback gallery server (127.0.0.1:4186) / stop | `npm run benchmark:v3:serve` / `npm run benchmark:v3:stop` |
| MMO tests and production build | `npm test`, `npm run build` |
| NetlistDraw tests, typecheck, build | `npm test`, `npm run typecheck`, `npm run build` |

`npm run benchmark:v3:serve` binds `127.0.0.1` only (never `0.0.0.0`), records
PID/port in `benchmarks/placement-v3-static/qa-output/serve.pid.json`, and
`npm run benchmark:v3:stop` stops only the recorded process. Opening
`benchmarks/placement-v3-static/dist/index.html` directly from disk works
without any server and is the primary review path.

Heavy artifacts (`results/`, `qa-output/`, `dist/`, the ZIP) are gitignored
and stay outside git. `summary.json`, `d2-evidence.json`, `manifest.json`,
`criteria.json`, `trigger-analysis.json`, `sweep-explanations.json`, the
generator and checks are committed. Provenance in committed JSON is sanitized
(no absolute workspace paths); `linkedPath` is recorded as
`node_modules/netlistdraw`.

## 3. Static gallery paths and direct links

Generated locally (not committed):

- Gallery index: `benchmarks/placement-v3-static/dist/index.html`
- Portable ZIP: `benchmarks/placement-v3-static/placement-v3-static.zip`
- Unpacked verification copy: `benchmarks/placement-v3-static/qa-output/unpacked/index.html`
- Moved-directory browser QA report: `benchmarks/placement-v3-static/qa-output/browser-qa.json`
- D1 browser report: `benchmarks/placement-v3-static/qa-output/browser-d1.json`

Direct detail pages under `benchmarks/placement-v3-static/dist/details/`:

- p17: [`details/p17-fully-diff-ota-cmfb.html`](../../benchmarks/placement-v3-static/dist/details/p17-fully-diff-ota-cmfb.html)
- p19: [`details/p19-dual-domain-ota-pair.html`](../../benchmarks/placement-v3-static/dist/details/p19-dual-domain-ota-pair.html)
- LM2937: [`details/lm2937-hierarchy.html`](../../benchmarks/placement-v3-static/dist/details/lm2937-hierarchy.html)
- AMSchem Bandgap 14: [`details/amschem-bandgap-14.html`](../../benchmarks/placement-v3-static/dist/details/amschem-bandgap-14.html)
- Worst crossing regression (AMSchem LDO medium 02): [`details/amschem-ldo-medium-02.html`](../../benchmarks/placement-v3-static/dist/details/amschem-ldo-medium-02.html)
- Worst width regression (p06-par-32-d2): [`details/p06-par-32-d2.html`](../../benchmarks/placement-v3-static/dist/details/p06-par-32-d2.html)
- Methodology: [`methodology.html`](../../benchmarks/placement-v3-static/dist/methodology.html)
- Regression page: [`regression.html`](../../benchmarks/placement-v3-static/dist/regression.html)

Gallery verified counts: 181 HTML pages, 664 SVG files, 67 item JSONs, 67 exact
source copies, 44 detail pages, 7,675 relative links; 21 demos are shown
separately from 18 historical and 28 fixture circuits. Browser QA ran from a
moved copy of the unpacked ZIP with JavaScript off and network blocked:
181/181 HTML loaded via `file://`, 664/664 SVG measured, 36 zoom combinations
(100/200/400% at 1366×768 and 1920×1080), 24 screenshots, 7 loopback paths,
0 failures and 0 warnings. HTML has no scripts, no CDN, no web fonts, no
canvas or raster images and no `fetch`; each SVG has a finite viewBox, explicit
width/height, escaped text and internal references only.

Known non-failing verify warning: `p18-ladder-30-taps auto (As in demo,
elk/legacy): 1 check issue(s): foreign contacts 10` (legacy ELK path, reported
as a warning; 0 failures).

## 4. Gate A–F implementation summary

- **Gate A — demo registry and manifest.** Shared Node/web registry in
  NetlistDraw `packages/core/src/demoRegistry.ts` (21 public demos; 2 inline
  built-ins, 10 repository examples, 9 AMSchem Spectre). `manifest.json`
  records id, display name, order, source, SHA-256, format, top subcircuit,
  hierarchy, component counts, provenance and license. Completeness and input
  byte checks are in `benchmarks/placement-v3-static/manifest.ts` and
  `verify.mjs`; 18 historical + 28 fixtures stay separate. Public inputs and
  `17-invalid-models` were not modified.
- **Gate B — static gallery.** Self-contained HTML/CSS/SVG generated from final
  rendered scenes, with schema pages, 1:1 wide pages, details pages, exact
  source copies, JSON, methodology and regression pages. Separate "As in demo"
  Auto mode; detail pages cover Analog/Compact/Wide, Global/Distributed/Auto
  rails, OP Off/Low/Balanced/High, Soft/Strict R→R−1, 14×8 sweep 20..1,
  p15/p17/p19/p23/p26/p27/p28/p12, mandatory/worst regressions and direct
  links. The full sweep is not in the start DOM.
- **Gate C — v3 placement.** `semanticV3.ts` + `placementV3.ts`: no modulo or
  band folding; group-based 2D packing with occupied interval maps, keepouts,
  rails and locks; multiple candidate orders; deterministic refinement (85
  accepted moves of 4,243, including 19 swaps); 3–5 diverse finalists plus
  control, all routed; search rows above natural rows; distinct normalized
  geometries; inactive limit returns the identical scene/backend; Wide/Compact/
  Analog distinctions covered by tests. `placementVersion: "v2"` reproduces
  the frozen v2 solver for comparison; omitted `layoutShape` remains legacy.
- **Gate D — guards, diagnostics and OP relations.** Shared React
  `layoutGuard.ts` and MMO `analogLayoutGuard.ts` prevent Strict failures from
  mutating the scene, manual coordinates, orientations, wires, locks, zoom,
  pan, selection, undo/redo or persisted state; DUT-switch failures show only
  an explicit non-persisted preview. Strict taxonomy distinguishes
  `proven-conflict`, `search-exhausted`, `missing-locked-coords` and
  unsupported backend; `measuredRows` is measured on the final scene. OP
  graph refinement uses terminal roles/kinds/fanout (fanout 8/9 evidence),
  Low vs Balanced evidence is recorded, p22 + two more and p28 3→4 analysis
  are in `d2-evidence.json` (22/22 checks), the same independent relation
  denominator is used for Off/Balanced, and no cross-instance or cross-domain
  relations leak. p21 uses a corrected synthetic VSRC deck
  (`p21-plusminus-reference.sp`) with the original failing deck preserved as
  `p21-plusminus-reference.original-failing.sp`. Rails v3 Auto picks global
  for a single confirmed domain and local/distributed for multi-domain or
  ambiguous cases, with per-net reasons and explicit priority; Vref/boosted
  gates are not supplies.
- **Gate E — frozen methodology and benchmark.** Criteria and manifest were
  frozen before tuning (hashes above). Separate sets are reported for Demo
  (with origin and complexity), historical 18, fixtures 28, passive 5,
  synthetic/stress 25, fixed Large Analog `{p19,p23,p25,p26,p27,p28}`,
  extended `+p15,p17`, old 17 reproduction only, and balanced OP fixed 9. p15
  and p23 are not blind holdouts in v3. Empty sets never pass `every([])`;
  mandatory-mode failures stay in the denominator; zero baselines use absolute
  deltas. Full positive unique sweeps `R+2,R,R−1,R−2,6,4,3,2,1` ran for Soft
  and Strict OP Off and Balanced where available, with jump explanations
  (including old Strict 7→4 actual rows and 6→5) and p12 full 20..1. Every
  >20% length, >50% width or ≥3 crossing trigger is analyzed individually in
  `trigger-analysis.json` (measurements, SVG, cause, rejected alternative,
  useful result; 24/24). Wide parallel branch floors, Balanced violations
  without structural destruction (including zero-error cases), and honest
  failure when unmet are enforced.
- **Gate F — delivery.** One-command build, demo-only generation,
  published-composition verification, tests, local package linking and
  rollback commands; clean-copy build diagnostics; portable ZIP with relative
  links verified after unpack/move; updated docs; no absolute paths in
  committed artifacts; loopback-only server with stop command; MMO and
  NetlistDraw left directly runnable for manual review.

## 5. Gate E results

### 5.1 Verdict

**FAIL (P1) — P0 met (17/17), P1 not met (9/10).** The only failed P1 check is
`fixedLargeAnalogTiming` (placement+routing median v3/legacy = 9.8774 vs
threshold ≤ 2.0). Per the frozen criteria this is reported honestly; v3 stays
experimental and the public default is not switched. Details are in
`benchmarks/placement-v3-static/summary.json` (committed compact summary) and
the heavy `results/` evidence (gitignored).

### 5.2 P0 checks — 17/17 PASS

| # | Check | Result |
| --- | --- | --- |
| 1 | Manifest/criteria hash and inventory | PASS — manifest hash matches criteria; demo=21, historical=18, fixtures=28 |
| 2 | Required sets complete and passing | PASS — 16 required sets (demo N=21, historical N=18, fixtures N=28) |
| 3 | All modes ok and paired | PASS — all 67 circuits have ok legacy/v2/v3 runs and valid pairs |
| 4 | No v3 fallback | PASS — all v2/v3 runs use semantic backend and exact `placementVersion`, no fallback |
| 5 | Zero new electrical errors | PASS — 0 new v3 errors by concrete identity across 67 circuits (v2 also 0, reported separately) |
| 6 | Structure, rails, bulk, groups | PASS — hidden bulk preserved on 67; structural=46, rail=46, semantic groups preserved |
| 7 | Search above natural and refinement | PASS — searched above natural on 66 circuits; >1 distinct geometry on 63; refinement 85/4243 accepted (19 swaps) |
| 8 | Sweep coverage | PASS — 67 v3-ok circuits incl. p12 20..1 and old-v2 p12 reproduction |
| 9 | Inactive limit invariance | PASS — 772 runs identical to unbounded control |
| 10 | Strict no false success | PASS — Strict ok=438, failed=223 (`proven-conflict` 150, `search-exhausted` 73); 0 false successes |
| 11 | `measuredRows` on final scene | PASS — matches `diagnostics.actualRows` for 67 main scenes and 1,099 sweep runs |
| 12 | Soft guard and excess reporting | PASS — excess=275, all 275 warned; 23 guard rejections across 13 circuits; selected never rejected |
| 13 | p12 no 16→15 jump | PASS — p12 v3 Off/Balanced 16→15 has no row jump, worsening or Soft status change |
| 14 | Transition explanations | PASS — 115/115 required transitions explained (145 total: status 101, normal 31, jump 12, reversal 1) |
| 15 | OP Balanced evidence | PASS — new-model improvements=6, aggregate violations 65→32; global effect proven for p14, p19, p22, p23, p25, p26, p27; p22+2=true; p28=true |
| 16 | Control reference remeasured | PASS — v2/legacy median six=1.3944 (expected 1.39); historical18 median=1.1315; p12 legacy/v2=15158/13428 |
| 17 | Determinism (3 runs) | PASS — 67 circuits identical across main, second in-process and fresh-process runs |

### 5.3 P1 checks — 9/10 PASS, 1 honest FAIL

| Check | Result | Measured |
| --- | --- | --- |
| Fixed Large Analog length | PASS | median v3/legacy 0.9935 (≤1.10), 6/6 |
| Fixed Large Analog crossings | PASS | sum 229 vs legacy 253 = 0.9051 (≤1.10); v2 sum 222 |
| Fixed Large Analog timing | **FAIL** | placement+routing median v3/legacy 9.8774 (≤2.0); v2/legacy 1.3876; v3/v2 5.7043; 5 repeats after warm-up |
| Trigger analysis | PASS | 24/24 have cause/rejected alternative/useful result and valid legacy/v2/v3 SVG |
| Demo improvements and worst cases | PASS | N=21, pass=true, improvements=10, worst cases listed=5 |
| Extended Large Analog improvements/worst | PASS | N=8, pass=true, improvements=4, worst cases listed=5 |
| Wide parallel branch floors | PASS | 12/12 circuits, shape ok, rows ≤ branch depth |
| Balanced reduces violations and preserves structure | PASS | 65→32, improvements=6, structure intact=true, zero-error cases reported separately (1) |
| Old 17 reproduction only | PASS | N=17/17, pass=true; never used for P1 Large Analog |
| Passive and synthetic separate | PASS | passive N=5 pass=true; synthetic/stress N=25 pass=true |

Timing detail (ms, median of 5 repeats after 1 warm-up; placement+routing sum):

| Circuit | Legacy | v2 | v3 | v3/legacy |
| --- | --- | --- | --- | --- |
| p19-dual-domain-ota-pair | 32.27 | 62.41 | 286.59 | 8.88 |
| p23-large-ota-bias-mirror-60 | 23.70 | 32.46 | 285.33 | 12.04 |
| p25-miller-ota-bias-bank | 10.38 | 14.59 | 112.87 | 10.87 |
| p26-bandgap-buffer | 13.36 | 12.28 | 39.07 | 2.92 |
| p27-four-channel-diff-bank | 14.18 | 17.66 | 65.80 | 4.64 |
| p28-cascode-mirror-bank6 | 6.84 | 11.11 | 75.73 | 11.07 |

The slowdown is dominated by v3 searching/routing several 2D candidates on
large analog circuits; the threshold and criteria were not changed to force a
pass. A safe optimization was not attempted before handoff, so this remains a
known residual P1 failure for owner review.

### 5.4 Set summaries (length = merged collinear wire length; ratios are v3 over legacy unless noted)

| Set | N | v3/legacy median length | v3/v2 median length | v3/legacy sum length | v3/legacy sum crossings | v3/legacy sum width | Improvements |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Demo | 21 | 1.0122 | 0.8136 | 0.9851 | 1.7857 | 0.8006 | 10 |
| Historical 18 | 18 | 1.0549 | 0.9633 | 0.9699 | 1.2692 | 0.7608 | 7 |
| Fixtures 28 | 28 | 0.9556 | 0.8420 | 0.9560 | 0.9670 | 1.1979 | 18 |
| Fixed Large Analog | 6 | 0.9934 | 0.6942 | 1.0165 | 0.9051 | 1.2914 | 3 |
| Extended Large Analog | 8 | 0.9934 | 0.6660 | 1.0158 | 0.9967 | 1.2469 | 4 |
| Old 17 (reproduction only) | 17 | 0.9440 | 0.8077 | 0.9647 | 0.8832 | 1.3841 | 11 |
| Balanced OP fixed | 9 | 0.9160 | 0.7571 | 0.9905 | 0.9309 | 1.1008 | 6 |
| Passive networks | 5 | 0.8170 | 0.7881 | 0.7177 | 1.6667 | 0.5263 | 3 |
| Synthetic/stress | 25 | 0.9812 | 1.0000 | 0.8996 | 0.7250 | 1.1770 | 14 |

Demo breakdown: origins `builtin-inline` N=2, `repository-example` N=10,
`amschem-spectre` N=9; complexity small N=12, medium N=7, large N=2; complex
rule (hierarchy blocks > 0 or components ≥ 10) N=11. Demo sums: length
83,696.67 → 102,231.67 (v2) → 82,451.67 (v3); width 21,819 → 24,919 → 17,469;
crossings 56 → 73 → 100. Historical sums: length 47,911 → 53,801 → 46,471;
crossings 26 → 32 → 33; width 15,760 → 16,730 → 11,990. Fixtures sums: length
284,711 → 361,651 → 272,191; crossings 364 → 312 → 352; width 41,490 →
72,480 → 49,700. Fixed Large Analog sums: length 132,748 → 194,498 → 134,938;
crossings 253 → 222 → 229; width 11,290 → 27,720 → 14,580.

Note that aggregate Demo crossings rise 56→100 even though median/sum length
and width improve, driven by the AMSchem/LDO and similar cases listed in the
trigger analysis; this is a visible trade-off, not hidden.

### 5.5 Control reference table (measured legacy / v2 / v3)

Rows shown are `length / rows / width / crossings`; expected values are kept in
`summary.json` `control.rows`. Differences are reported, not tuned away.

| Circuit | Expected (legacy/v2 length, rows, width) | Measured legacy | Measured v2 | Measured v3 |
| --- | --- | --- | --- | --- |
| p15-folded-cascode-ota | 11684/16384, 8/4, 1210/2820 | 11684 / 8 / 1210 / 16 | 16114 / 4 / 2820 / 20 | 10014 / 5 / 1080 / 27 |
| p17-fully-diff-ota-cmfb | 13546/24096, 7/3, 1030/3720 | 13516 / 7 / 1030 / 34 | 24176 / 3 / 3720 / 28 | 15496 / 6 / 1210 / 46 |
| p19-dual-domain-ota-pair | 32280/62070, 13/3, 2100/6600 | 33710 / 12 / 1800 / 77 | 61410 / 3 / 6600 / 92 | 39950 / 6 / 2700 / 70 |
| p23-large-ota-bias-mirror-60 | 32504/44174, 7/3, 3550/7680 | 32504 / 7 / 3550 / 43 | 44294 / 3 / 7680 / 31 | 33534 / 6 / 4140 / 50 |
| p25-miller-ota-bias-bank | 16700/23900, 8/3, 1920/3720 | 16700 / 8 / 1920 / 31 | 23980 / 3 / 3720 / 23 | 16950 / 5 / 2520 / 19 |
| p26-bandgap-buffer | 15634/19064, 8/3, 1080/3540 | 14674 / 8 / 1080 / 41 | 19144 / 3 / 3540 / 11 | 11444 / 6 / 1080 / 15 |
| p27-four-channel-diff-bank | 19880/23760, 9/3, 1200/3360 | 19880 / 9 / 1200 / 40 | 23880 / 3 / 3360 / 41 | 18210 / 4 / 1980 / 48 |
| p28-cascode-mirror-bank6 | 15280/21710, 7/3, 1740/2820 | 15280 / 7 / 1740 / 21 | 21790 / 3 / 2820 / 24 | 14850 / 3 / 2160 / 27 |

The v2/legacy median over the six fixed circuits is 1.3944 (expected 1.39),
historical18 median 1.1315, p12 legacy/v2 lengths 15158/13428 — reproducing
the control numbers. p15 v2 length differs by −270 due to the fixture/legacy
control re-measurement noted in `summary.json`; legacy rows and p15 legacy
length are exact.

### 5.6 Trigger analysis, worst cases and regressions

24 triggers were generated by the frozen thresholds (wire length >20% growth
over legacy, bbox width >50% growth, crossings increase ≥3); all 24 have
measurements, valid legacy/v2/v3 SVGs, cause, rejected alternative and useful
result. Representative worst cases:

- **AMSchem LDO medium 02 — crossings 8 → 24 (+16)** (`amschem-ldo-medium-02:crossings`):
  v3 length 10,189 vs legacy 8,704 (+17.1%), v2 12,929; width 1,080 vs
  1,440 vs 2,460; rows 5/3/5. Cause: narrower 2D packed body creates more
  routed crossings; rejected alternative: keep legacy's 1,440 px wide
  single-pass placement or v2's route; useful result: crossing-aware finalist
  penalty is a concrete future target (not added to preserve frozen criteria),
  0 new electrical errors/structural violations. See
  [`dist/details/amschem-ldo-medium-02.html`](../../benchmarks/placement-v3-static/dist/details/amschem-ldo-medium-02.html)
  and local `results/triggers/amschem-ldo-medium-02-{legacy,v2,v3}.svg`.
- **p06-par-32-d2 — bbox width +248.3%** (`p06-par-32-d2:bboxWidth`): legacy
  1,740×1,250, rows 8, crossings 5, length 15,398; v3/v2 6,060×510, rows 2,
  crossings 0, length 15,108. Intended Wide-style trade of rows/crossings for
  width; v3 equals v2 here. See
  [`dist/details/p06-par-32-d2.html`](../../benchmarks/placement-v3-static/dist/details/p06-par-32-d2.html).
- **p17-fully-diff-ota-cmfb — crossings 34 → 46 (+12)**, length 13,516 →
  15,496 (+14.7%), width 1,030 → 1,210 (+17.5%), rows 7→6; v2 had 28
  crossings but 3,720 width and 24,176 length. See
  [`dist/details/p17-fully-diff-ota-cmfb.html`](../../benchmarks/placement-v3-static/dist/details/p17-fully-diff-ota-cmfb.html).
- **p19-dual-domain-ota-pair — length 33,710 → 39,950 (+18.5%)**, width
  1,800 → 2,700 (+50%), crossings 77 → 70 (−7), rows 12→6; v2 was 61,410
  length / 92 crossings / 6,600 width. Worst extended Large Analog length
  case. See
  [`dist/details/p19-dual-domain-ota-pair.html`](../../benchmarks/placement-v3-static/dist/details/p19-dual-domain-ota-pair.html).
- **p27-four-channel-diff-bank — crossings 40 → 48 (+8)**, length 19,880 →
  18,210 (−8.4%), rows 9→4 (improvement list but crossing trigger).
- **p23-large-ota-bias-mirror-60 — crossings 43 → 50 (+7)**, length 32,504 →
  33,534 (+3.2%), rows 7→6.
- **p28 — crossings 21 → 27 (+6)**, length 15,280 → 14,850 (−2.8%), rows 7→3.

Demo improvement cases (10): `amschem-bandgap-15` −2,230, `bandgap` −1,040,
`amschem-dido-medium-02` −640, `two-stage-op-amp` −520, `ldo` −435,
`amschem-comparator-medium-01` −430, `common-source` −180, `cmos-inverter`
−150, `differential-pair` −30, `amschem-comparator-easy-03` −20. Demo worst
length cases (5): `cascoded-mirror` +28.9% (1,625→2,095), `lm2937-hierarchy`
+28.3% (919.67→1,179.67; hierarchy uses fallback/legacy geometry equal to v2),
`amschem-ldo-medium-02` +17.1% (8,704→10,189), `amschem-bandgap-06` +15.8%
(3,635→4,210), `current-mirror` +15.8% (1,522→1,762). Extended Large Analog
improvements (4): p26 −3,230, p15 −1,670, p27 −1,670, p28 −430; worst cases
(5): p19 +6,240, p17 +1,980, p23 +1,030, p25 +250, p28 −430.

### 5.7 Balanced OP evidence, p28, sweeps and determinism

- New fanout-aware OP model: improvements Off→Balanced on 6 fixed circuits
  (p14 9→0, p19 6→2, p22 5→0, p23 22→20, p25 10→3, p26 10→4); aggregate
  violations 65→32 of 581 fixed relations. Low equals Off in the new model
  (65→65), Balanced equals High (32→32); old frozen model reports 45→21 with
  5 improvements and no regression. p13 is the zero-initial-error case
  (0→0 under Off/Low/Balanced/High, stayed zero; structure intact).
- Global effect (unchanged-orientation pair changes beyond
  rotation/translation) proven on p14, p19, p22, p23, p25, p26, p27 (7
  circuits); p22+2 comparisons true. Structure intact on all 9 balanced-fixed
  circuits; denominator equal for Off/Balanced (`allDenominatorsEqual: true`);
  no cross-instance or cross-domain leakage (p19 core leaks=0, old/new
  metadata mismatches 2/0).
- p28 analysis: historical v2 Balanced reproduces rows 3→4 and violations
  3→4 (old model) / 3→4 (new model); v3 keeps rows 3→3 and old/new-model
  violations 1→1, with equal new-model denominators 65 (Off) vs 65 (Balanced).
  The v2 rebound is evidence against reusing v2 row selection with OP hints;
  v3 keeps the independent relation set unchanged between Off and Balanced.
- Sweeps: full positive unique `R+2,R,R−1,R−2,6,4,3,2,1` sweeps for Soft and
  Strict OP Off + Balanced where OP available; p12 20..1 complete (Off and
  Balanced; old-v2 p12 reproduction also complete); 67-circuit coverage;
  Balanced unavailable only for no-model/Spectre/invalid-model circuits
  (recorded with reasons). Inactive limits: 772 identical runs. Strict ok=438,
  failed=223 (`proven-conflict` 150, `search-exhausted` 73), 0 false
  successes. Soft excess=275 all warned; guard rejected 23 candidates across
  13 circuits, never selecting a rejected candidate. `measuredRows` matches
  67 main + 1,099 sweep scenes. Transitions: 115/115 required explained
  (145 total: status 101, normal 31, jump 12, reversal 1). p12 Off/Balanced
  16→15 has no jump, worsening or Soft status change.
- Determinism: all 67 circuits identical across main, second in-process and
  fresh-process runs. D2 evidence: 22/22 checks (fanout 8/9, p21 corrected
  fixture, p19 domain propagation, rails, OP denominators). p21 corrected
  deck is `benchmarks/supply-layout-v2/fixtures/p21-plusminus-reference.sp`
  (`Rg GND 0 1`, VDD +2.5 V, VSS −2.5 V); the original failing deck is
  preserved at `p21-plusminus-reference.original-failing.sp` and was not
  silently rewritten.

## 6. Tests, builds and Gate F checks actually run

| Check | Result |
| --- | --- |
| NetlistDraw `npm test` | 13 files, 256/256 tests passed |
| NetlistDraw `npm run typecheck` | all 4 workspaces passed (`netlistdraw`, `@netlistdraw/react`, `@netlistdraw/cli`, `@netlistdraw/web`) |
| NetlistDraw `build -w netlistdraw` / `@netlistdraw/react` | passed; linked hashes match above |
| MMO `npm test` (JWT/TOKEN cleared) | backend 362 tests: 355 pass, 7 skipped, 0 fail; frontend 131 files, 1,129 pass |
| MMO `npm run build` | passed (Vite chunk-size warnings only) |
| Gallery generate | 21 demos, 18 historical, 28 fixtures, 44 detail pages, 0 main failures |
| Gallery verify | ok: 0 failures, 1 known legacy warning; 181 HTML, 664 SVG, 67 JSON, 67 sources, 7,675 links |
| ZIP package + unpack verify | 2.43 MB, 983 files; unpacked verify 0 failures, 1 warning (181 HTML, 664 SVG, 67 JSON) |
| Browser QA (moved copy, `file://` JS off + loopback) | 0 failures, 0 warnings; 181/181 HTML, 664/664 SVG, 36 zoom combinations, 24 screenshots, 7 loopback paths |
| D1 browser integration | 33/33 checks passed, 0 failures (drag/lock/Strict conflict/state preservation/reload/DUT switch/rapid switch/same-Y locks/missing coords) |
| D2 evidence | 22/22 checks passed |
| Clean-copy one-command build | `git archive` clean copy + dependency junction, `NETLISTDRAW_HOME` set → `build-static.mjs` exit 0, 21/18/28, verify ok, ZIP 983 files |
| Missing dependencies diagnostics | missing `node_modules/tsx` → clear `npm install` fix, exit 2; missing NetlistDraw → clear `NETLISTDRAW_HOME` fix with candidate list, exit 2 |
| OP Off without ngspice | temporarily hid `node_modules/eecircuit-engine`; `generate.ts --demo-only` exit 0, 21 demos / 21 detail pages / 0 main failures, OP N/A reasons cite missing package; package restored |
| Loopback server start/stop | verified binding 127.0.0.1 and recorded-PID stop (`serve.mjs --stop`); state file removed on stop |
| Rollback `--check` | verified: would restore `netlistdraw@0.2.3`, `@netlistdraw/react@0.2.5` from `package-lock.json` |
| Full `netlistdraw:rollback` restore | not executed (it replaces local links via npm/network and would require re-linking); script backs up local packages and restores them if npm fails. UI rollback via Legacy is tested/available. |

Not claimed: manual GUI acceptance by the owner, full npm rollback restore,
publication/deploy. `summary.json` and `d2-evidence.json` record the local
commit SHAs above with sanitized paths; `dirty: true` reflects untouched
pre-existing user files/untracked review artifacts in both checkouts.

## 7. Unchanged items / non-actions

- Public demo input files and `17-invalid-models` were not altered; the demo
  registry/manifest is additive and the 18 historical + 28 fixtures stay
  separate. The old public page/gallery was not overwritten.
- The frozen v2 solver, old independent OP model
  (`benchmarks/supply-layout-v2/independent.ts`) and historical v2 results were
  left available for reproduction; explicit `placementVersion: "v2"` is the
  comparison path.
- Public fresh-install default remains Legacy; OP remains off by default and
  is never auto-enabled; navigation/preferences migration does not enable OP.
- No push, merge, npm publish/version bump, GitHub Pages/deploy, public default
  switch, history rewrite, `reset --hard`, or clean of user work was done.
- Untouched user files include NetlistDraw `scripts/inspect-drawing.mjs`,
  `benchmarks/reverse/`, and MMO audit/research/session files and old
  `benchmarks/op-guided-layout` artifacts; heavy generated outputs remain
  gitignored.

## 8. Residual limitations and owner decision

- **P1 timing FAIL** on fixed Large Analog (median 9.8774 vs ≤2.0). Candidate
  search plus routing of 3–5 finalists is the main cost on large analog
  circuits. Criteria are frozen; no threshold relaxation or unverified
  optimization claim is made. Owner should decide whether to accept a
  follow-up optimization or keep v3 experimental.
- **Crossing/width trade-offs**: 24 triggers, notably AMSchem LDO medium 02
  crossings 8→24, p17 crossings 34→46, Demo aggregate crossings 56→100, and
  p06 width +248.3%. These are analyzed individually with rejected
  alternatives; crossing-aware cost is the main follow-up candidate.
- **p19 length +18.5%** and p17 +14.7% remain within the P1 median set pass
  but are worst-case regressions to review.
- **No foundry/real-silicon validation**: all evidence is open synthetic SPICE
  circuits plus public demos; no private/foundry netlists were tested. OP is
  real WASM ngspice where a compatible model deck exists; Spectre and
  no-model circuits report OP N/A rather than inventing models.
- **Known legacy warning**: `p18-ladder-30-taps` As-in-demo ELK fallback
  foreign contacts 10 (non-failing warning).
- **Manual acceptance pending**: use the 10-minute route below; do not switch
  the public default until the owner accepts.

## 9. 10-minute manual review route

1. **Static gallery (4 min)** — open
   `benchmarks/placement-v3-static/dist/index.html` from disk (or
   `npm run benchmark:v3:serve` on `http://127.0.0.1:4186/`). Confirm white
   background, 21 demo cards, 100/200/400% zoom and readable labels at
   1366×768 and 1920×1080. Inspect side-by-side Legacy/v2/v3 on LM2937,
   AMSchem Bandgap 14, LDO, p17 and p19; confirm "As in demo" Auto is separate.
2. **Direct details and regressions (3 min)** — open the direct links above
   for p17, p19, LM2937, AMSchem Bandgap 14 and the worst cases (AMSchem LDO
   medium 02, p06); inspect `methodology.html`, `regression.html`, and detail
   controls for Analog/Compact/Wide, Global/Distributed/Auto, OP
   Off/Low/Balanced/High, Soft/Strict R→R−1, 14×8 sweep 20..1 and
   p15/p17/p19/p23/p26/p27/p28/p12. Confirm the full sweep is not in the
   start DOM and direct detail links work without JS.
3. **MMO GUI (3 min)** — in MMO-CHIP-A run `npm run netlistdraw:link` if the
   local packages are not linked, then `npm run dev` (or use the existing
   dev server). Open an analog project; Layout settings **Analog/Compact/Wide**
   now runs v3 (no explicit `placementVersion` sent) while **Legacy** omits
   `layoutShape` and reproduces the old path; test `Custom` Soft/Strict row
   limits, OP Off/Balanced/High, and the Strict failure notice on p19: drag a
   device, lock it, set an impossible Strict limit and confirm the last valid
   scene, locks, wires, undo/redo and persisted state stay unchanged.
   NetlistDraw itself remains runnable with `npm test`, `npm run typecheck`,
   `npm run build` and `npm run dev:web`.
4. **Rollback if needed** — UI: select **Layout shape → Legacy (previous)**
   (or remove `VITE_MMO_DEFAULT_LAYOUT_SHAPE` / set `legacy` for fresh
   settings); local packages: `npm run netlistdraw:rollback` (or check first
   with `-- --check`). Stop the loopback server with
   `npm run benchmark:v3:stop`.
