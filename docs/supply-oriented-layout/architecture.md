# Supply-oriented semantic placement and OP-guided layout v2

Status: experimental, local branches `feature/supply-oriented-placement` in
NetlistDraw and MMO-CHIP-A. The public default stays on the legacy placement
path until the owner accepts the GUI and gallery; the new path is opt-in through
the explicit `layoutShape` API option (or the MMO Layout shape selector).

The v2 path is implemented in NetlistDraw and consumed by MMO-CHIP-A through
the same shared core (`layoutCircuit` / `runInteractiveLayout` and
`@netlistdraw/react`). No placement logic is duplicated in MMO-CHIP-A.

## 1. Activation and compatibility

- `layoutShape` is optional. When it is **omitted** (or `engine: "elk"` is
  selected), the existing legacy path runs unchanged. This is the A/B control.
- When `layoutShape` is `"analog"`, `"compact"` or `"wide"`, and the engine is
  `"auto"` or `"semantic"`, `runInteractiveLayout` tries `semanticLayoutV2`
  before the legacy `semanticLayout`.
- If v2 cannot handle the input (hierarchy blocks, non-`DOWN` direction,
  devices with fewer than two terminals, unsupported symbol template, missing
  locked/excluded coordinates, routing failure, extreme gaps), it returns
  `undefined` and the engine falls back to the legacy semantic / ELK / grid
  path. `annotateFallbackDiagnostics` then records `layoutShape: "legacy"`,
  `placementVersion: "v1"`, `requestedShape`, the fallback reason, and for a
  Strict request a `strictFailure` warning — a legacy folded result is never
  reported as a successful Strict v2 result.
- Legacy placement files (`placement.ts`, `semantic.ts`, and the legacy row
  folding and OP Y-remap code paths) are not modified or removed. v2 contains
  no destructive row folding (`centers.clear`, `floor(level/max)`,
  `level % max`, `foldCol++`), no >14-column / `sqrt` skyline threshold, and no
  post-placement OP Y remap.
- Rails geometry in v2 is decoupled from the legacy 12-device dense threshold.

## 2. Module map (NetlistDraw)

| File | Responsibility |
|---|---|
| `packages/core/src/layout/supply.ts` | Supply rail/domain analysis, provenance, conflicts, structural units, logical rows |
| `packages/core/src/layout/placementV2.ts` | Row/column placement model for `analog`/`compact`/`wide`, candidate generation, OP relation constraints, cost, dominance, locks |
| `packages/core/src/layout/semanticV2.ts` | v2 pipeline: option validation, electrical resolution, candidates, pre-route shortlist, routing, Soft/Strict search, baseline control point, scene assembly, diagnostics |
| `packages/core/src/layout/compare.ts` | Cached natural comparator (`Intl.Collator("en", { numeric: true })`) used in place of repeated locale comparisons |
| `packages/core/src/layout/electrical.ts` | Public hint/option/diagnostic types, validation, hint resolution, OP relations summary types |
| `packages/core/src/layout/treeRouter.ts` | Shared-tree rail-bus routing: pre-reserved rail buses, Prim-style pin joining, escaped-pin handling, final reserve |
| `packages/core/src/layout/engine.ts` | v2 dispatch before legacy semantic; fallback annotation; preserves legacy options |
| `packages/core/src/layout.ts` | `LayoutOptions` adds `layoutShape`, `verticalPlacement`, `lockedPositions`; passes them to the engine |
| `packages/core/src/index.ts` | Public exports: `LayoutShape`, `VerticalPlacementOptions`, `RowLimitMode`, supply/placement diagnostic types, `semanticLayoutV2`, `validateLayoutShape`, `measureRowsFromScene` |
| `packages/react/src/InteractiveSchematic.tsx` | Forwards `layoutShape` in props, layout options, memo deps and settings signature |

MMO-CHIP-A integration:

| File | Responsibility |
|---|---|
| `frontend/src/lib/schematic/layoutShape.ts` | Pure preference model: `legacy/analog/compact/wide/custom`, request mapping, migration normalization, transitions, env default |
| `frontend/src/state/preferences.ts` | Persists `layoutShape`, `maxDeviceRows`, `lastCustomMaxDeviceRows`, `rowLimitMode`; schema v4 migration; never auto-enables OP |
| `frontend/src/components/netlist/NetlistSettingsPanel.tsx` | Layout shape, Power rails, OP controls, Custom/Advanced row limit controls |
| `frontend/src/components/netlist/LayoutDiagnosticsPanel.tsx` | Compact v2 diagnostics, rails/domain/request status, debug JSON/cost/timings |
| `frontend/src/components/netlist/SchematicViewPanel.tsx` | Builds the layout request from preferences; passes it to `layoutCircuit`/`runInteractiveLayout`; OP hook unchanged |
| `frontend/src/components/netlist/InteractiveAnalogSchematic.tsx` | Passes `layoutShape` (and `lockedPositions` for v2 Strict) to shared layout calls |
| `frontend/src/i18n/{en,ru}/operatingPoint.json` | Layout v2 strings, diagnostics, status labels |
| `shared/src/settings.ts` | User settings serialization fields |

## 3. Pipeline

1. **Validate options** — `validateVerticalPlacement` and `validateLayoutShape`
   reject invalid values (`RangeError` / `TypeError`). Options are never
   mutated.
2. **Resolve electrical hints** — the host supplies already simulated DC node
   voltages (`ElectricalLayoutHints`); NetlistDraw never runs a simulator.
   Unusable/partial/conflicting hints are ignored with reasons; absent or
   unusable hints leave geometry identical to OP Off.
3. **Supply-domain analysis** (`parse`-free, pure) — rails get roles `top` /
   `bottom` / `reference` using explicit options first, then names, topology
   and (only as confirmation/ordering evidence) OP provenance. Equal-voltage or
   similar-name nets are never coalesced; rails are exclusive to one domain;
   cross-domain devices produce an explicit conflict. A ground-like rail is
   `reference` only when the domain also has positive and negative rails
   (e.g. ±V with separate GND); 0/−5 V keeps GND at top when there is no
   positive rail; AVDD/DVDD and AGND/DGND stay independent domains.
4. **Build placement model** — structural units (mirrors, pairs, cascode
   stacks, loads, shared bias) are derived from topology; natural height is
   derived from structure rather than a fixed threshold. Logical rows are
   computed on device centers with tolerance. `lockedPositions` overrides
   centers; `excludeKeys`/a key without a locked coordinate makes v2 decline
   so callers fall back instead of claiming success.
5. **OP relations** — local orientations, branch order, group order and rail
   boundary constraints are created from usable OP hints before geometry and
   enter constraint checks and candidate ranking. `low` keeps orientation-only
   behavior; `balanced`/`high` add ordering. Conflicts/cycles are logged and
   never invented from equal/unusable hints. Equal hints fall back to
   name/topology heuristics, and whole-sheet voltage sorting is not performed.
6. **Candidate search** — each shape generates a bounded set of row/column
   layouts (`analog` = natural height/quality driven, `compact` = tighter
   packing, `wide` = horizontal growth without a second shelf caused by column
   count). Candidates are deduplicated by geometry signature.
7. **Pre-route shortlist** — the unbounded natural-height baseline is the
   control point. At most two additional candidates whose pre-route cost is
   strictly below the natural control are routed in the unbounded search; the
   remaining candidates are kept in diagnostics as `routed: false` with a
   reason. Under an active limit the search enumerates targets down to the
   requested limit (and below when Soft may exceed).
8. **Routing** — `TreeRouter` with pre-reserved rail buses. Continuous rail
   buses run outside the device shell, extended past the extreme pin x; pins
   join the growing bus tree Prim-style. Reference rails sit below bottom
   rails. Single-connection minimal nets get a short local lead. Distributed
   rails group local taps.
9. **Selection** — dominance filtering removes dominated candidates; the
   weighted cost (`V2_COST_WEIGHTS`: structural 100, voltage 30, crossings
   2.5, wireLength 0.01, bends 0.2, signalDirection 10, height 5,
   excessWhitespace 4, softRowExcess 12) uses real routed wire metrics for
   routed finalists and a pre-route HPWL/bbox proxy for the rest.
10. **Request handling** —
    - No `verticalPlacement.maxRows` (or limit ≥ baseline rows) returns the
      unbounded control point unchanged: `binding: false`,
      `searchAttempted: false`, `geometryChanged: false`, `satisfied: true`.
    - Under an active limit a fresh search starts from the unbounded baseline.
      Separate flags record requested / binding / searchAttempted /
      geometryChanged / satisfied.
    - **Soft guard**: if a fitting reduction (`selected.rows < baselineRows`)
      grows length by more than 15% or width by more than 25% without a
      structural or crossing improvement, the baseline is kept with an
      explicit warning and reason. Deliberate exceed is reported as
      unsatisfied, never as success.
    - **Strict**: the result must fit (`actualRows <= maxRows`). If every
      fitting option is impossible (e.g. mandatory structural depth exceeds
      the limit, two locked devices on the same line, two different covered
      constraints), v2 returns a valid drawing with `strictFailure: true`,
      `satisfied: false`, a concrete reason, and never claims success. When a
      cheaper fitting option exists it is selected over an expensive one;
      when both fit, the lower-cost fitting layout is selected.
    - Locked rows are measured from the assembled scene and reported in
      `search.lockedRowsVerified`.
11. **Scene assembly and invariants** — every device keeps its key, terminal
    names and net ids; only positions/orientations change. The scene is
    rejected by v2 (fallback) if any device is missing, a multi-pin net is
    unrouted, body boxes overlap, wires intrude or foreign contacts appear.
    The independent Gate 6 checker re-verifies the produced scene.
12. **Diagnostics** — `layout.diagnostics` carries legacy fields plus
    `layoutShape`, `placementVersion`, and `search` (shape, backend,
    natural/baseline/selected heights, candidate count, routed finalists,
    dominance filtered, selected candidate, cost breakdown, request flags,
    candidates with reasons, supply rails/domains/conflicts, rail mode,
    OP relations accepted/rejected/violations, timings, strict failure reason).

## 4. Rail geometry rules (v2)

- `rails: "auto"` for v2 selects continuous routing for recognized supply
  rails; `"continuous"` emits one connected bus per net outside the device
  shell; `"distributed"` keeps local grouping per row; `"auto"` on a
  single-domain analog sheet does not fragment rails.
- Multiple supply domains get independent rails (`AVDD/AGND`, `DVDD/DGND`).
- Global rail buses and their supply symbols are verified by the benchmark to
  lie outside the device shell: `yTopRail < minBodyY`,
  `yBottomRail > maxBodyY` (the Distributed variant is reported as N/A for
  this condition because it emits local taps).
- No coalescing of equal-voltage or similarly named nets: every decision uses
  the original net id.

## 5. What was removed or preserved

- **Preserved**: legacy semantic placement, ELK/grid fallbacks, existing API
  calls without `layoutShape`, existing `electricalHints`/`verticalPlacement`
  behavior on the legacy path, all existing tests, OP-guided layout docs, and
  all historical benchmark circuits A–G.
- **Not used by v2** (still present in legacy code for the control path):
  destructive row folding, column/skyline thresholds, post-placement OP Y
  remap, and the 12-device dense rail threshold.
- **Nothing deleted** from user-owned files; no git history changes, no push,
  no merge, no default switch.
