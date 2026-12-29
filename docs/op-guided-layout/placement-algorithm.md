# Placement algorithm and OP guidance

NetlistDraw receives precomputed node voltages as serializable
`ElectricalLayoutHints` (`packages/core/src/layout/electrical.ts`). It never
solves circuits, reads simulator files or imports MMO-CHIP-A code.

## Public API

```ts
interface ElectricalNodeHint {
  voltage: number;        // volts
  confidence?: number;    // [0, 1], default 1
  warnings?: string[];
}

interface ElectricalLayoutHints {
  nodes: Record<string, ElectricalNodeHint>;
  influence?: "low" | "balanced" | "high"; // default "balanced"
  referenceVoltage?: number;
  supplyVoltage?: number;
  aliases?: Record<string, string | string[]>;
}

interface VerticalPlacementOptions {
  maxRows?: number;                 // positive integer; validated
  mode?: "soft" | "strict";         // default "soft"
}
```

Both are passed to `layoutCircuit(circuit, { electricalHints, verticalPlacement })`
and accepted by `buildScene` / CLI / public package API. `validateVerticalPlacement`
throws `TypeError` for a non-object and `RangeError` for invalid `maxRows` or
`mode` before layout starts.

When both `electricalHints` and `verticalPlacement` are absent (or non-finite
values are rejected/ignored), existing code paths run unchanged and baseline
geometry is reproduced deterministically.

## Electrical extraction

Constants (`electrical.ts`):

- `ABS_DEADBAND = 1e-4` V, `REL_DEADBAND = 1e-4`.
- Two voltages are equal when `|a-b| ≤ 1e-9 · max(1, |a|, |b|)`.
- `voltageOrder(a, b)` returns `0` when `|a-b| ≤ 1e-4 + 1e-4 · max(1, |a|, |b|)`,
  otherwise `1` if `a > b` else `-1`.
- Confidence thresholds by influence preset: `low = 0.85`, `balanced = 0.5`,
  `high = 0.2`.

`principalTerminalNames(device)` selects the current-carrying pair:

- MOS / JFET: `D`, `S`; BJT: `C`, `E`
- resistor/capacitor/inductor/voltage_source/current_source: `PLUS`, `MINUS`
- diode family: `A`, `K` when present, otherwise `PLUS`, `MINUS`
- gate/base/bulk never participate.

`deviceElectricalHint()` produces a decisive hint only when both principal
terminals have resolved hints and their order is non-zero. The preferred
top/bottom terminals are ordered by DC potential; `orientation` is `rot: 0`
when the default first terminal is already the higher-potential one, else
`rot: 180`, `flip: "none"`. This is a **graphical** rotation only: terminal
IDs, net assignments, models and device polarity are never changed. The hint
confidence is the minimum confidence of the two terminal hints; `passive` marks
resistor/capacitor/inductor ordering hints. `deviceHintApplies()` requires
`decisive` and `confidence ≥ influenceConfidenceThreshold(influence)`.

`nodeRelativePotential(voltage, resolved)` normalizes a voltage as
`(V - referenceVoltage) / (supplyVoltage - referenceVoltage)`; when a rail is
missing it falls back to the observed min/max resolved node voltages. Returns
`undefined` when the span is ≤ deadband.

## Semantic placement (`semanticLayout` + `placeBranches`)

`topology.ts` recognizes structures without replacing electrical devices:
diode-connected, current mirror, differential pair, active load, cascode,
cascode mirror, gain stage, inverter, cross-coupled, shared bias.

`placeBranches()` phases:

1. **Per-device ordering** — sorted by instance key. Transistors use topology
   top/bottom and are not rotated by OP. For other devices, an applying OP hint
   sets the top/bottom nets and graphical orientation and counts toward
   `opOrientations`. Otherwise legacy rail-based flipping applies.
2. **Vertical constraints** — a weighted union-find (`Ranks`) links stack
   constraints:
   - active-load alignment weight 10; cascode/inverter/gain stage 9;
   - general conduction edges between bottom/top devices: 7 for transistor-
     transistor, 5 general, 2 when either is a capacitor (skipped for rails and
     bus-like nets with >8 product combinations, and for differential tails);
   - differential pairs aligned; tail linked below/above depending on polarity;
   - current mirrors / cross-coupled / shared bias aligned.
   Constraints are resolved in descending weight order; groups are offset so
   supply-tied devices sit at the top and ground-tied at the bottom. OP ordering
   relations count conduction edges whose shared net has a resolved hint and at
   least one device with an applied OP orientation
   (`opOrderingRelations`).
3. **Columns and bands** — disjoint adjacent current paths merge into columns;
   semantic structures (pairs, mirrors, cross-coupled, shared bias) merge into
   bands; stimulus sources attach to the outside of their input band.
4. **Flow graph** — between bands: directed control flow (`q.gate === net` and
   non-diode) has weight 4, other couplings weight 1.
5. **Band potentials** — for each band, average normalized potentials of its
   devices' principal terminals whose hint confidence passes the influence
   threshold; clamp to `[-4, 4]`.
6. **Ordering cost** — bounded insertion sweeps (2 passes, insertion radius
   `min(groups.length, 5)` when more than 40 groups, else full range) minimize:

```text
cost(order) =
    Σ_flows  weight · ( |x(b) - x(a)| + (directed && x(b) < x(a) ? 2 : 0) )
  + Σ_pairs  2 · x(pairBand) · voltageStructuralWeight
  + Σ_supplies 30 · x(supplyBand) · voltageStructuralWeight
  + Σ_i [ globalVoltageWeight · (0.5 - potential_i) · i ]
```

where `globalVoltageWeight` is `low = 0`, `balanced = 1`, `high = 120`, and
`voltageStructuralWeight = 10000` when `globalVoltageWeight > 0`, else `1`.
Thus voltage preference is priority P3: it may overturn weak flow heuristics at
high influence but never outranks supply placement (P1) or matched input
pairs/symmetric structures (P2). At `low` influence only orientation changes;
there is no global voltage term. Higher-potential bands are pushed right.

7. **Rows/columns emission** — if no row budget or height fits, semantic
   columns are emitted left-to-right, with a skyline packer for large
   schematics (`columns > 14`). Otherwise the row-budget folding in
   `row-budget.md` runs. Horizontal reflection is applied to mirrors/pairs for
   correct symbol faces without moving pin anchors.
8. **Symbols, rails, I/O, routing** — symbols are placed on conduction axes;
   blocks are placed on a separate shelf; power symbols are inserted near their
   nets (continuous or distributed depending on density/option); I/O flags are
   placed next to their terminal; non-overlap boxes are reserved; `TreeRouter`
   routes all nets with deterministic step/rail fallbacks.

Pitch and row height defaults: `pitch = max(180, ceil((145 + nodeNode)/20)*20)`,
`height = max(120, ceil((110 + betweenLayers)/10)*10)` with default gaps 35 and
5.

### Preserved semantic groups

`countPreservedGroups` verifies recognized structures after placement: mirrors,
cross-coupled and shared bias must stay aligned; differential pairs aligned
(with tail below or horizontally advanced when folded); active loads aligned
with inputs/loads on different rows; cascode/inverter/gain stacks keep their
relative order (a folded chain may advance horizontally into the next chunk).
`semanticGroupsPreserved / semanticGroups` is reported by diagnostics and in
the benchmark.

## ELK / grid path

When semantic layout is not selected (explicit `engine: "elk"`, fallback, or
ineligible devices), ELK layered layout runs with strategy/compaction
degradation and a grid fallback. `finalizeNonSemanticLayout` then:

- applies OP graphical rotations to non-transistor two-terminal devices that
  pass the same confidence threshold (never to MOS/BJT);
- applies the placement-stage row budget if requested (see `row-budget.md`);
- re-routes when orientations or positions changed;
- reports diagnostics including `backend: "elk" | "grid"`, OP mapping counts,
  row stats, warnings and confidence warnings.

## Diagnostics

Semantic diagnostics include: `strategy` (`Semantic` / `Semantic + OP`),
`operatingPoint` (`off | valid | partial | unavailable`), `backend`,
`mappedNets`, `totalNets`, `usableHints`, `ignoredHints`, `ignored`,
`influence`, row-budget fields, `opOrientations`, `opOrderingRelations`,
`semanticGroups`, `semanticGroupsPreserved`, `placementMs`, `routingMs`,
`warnings`, `confidenceWarnings` and `strictFailure`.

`operatingPointStatus` returns `off` without hints, `unavailable` when hints
exist but none match, `partial` when hints were ignored, had low confidence or
warnings, otherwise `valid`.

## Determinism and safety

- Device parts/bands/constraints are sorted explicitly by key and weight;
  insertion tie-breaks keep the original index.
- Coordinates are rounded (`snap 10`) before routing.
- Electrical connectivity is not modified: only positions and graphical
  orientations change; all terminal names/net IDs survive.
- With `useOperatingPoint = false` and no hints, the baseline semantic/ELK
  outputs are bit-for-bit reproducible (covered by Gate 8 regression tests).
