# Benchmark: synthetic circuits, modes A–G and gallery

The Gate 8 benchmark lives in `benchmarks/op-guided-layout/`. It compares the
existing semantic/auto layout, the independent row budget, optional DC
operating-point guidance and the ELK baseline on 18 open synthetic SPICE
circuits with real ngspice operating points.

## Circuits

`manifest.json` lists the 18 circuits in `circuits/*.sp`. Every circuit has
explicit models, sources and expected behavior; none are private netlists.

| # | Circuit | Category | Purpose |
|---:|---|---|---|
| 01 | Resistive divider | passive | monotonic taps 10 V → 3.33 V |
| 02 | Long resistive chain | passive | 12 series resistors, stresses rows/routing |
| 03 | Resistive Wheatstone bridge | passive | symmetric bridge |
| 04 | NMOS current mirror | current-mirror | mirror recognition/bias |
| 05 | PMOS current mirror | current-mirror | high-side mirror |
| 06 | Cascode current mirror | current-mirror | stacked mirror |
| 07 | NPN BJT current mirror | current-mirror | BJT handling |
| 08 | Differential pair with active load | amplifier | symmetric pair + load |
| 09 | Common-source amplifier | amplifier | simple gain stage |
| 10 | Two-stage Miller OTA | amplifier | multi-stage + capacitor |
| 11 | Bandgap-like reference | reference | diode/BJT + feedback |
| 12 | Negative supply amplifier | supply | negative rail ordering |
| 13 | Dual supply domains | supply | two supplies |
| 14 | Floating nodes | edge-case | floating node → `partial` OP |
| 15 | Hierarchical subcircuits | hierarchy | nested `.subckt` |
| 16 | Multiple subcircuit instances | hierarchy | repeated instances |
| 17 | Invalid model parameters | edge-case | validation blocks simulation (`invalid`) |
| 18 | Long stack vs small row budget | edge-case | long stack folded by budget |

## Operating-point acquisition

For each circuit the runner calls MMO-CHIP-A's `runOperatingPoint` with the
real `eecircuit-engine` WASM ngspice (`ngspice-45.2`) in Node, using
`customTestbench` mode with the circuit netlist as the deck. No synthetic
potential is labeled as simulation output; the only unit tests with predefined
potentials are `frontend/src/lib/simulation/operatingPoint/layoutBenchmark.test.ts`
and are explicitly synthetic.

In `results.json`:

- 17/18 snapshots are `valid`; circuit 17 (`invalid-models`) is `invalid`
  because validation rejects the malformed model card before simulator launch,
  so hint-requiring modes are skipped.
- Circuit 14 (`floating-nodes`) is a `valid` snapshot whose mapped hints carry
  6 confidence warnings from the heuristic `no_dc_path` finding; layout mode D
  reports `operatingPoint: "partial"` and still applies the warnings/factors.
- Circuit 10 reports heuristic `switched_capacitor_op`; circuit 13 reports
  informational `multiple_supply_domains`.
- 6 skipped mode entries in total = circuits 17 × modes C, D, E, F-3, F-4, F-6.
- 0 mode errors, 0 connectivity violations, 0 electrical-preservation
  violations across every mode/circuit pair.

## Modes

| ID | Layout |
|---|---|
| A | Existing `layoutCircuit` defaults (auto semantic/ELK), no hints, no row budget |
| B-3 / B-4 / B-6 | Semantic + soft row budget 3 / 4 / 6, no hints |
| C | Semantic + OP `low` influence (confidence ≥ 0.85, orientation only) |
| D | Semantic + OP `balanced` influence (confidence ≥ 0.5) |
| E | Semantic + OP `high` influence (confidence ≥ 0.2, full global term) |
| F-3 / F-4 / F-6 | OP `balanced` + soft row budget 3 / 4 / 6 |
| G | Explicit ELK layered layout, no hints, no budget |

B/F use soft mode; strict mode, validation and failure diagnostics are covered
by NetlistDraw unit tests, the Gate 8 regression suites and the manual plan.

Mode A is laid out twice per circuit and compared via a full geometry
fingerprint (nodes, positions, orientations, bbox, wires, junctions); all
18/18 baselines are deterministic.

## Metric definitions

Definitions are embedded in `results.json` under `metricDefinitions`:

- `wireCrossings` — perpendicular intersections between different-net merged
  wire segments, excluding endpoint touches/junction dots; same-net collinear
  overdraw collapsed per net/track.
- `wireBends` — perpendicular merged same-net segments where both end at the
  corner (L corners) after overdraw collapse.
- `totalWireLength` — sum of merged horizontal/vertical wire segment lengths
  in px.
- `bboxWidth`, `bboxHeight`, `aspectRatio` — layout-result bbox and width/height
  ratio (0 when height is 0).
- `placementRows` — `diagnostics.actualRows` (semantic rows between rails or
  clustered ELK/grid device rows).
- `rowLimitViolations` — `max(0, actualRows − requestedRows)`; 0 without a
  budget.
- `symbolOverlaps` — intersecting pairs of oriented node bounding boxes
  (devices, power symbols, I/O, hierarchy blocks).
- `labelOverlaps` — intersecting pairs of estimated text boxes from
  `nodeLabels`/`labelPlacement` and block name/port labels (0.6 × font size per
  character).
- `semanticGroups`, `semanticGroupsPreserved`, `semanticGroupPreservation` —
  recognized structures and how many kept alignment/order; ratio is `null` for
  ELK/grid.
- `symmetryDeviationPx`, `symmetryStructures` — mean pixel deviation across
  recognized mirrors/pairs/active loads; `null` without recognized structures.
- `voltageOrderEvaluated` — devices whose principal current-carrying terminals
  have decisive real ngspice voltages and >1 px vertical separation.
- `voltageOrderInversions` — of evaluated pairs, count where the higher-voltage
  terminal is geometrically below the lower-voltage terminal (larger y); `null`
  when nothing was evaluated.
- `connectivityViolations` — visible-connectivity errors (missing
  device/anchors, diagonal wire, open/split net, foreign wire at pin, missing
  junction, wrong supply label) plus foreign-net wire contacts/shorts.
- `foreignContacts`, `wireIntrusions` — different-net wire overlaps/touching;
  wires passing through a foreign node bounding box.
- `placementMs`, `routingMs` — layout engine placement/routing times.
- `simulationMs` — wall time of the actual ngspice `runSim()` call for the
  circuit's single real OP acquisition (0 when validation prevented it).
- `totalMs` — wall time of `layoutCircuit` + `buildScene` + metric computation
  for the mode (recorded per circuit/mode in `results.json`).

Electrical preservation is checked for every non-A mode against mode A: the
set of devices, terminal-to-net connections, pin terminal names and net IDs
must match; only coordinates/orientations may differ.

## Results (real ngspice run, 2026-12-30 UTC)

Generated by `results.json` (`generatedAt 2026-12-30T07:09:22.273Z`; rerun on
2026-12-30 after the vertical OP placement remap). Means are over successful
runs: A/B/G over 18 circuits, C/D/E/F over 17 circuits (circuit 17 skipped).
Deltas are mean per-circuit differences vs mode A.

| Mode | Rows | Crossings | Bends | Wire length | Bbox W×H | Δ rows | Δ crossings | Δ bends | Δ length | Voltage inversions | Place ms |
|---|---:|---:|---:|---:|---|---:|---:|---:|---:|---|---:|
| A baseline | 3.61 | 1.17 | 13.28 | 2158.56 | 746.06×548.89 | — | — | — | — | 3 / 109 | 11.24 |
| B-3 | 2.56 | 1.17 | 14.78 | 2497.83 | 935.56×596.67 | −1.06 | 0 | +1.50 | +339.28 | 3 / 109 | 0.36 |
| B-4 | 2.67 | 1.17 | 14.33 | 2477.83 | 915.56×610.00 | −0.94 | 0 | +1.06 | +319.28 | 3 / 109 | 0.25 |
| B-6 | 2.89 | 1.17 | 13.89 | 2444.50 | 895.56×636.67 | −0.72 | 0 | +0.61 | +285.94 | 3 / 109 | 0.25 |
| C OP low | 3.65 | 1.29 | 13.65 | 2474.41 | 898.82×727.65 | −0.06 | +0.06 | 0 | +241.59 | 0 / 109 | 0.30 |
| D OP balanced | 4.00 | 1.29 | 13.47 | 2516.76 | 898.82×770.00 | +0.29 | +0.06 | −0.18 | +283.94 | 0 / 109 | 0.38 |
| E OP high | 4.06 | 1.35 | 13.65 | 2540.29 | 898.82×777.06 | +0.35 | +0.12 | 0 | +307.47 | 0 / 109 | 0.31 |
| F-3 | 2.71 | 1.35 | 15.71 | 2742.65 | 1004.71×614.71 | −1.00 | +0.12 | +2.06 | +509.82 | 0 / 109 | 0.29 |
| F-4 | 2.94 | 1.35 | 15.00 | 2682.06 | 962.35×642.94 | −0.76 | +0.12 | +1.35 | +449.24 | 0 / 109 | 0.31 |
| F-6 | 3.29 | 1.29 | 13.94 | 2608.53 | 920.00×685.29 | −0.41 | +0.06 | +0.29 | +375.71 | 0 / 109 | 0.29 |
| G ELK | 4.17 | 1.50 | 10.67 | 1198.13 | 209.34×354.54 | +0.56 | +0.33 | −2.61 | −960.43 | 2 / 109 | 28.14 |

Additional invariants per mode: `rowLimitViolations = 0`, `symbolOverlaps = 0`,
`connectivityViolations = 0` for every mode. Semantic group preservation is
1.0 (all recognized groups preserved) in semantic modes; G has no semantic
groups, 8 label overlaps total (mean 0.44), symmetry deviation 54.26 px vs
0.86 px for semantic modes, and 0 routing ms (ELK routes inline). All
`balanced`/`high` OP modes eliminate voltage-order inversions (3 → 0) and
change rows through the vertical potential remap (D +0.29 rows mean, E +0.35);
circuit 17 is excluded from those means. Low influence stays orientation-only
and does not remap rows. Balanced raises mean crossings slightly
(1.17 → 1.29, paired +0.06) and bends fall by a paired mean of 0.18, while
mean wire length grows (+283.94 px) and bbox height rises (548.89 → 770.00).

Semantic placement time drops sharply in B/C/D/E/F (0.25–0.38 ms vs 11.24 ms):
this reflects both the warmed code path and that OP/row-constrained layouts
skip some expensive baseline reordering; mode G is the slowest at 28.14 ms.

### Row-budget behavior

`rowLimitViolations` is zero for B-3/B-4/B-6/F-3/F-4/F-6 on all circuits:
every budget is met in soft mode. The 12-row chain (02) folds to 3/4/6 rows
and circuit 18 (long stack) folds to its requested cap; per-circuit row counts
and `rowLimitApplied`/`rowLimitSatisfied` diagnostics are in `results.json`.
Folding increases wire length and bends because vertical stacks advance
horizontally into chunks.

### OP best/worst examples

Best examples (real ngspice OP, mode A → D):

- **12 negative-supply**: inversions 2/7 → 0/7; semantic groups 1/1
  preserved; rows 3 → 5 as the negative-rail devices move to the bottom;
  wire length 3006 → 2996 (essentially unchanged; low influence gives 2336
  with orientation only).
- **10 two-stage Miller OTA**: inversions 1/14 → 0/14; crossings 7 → 6; wire
  length 6196 → 6446 (slightly longer); groups 7/7 preserved; 4 OP ordering
  relations. Transistor topology is unchanged; only allowed orientations,
  band ordering and rows moved.
- **02 long resistive chain**: 13 OP orientations and 11 OP ordering relations;
  inversions stay 0 (baseline already monotonic); rows remain 12, wire length
  820 → 1068.
- **08 diff-pair with active load**: groups 6/6 preserved, OP relations 1,
  layout unchanged in crossings/length; confirms OP guidance does not break
  symmetric structures.

Worst examples / regressions:

- **03 resistive bridge**: wire length 633 → 2188 (+245%) under D/E/F; OP
  rotates passives to match DC polarity on a bridge where legacy layout was
  compact. Crossings stay 0.
- **14 floating nodes**: wire length 190 → 1088 (+473%) and the OP is
  `partial` (6 heuristic `no_dc_path` confidence warnings). This is the
  intended safe fallback: hints apply with reduced confidence, and the user
  should disable OP or use `low` for floating circuits.
- **01 resistive divider**: 280 → 838 (+199%); same passive-orientation effect.
- **13 dual supply domains**: D grows rows 2 → 5, crossings 1 → 3 and length
  3202 → 4102; E gives crossings 1 → 2 and length 3202 → 4602. `high`
  influence over-weights conflicting supply-domain potentials.
- **09 common-source amplifier**: D/E add a row (2 → 3) and wire length
  2004 → 2184 (+9%), with crossings still 0.
- **16 multiple instances**: D/E match baseline exactly (length 3332,
  crossings 4); vertical remap is a no-op when the hints yield no distinct
  potential tiers.
- Across all circuits, mean OP `balanced` (D) length is +283.94 px (+13%) and
  bbox grows, so OP guidance is not a universal wire-length win; it trades
  some wire length for DC voltage ordering (3 → 0 inversions) and preserves
  semantic groups.

### Weight recommendation from the data

- Default **balanced** (`influence: "balanced"`): eliminates voltage-order
  inversions, preserves semantic groups and places supply-referenced devices
  above ground/bias devices; crossings rise slightly (+0.06 mean) with mild
  geometry cost (+0.29 rows, +284 px wire length).
- Use **low** when only high-confidence voltages should reorient devices
  (orientation-only, no vertical remap; C keeps length delta +241.59 px,
  rows near baseline, crossings +0.06).
- Use **high** only deliberately for passive/negative-rail cases with clean
  mapping; E increases crossings (+0.12 mean) and rows (+0.35 mean) versus
  baseline.
- For row budgets, prefer 4–6 (B-4/B-6): 3 rows forces more horizontal folding
  and longer wires; 6 preserves most rows while still capping long chains.
  F-3 has the largest mean wire-length delta (+509.82 px) versus F-4
  (+449.24) and F-6 (+375.71).

## Running and gallery

```powershell
# from mmo-chip-a root, after linking local NetlistDraw
npx tsx benchmarks/op-guided-layout/run.ts
# local gallery (default port 4175, localhost only)
node benchmarks/op-guided-layout/serve.mjs
# open http://localhost:4175/
```

The runner rewrites `results.json` and `gallery/index.html`. It also writes
`last-run.log` when stdout is redirected; `last-run.log` is a generated log
and is intentionally not committed. The gallery is self-contained (inline SVG
for every circuit/mode plus OP overlay for mode A) and exposes
`/results.json` for inspection. `serve.mjs` is no-store and binds to localhost.
