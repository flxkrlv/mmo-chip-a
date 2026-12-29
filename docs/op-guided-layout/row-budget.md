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

- The distinct rounded baseline skyline center Y values are sorted ascending
  and numbered `0…R-1` (zero-based visual row indices). Every device (and
  differential tail) is mapped to the index of its baseline row.
- Each baseline visual row `r` is placed into chunk `floor(r / maxRows)` at
  folded row `r % maxRows`. Because the indices describe actual drawn rows,
  every budget below the baseline row count changes the geometry: there is no
  plateau where budgets between the raw constraint-level count and the baseline
  visual-row count produce the same drawing.
- Budgets at or above the baseline row count do not fold
  (`rowLimitApplied: false`) and leave the baseline placement unchanged.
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
- Regression coverage (`NetlistDraw/packages/core/test/op-guided-regression.test.ts`):
  14 parallel stacks × 8 series resistors have 16 baseline skyline rows; budgets
  8, 9, 10, 11, 12 and 13 in both soft and strict produce 6 distinct geometries,
  `actualRows === maxRows`, `rowLimitSatisfied: true`, no `strictFailure`,
  identical electrical signatures and clean drawing checks. Budgets equal to or
  above the baseline row count restore the baseline geometry signature.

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

## Avoiding a stale local NetlistDraw build

When MMO-CHIP-A uses the locally linked NetlistDraw checkout, a live "plateau"
where presets 8–12 look identical and only 13 or Auto changes the drawing was
traced to a stale Vite prebundle, not to the folding code: the browser was
still loading an older optimized copy of `netlistdraw` without the actual-row
folding. After changing NetlistDraw, rebuild and relink it
(`npm run build:packages` in NetlistDraw, then
`node scripts/link-netlistdraw-local.mjs --build` in MMO-CHIP-A), stop the
running Vite server, remove `frontend/node_modules/.vite` (and
`node_modules/.vite`), and restart Vite with `--force` (and reload the
browser). With a fresh build, every budget below the baseline row count
(including 2…13 for the 14-row live schematic) produces distinct geometry and
Auto restores the baseline byte-for-byte.
