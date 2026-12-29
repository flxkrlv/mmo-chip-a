# Independent vertical row budget

The vertical row budget limits the number of device rows in a layout. It is a
placement-stage mechanism in NetlistDraw and is completely independent of DC
operating-point hints: it works with or without `electricalHints`.

## API and validation

```ts
layoutCircuit(circuit, {
  verticalPlacement: { maxRows: 3, mode: "soft" /* or "strict" */ },
});
```

- `maxRows`: optional positive integer; `0`, negative, fractional, `NaN` and
  `Infinity` throw `RangeError`. Non-object values throw `TypeError`.
- `mode`: `"soft"` (default) or `"strict"`; anything else throws `RangeError`.
- UI presets are `2…12` plus custom positive integer and Auto. Auto maps to
  `maxRows: null` → no `verticalPlacement` passed. Invalid stored values are
  ignored by `verticalPlacementFromPreferences()`.
- `rowLimitMode` preferences default to `"soft"`.

## Semantic placement budget

`placeBranches()` computes vertical levels from union-find ranks after
normalization and first builds the unbounded placement, including skyline
packing for wide schematics (> 14 columns). The baseline row count is measured
from the actual placed device Y coordinates **after** skyline packing, not from
the raw constraint-level count: a wide schematic can have only a few constraint
levels yet spread its branch groups over many more visual rows. Folding runs when
`requestedRows` is set and the measured baseline rows exceed it:

- All rows are mapped to one-based levels sorted by rank. Each level is placed
  into chunk `floor(level / maxRows)` at folded row `level % maxRows`.
- Columns/bands are preserved inside chunks; bands and columns are emitted in
  deterministic order. Each chunk becomes a horizontal block of columns, so a
  long vertical stack reads left-to-right across chunks.
- Semantic group members (mirrors, pairs, active loads) stay adjacent inside a
  chunk; differential tails are reattached at the pair's chunk midpoint or
  emitted in their own folded slot when separated from their pair.
- After positions are built, `actualRows` is the number of distinct rounded
  device Y coordinates; `rowLimitApplied` records whether folding ran.
- `semanticLayout` still adds rails, I/O, hierarchy blocks and routes, so the
  electrical connectivity and terminal anchors remain valid.
- Selecting a budget or switching soft/strict re-runs layout, so the schematic
  geometry is redrawn even with OP off; selecting Auto removes
  `verticalPlacement` and reproduces the baseline drawing byte-for-byte.

### Soft vs strict

- `rowLimitSatisfied = requestedRows === undefined || actualRows <= requestedRows`.
- `rowViolations = max(0, actualRows - requestedRows)`.
- **Soft**: if the budget cannot be met (e.g. constraints/locked devices or
  non-semantic path), layout is still returned and a warning is reported when
  exceeded. Soft mode intentionally prioritizes readability over a hard cap.
- **Strict**: the budget is treated as mandatory. If it still cannot be met,
  layout still returns a valid drawing but reports `strictFailure: true`, a
  warning `Strict row limit N could not be satisfied (actual M).`, and
  `rowLimitSatisfied: false`; UI displays the strict-failure warning. Tests
  assert strict diagnostics and valid connectivity rather than dropping the
  sheet.

## ELK / grid budget

`runInteractiveLayout()` validates the budget and passes it through to
`finalizeNonSemanticLayout`. Rows are counted by clustering device center Y
within `eps = max(15, 0.35 · average device height)`. If the clustered count
exceeds `maxRows`:

1. Device columns are clustered by X center within
   `xEps = max(20, 0.6 · average device width)`.
2. Each device is assigned to row `clusterRow % maxRows` and chunk
   `floor(clusterRow / maxRows)`.
3. Chunks are emitted as row-major blocks; multiple devices sharing a row in a
   column become adjacent sub-columns to avoid overlap.
4. Pitch/height use the same defaults as semantic placement. Locked devices
   (`excludeKeys`) are excluded from reflow and keep their stored positions;
   movable devices are offset to the right/below locked bounds when present.
5. Auxiliary power/I/O/block-pin nodes are re-anchored around the new device
   area, wires are re-routed, and bbox is recomputed.

`reportedRows = max(clusteredDeviceRows, lockedDeviceCount)`: each locked device
may occupy its own row, so locked devices are conservatively counted. Strict
failure is reported if `reportedRows > maxRows`.

## Diagnostics and UI

Layout diagnostics expose `requestedRows`, `actualRows`, `rowLimitMode`,
`rowLimitSatisfied`, `rowLimitApplied`, `rowViolations`, `strictFailure` and
warnings. The settings panel shows Auto / preset / custom rows with soft/strict
notes and the compact diagnostics bar shows `N rows`, `limit N met/exceeded`.
A strict failure shows an explicit localized warning (`Strict row limit N was
not met (actual M rows).`).

## Interaction with other features

- OP hints and row budget are orthogonal: the row budget is applied in the same
  placement stage whether hints are absent, valid, partial or disabled.
- Manual placement locks stay untouched; saved positions are applied by the
  host after layout, as before.
- Collapse equivalents, MOS bulk visibility and hierarchy child cells use the
  same options; hierarchical child cells receive the same `verticalPlacement`.
- Routing is re-run for non-semantic layouts when reflow moves pins; semantic
  folding happens before routing.

## Observed benchmark effect

Across the 18 synthetic benchmark circuits (soft mode 3/4/6, no OP):

| Mode | Mean rows | Mean crossings | Mean bends | Mean wire length | Mean bbox (W×H) |
|---|---:|---:|---:|---:|---:|
| A baseline | 3.61 | 1.17 | 13.28 | 2158.56 | 746.06×548.89 |
| B-3 | 2.56 | 1.17 | 14.78 | 2497.83 | 935.56×596.67 |
| B-4 | 2.67 | 1.17 | 14.33 | 2477.83 | 915.56×610 |
| B-6 | 2.89 | 1.17 | 13.89 | 2444.50 | 895.56×636.67 |

The budget reduces rows as requested (e.g. the 12-row chains fold to 3/4/6)
with zero row-limit violations, zero connectivity errors and zero symbol
overlaps, at the cost of longer wires and more bends because folded stacks
advance horizontally.
