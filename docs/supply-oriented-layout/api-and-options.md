# API and options (NetlistDraw v2)

All v2 options are plain serializable data passed to the existing
`layoutCircuit(circuit, options)` or `runInteractiveLayout(devices, nets, table, options)`
entry points. NetlistDraw never solves a circuit and never reads simulator
files; DC voltages come from the host as `ElectricalLayoutHints`.

## 1. New public fields

```ts
type LayoutShape = "analog" | "compact" | "wide";
type RowLimitMode = "soft" | "strict";

interface VerticalPlacementOptions {
  maxRows?: number;            // validated positive integer
  mode?: "soft" | "strict";    // default "soft"
}

interface LayoutOptions /* additions */ {
  layoutShape?: LayoutShape;   // omitted => legacy path (A/B control)
  verticalPlacement?: VerticalPlacementOptions;
  /** v2 only: locked device top-left positions (same origin contract as result.positions). */
  lockedPositions?: Record<string, { x: number; y: number }>;
  electricalHints?: ElectricalLayoutHints;
}
```

Public types exported from `netlistdraw` and `@netlistdraw/react`:

- `LayoutShape`, `VerticalPlacementOptions`, `RowLimitMode`,
  `LayoutOptions`, `LayoutDiagnostics`, `PlacementSearchDiagnostic`,
  `PlacementRequestDiagnostic`, `PlacementCandidateDiagnostic`,
  `PlacementCostBreakdown`, `PlacementRelationDiagnostic`,
  `SupplyRailRole`, `SupplyProvenanceKind`, `SupplyRailDiagnostic`,
  `SupplyDomainDiagnostic`, `IgnoredElectricalHint`, `ResolvedNodeHint`.
- Functions: `runInteractiveLayout`, `layoutCircuit`, `semanticLayoutV2`,
  `validateLayoutShape`, `validateVerticalPlacement`,
  `measureRowsFromScene`, `resolveElectricalHints`.

`@netlistdraw/react`'s `InteractiveAnalogSchematic` accepts `layoutShape` as a
prop and forwards it into the layout options, memo dependencies and settings
signature (`showNodeVoltages`/`electricalHints`/`verticalPlacement`/`onDiagnostics`
remain unchanged).

## 2. Option priority and combinations

| `engine` | `layoutShape` | `verticalPlacement` | Result |
|---|---|---|---|
| `"elk"` | any | any | ELK path. `verticalPlacement` is still validated, but v2 is not attempted and `layoutShape` has no effect. |
| `"auto"` / `"semantic"` | omitted | omitted | Legacy baseline (A/B control), byte-for-byte previous behavior. |
| `"auto"` / `"semantic"` | omitted | `{ maxRows, mode }` | Legacy path with the existing independent row budget (previous behavior preserved). |
| `"auto"` / `"semantic"` | `"analog"` / `"compact"` / `"wide"` | omitted | v2 unbounded search for the chosen shape; no limit is applied and no `verticalPlacement` is needed. |
| `"auto"` / `"semantic"` | `"analog"` / `"compact"` / `"wide"` | `{ maxRows?: number, mode: "soft"\|"strict" }` | v2 with an active row limit (or no limit if `maxRows` is omitted). Soft allows documented exceed; Strict must fit or reports failure. |

- **Shape semantics**: `analog` = supply-oriented analog placement deriving
  height from structure and choosing by quality (the Auto policy); `compact` =
  denser packing; `wide` = horizontal growth/lower height. None of them is an
  aspect-ratio setting.
- **`maxRows` omitted** means no active limit. In MMO-CHIP-A the request omits
  `verticalPlacement` entirely when no positive limit is active.
- **`mode`** defaults to `"soft"` when omitted.
- **Power rails**: `rails: "auto"` on v2 selects continuous supply rails
  (single-domain analog does not fragment rails); `"continuous"` emits one
  connected bus per net; `"distributed"` keeps local row grouping. Explicit
  `vdd`/`gnd` names keep their legacy role in the request; supply analysis
  adds provenance-based roles and domains.
- **Hints**: `electricalHints.influence` is `"low" | "balanced" | "high"`
  (default `"balanced"`). With OP Off (`electricalHints` omitted) geometry is
  identical to any unusable/equal-hint geometry; hints never invent relations
  or sort a whole sheet by voltage.
- **Locks**: pass the same keys in `excludeKeys` and `lockedPositions` (or only
  `lockedPositions`) to keep devices at fixed top-left coordinates. A key in
  `excludeKeys` without a coordinate, or a coordinate for an unknown key,
  makes v2 decline and fall back rather than silently moving or claiming a
  Strict success.

## 3. Validation

- `validateLayoutShape(shape)` accepts `undefined`, `"analog"`, `"compact"`,
  `"wide"`; any other value throws
  `RangeError('layoutShape must be "analog", "compact" or "wide"')`. It runs
  when the v2 path is attempted (`engine !== "elk"` and `layoutShape` defined).
- `validateVerticalPlacement(options)` runs in `runInteractiveLayout` and in
  v2:
  - non-object / `null` → `TypeError("verticalPlacement must be an object")`;
  - `maxRows` not a finite positive integer → `RangeError("verticalPlacement.maxRows must be a positive integer")`;
  - `mode` other than `"soft"`/`"strict"` → `RangeError('verticalPlacement.mode must be "soft" or "strict"')`.
- `LayoutOptions` are never mutated by the library. MMO's
  `layoutRequestFromPreferences` always returns a fresh object and never
  mutates the preference state.

## 4. Fallback and failure behavior

- v2 returns `undefined` (engine falls back to legacy semantic → ELK → grid)
  for: empty device/block list, block pins, non-`DOWN` direction, devices with
  < 2 terminals, missing symbol template, missing/invalid locked keys, gap
  values > 5000 or non-finite, or a failed scene invariant (overlap, intrusion,
  foreign contact, unrouted net). Fallback diagnostics preserve
  `requestedShape`, set `shape: "legacy"`, `placementVersion: "v1"`, record
  `backendFallbackReason`, and for Strict mark `strictFailure` and
  `satisfied: false` (legacy row folding is not accepted as a Strict v2
  result).
- Soft guard (baseline retained with warning) triggers when a fitting
  reduction (`selected.rows < baselineRows`) grows length > 15% or width > 25%
  without structural/crossing improvement.
- Strict impossibility returns the baseline/valid drawing with
  `strictFailure: true`, `satisfied: false`, `request.satisfied: false`,
  `strictFailureReason`, and a warning; it never claims success.
- Legacy path (`layoutShape` omitted) behavior, including the old row budget
  and OP remap, is unchanged.

## 5. Diagnostics

`layout.diagnostics` keeps all existing fields and adds for v2:

```ts
layoutShape?: "analog" | "compact" | "wide" | "legacy";
placementVersion?: "v1" | "v2";
search?: {
  shape, requestedShape, backendRequested, backendSelected, backendFallbackReason,
  naturalHeight, baselineRows, selectedHeight, logicalRows,
  candidateCount, routedFinalists, selectedCandidate, dominanceFiltered,
  cost?: PlacementCostBreakdown,
  request: { requestedRows?, mode?, binding, searchAttempted, geometryChanged, satisfied },
  candidates: Array<{ id, targetRows, actualRows, width, height, accepted, reason?, cost?, routed }>,
  supplyRails, supplyDomains, supplyConflicts,
  railMode, railModeEffective,
  opRelations: { accepted, rejected, violations },
  lockedRowsVerified?,
  strictFailureReason?,
  timings: { analysisMs, candidatesMs, routingMs, totalMs },
};
```

The request flags are deliberately separate: `binding` (limit affects the
baseline), `searchAttempted` (fresh search ran), `geometryChanged` (selected
geometry differs from the unbounded baseline), `satisfied` (final request met).
`rowLimitApplied` in the legacy fields is kept as `geometryChanged`.

## 6. Example

```ts
import { layoutCircuit, buildScene, type LayoutOptions } from "netlistdraw";

const opts: LayoutOptions = {
  engine: "semantic",
  layoutShape: "analog",
  rails: "continuous",
  electricalHints: {
    nodes: { VDD: { voltage: 5 }, OUT: { voltage: 2.5 }, "0": { voltage: 0 } },
    influence: "balanced",
  },
  verticalPlacement: { maxRows: 4, mode: "strict" }, // omit for no limit
};
const layout = await layoutCircuit(circuit, opts);
const scene = buildScene(circuit, layout);
console.log(layout.diagnostics?.search?.request, layout.diagnostics?.search?.cost);
```

Serialization: all options and diagnostics are plain JSON values (no class
instances or functions). `lockedPositions` is a plain record; the GUI passes
it only for v2 Strict/Interactive locking.

Standalone verification (`node` against the linked package) is recorded in
`docs/supply-oriented-layout/final-report.md`: default legacy layout, explicit
`analog` layout, Strict impossibility warning, and rollback to the identical
default drawing.
