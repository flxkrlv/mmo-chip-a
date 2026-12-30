# Supply-oriented semantic placement and OP-guided layout v2 — report summary

Date: 2026-12-30. Local experimental work on branch
`feature/supply-oriented-placement` in NetlistDraw and MMO-CHIP-A. Changes are
uncommitted; no push, merge, publish, deploy or public default switch was
performed. The full Russian handoff report with all tables, P0/P1 detail,
10-minute review path and stop commands is
[`docs/supply-oriented-layout/final-report.md`](../supply-oriented-layout/final-report.md).

## Scope delivered (Gates 0–7)

- **NetlistDraw v2 core**: supply-domain analysis (`supply.ts`), placement
  model/candidates/cost with OP constraints before geometry
  (`placementV2.ts`), pipeline with baseline control point, Soft guard,
  Strict search and diagnostics (`semanticV2.ts`), shared-tree rail buses
  (`treeRouter.ts`), option validation and public type exports. v2 is opt-in
  via `layoutShape?: "analog" | "compact" | "wide"` plus
  `verticalPlacement?: { maxRows, mode }`; omitted `layoutShape` keeps the
  legacy path byte-identical (A/B control). No destructive row folding,
  >14-column/sqrt threshold, post-placement OP Y-remap or 12-device dense
  rail threshold is used in v2.
- **MMO-CHIP-A GUI**: Layout shape (Legacy/Analog/Compact/Wide/Custom), Power
  rails, independent OP controls (Use node voltages, Low/Balanced/High, Show DC
  voltages), Custom/Advanced Maximum device rows + Soft/Strict, v2 diagnostics
  and debug JSON, preferences schema v4 migration, env toggle
  `VITE_MMO_DEFAULT_LAYOUT_SHAPE=analog` (fresh settings only) and rollback to
  Legacy. OP is never auto-enabled; saved manual schematics are never
  overwritten.
- **Benchmark**: 46 circuits (18 retained historical + 28 new fixtures,
  including 2 holdouts), independent graph/scene/rail/OP checks, real ngspice
  OP for 44/46, 1,128 row-limit sweep runs, determinism (≥3 runs + fresh
  process), timing (5 repeats after warm-up).
- **Gallery**: self-contained local HTML A/B gallery on `127.0.0.1:4185` with
  full controls, synchronized pan/zoom, separate Fit, metrics, selection
  reason, worst sorting, raw netlist/settings/SVG links; verified in real
  browser (screenshot + CDP scripts).

## Key results

- **P0/P1: all PASS**, 0 false successes in Strict (415 success / 149 honest
  failures), 204 documented Soft exceeds, 184/184 control-point checks, 0 new
  electrical errors, determinism 0/184 failures, rails global/outside shell.
- **Large analog (17 circuits, OP Off)**: median length ratio 1.084 (total
  1.272, worst 1.923); crossings 266→244 (−8.3%); median placement+routing
  ratio 1.19 (worst 3.226 on `p19`).
- **OP Off → Balanced**: applicable violations 82→51 of 1,603 fixed relations
  over 44 circuits; 12 improved, 1 worsened (`p28` 3→4), 0 structural
  regressions. Mutual placement verified on `12-negative-supply`, `p22`,
  `p14`.
- **Nameplate case 14×8 (`p12-par-14-d8`)**: baseline 8 rows; Soft limits 16
  and 15 return the identical baseline fingerprint (no 16→15 break); limit 7
  triggers Soft guard (4-row candidate rejected, baseline 8 kept with warning).
- **Best length**: `p20` −25.7%, `p22` −21.3%, `14-floating-nodes` −17.1%.
  **Worst length** (P1 separate-analysis): `p19` +92.3%, `p17` +77.9%,
  `03-resistive-bridge` +47.1%, `p25` +43.1%, `p28` +42.1%, `p15` +40.2%.
- **Build/tests**: NetlistDraw typecheck/tests (222)/build; MMO-CHIP-A backend
  355 pass/7 skip, frontend 1,120 tests, tsc, build; standalone linked-package
  run with rollback identity and Strict impossibility warning.

## Open items

Owner manual GUI acceptance (10-minute plan in
[`gui-and-migration.md`](../supply-oriented-layout/gui-and-migration.md)) and
the decision whether to keep the legacy default or switch after review. P1
separate-analysis cases and algorithmic limits are in
[`limitations.md`](../supply-oriented-layout/limitations.md). No known
unresolved P0/P1 defect.
