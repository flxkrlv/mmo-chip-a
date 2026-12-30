# Manual verification plan

This plan verifies the integrated feature in the local MMO-CHIP-A GUI with the
experimental NetlistDraw build linked in. It covers the Gate 8.1 regression
checklist, DC Setup, operating-point guidance, independent row budgets, the DC
voltage overlay, exports and theme switching.

## 1. Prepare and start

Requirements: Node.js 24.x, repository checkouts `mmo-chip-a` and sibling
`NetlistDraw` both on `feature/op-guided-layout`, and an existing MMO project
with at least one analog die/netlist (or create/import a synthetic project).
The benchmark circuits in `benchmarks/op-guided-layout/circuits/*.sp` are
convenient test netlists.

```powershell
# 1. Build NetlistDraw packages and link into MMO-CHIP-A (no publish, no lockfile change)
cd F:\MMOCHIP\NetlistDraw
npm run build:packages
cd F:\MMOCHIP\boron\mmo-chip-a
node scripts/link-netlistdraw-local.mjs --build

# The link script clears both Vite dependency caches
# (frontend/node_modules/.vite and node_modules/.vite). Vite is configured with
# optimizeDeps.exclude for netlistdraw/@netlistdraw/react, so rebuilt files are
# served directly; restart the Vite dev server if it was already running.

# 2. Start the MMO dev stack (backend 3001 + frontend 5173 + ML sidecar)
$env:JWT_SECRET=$null; $env:MMOCHIP_TOKEN=$null
npm run dev

# 3. In another terminal, start the benchmark gallery (port 4175)
node benchmarks/op-guided-layout/serve.mjs
```

Open:

- MMO-CHIP-A UI: `http://localhost:5173/` (backend API `http://localhost:3001/`)
- Benchmark gallery: `http://localhost:4175/`
- Machine-readable results: `http://localhost:4175/results.json`

## 2. Baseline and variants (regression checklist)

Use one analog block and record its baseline drawing with both new features
off: Layout settings → **Vertical placement: Auto**, **DC operating point →
Use node voltages for placement: off**, **Show DC voltages: off**.

| # | Check | Steps | Expected |
|---:|---|---|---|
| 1 | Determinism | Click **Arrange** twice; reload the page and open the block again | Same device positions/orientations/wires each time; saved layout unchanged |
| 2 | Electrical equivalence | Compare Netlist tab / device list before and after Arrange with OP + row budget on | Same devices, models and terminal-to-net connections; only layout changes |
| 3 | Terminal identity | Inspect device terminals on symbols (MOS D/G/S/B, passive pins, ports) | Names and connections unchanged; no renamed/swapped pins |
| 4 | No lost devices | Count devices in diagnostics/status and schematic | Identical device count before/after every layout mode |
| 5 | No new connections | Check wires in the canvas after switching modes | No wires between nets that were previously unconnected |
| 6 | No vanished connections | Check every net has wires/junctions to each pin | No open/split nets or missing junctions |
| 7 | No geometric overlaps | Zoom into dense areas with row budget 3 and OP on | No overlapping symbols or unreadable overlapping labels |
| 8 | Collapse equivalents | Toggle collapse-equivalents in Layout settings | Equivalent devices still collapse with layout hints/row budget enabled; no crash; positions preserved |
| 9 | MOS bulk visibility | Toggle Show matching MOS bulk pins / Bulk in export options | Bulk pins show/hide consistently in main and child cells, with hints and row budget on |
| 10 | Hierarchical layouts | Open a hierarchical design (`Hierarchy` blocks), open child cells and use Arrange | Child cells receive hints/row budget, stay connected to block ports, no lost pins |
| 11 | Manual placement | Drag a device (unlocked) and lock another | Dragging/locking remains available; Arrange respects locks and does not discard manual moves unexpectedly |
| 12 | Saved positions | Move devices, switch tab away/back and reload | Positions persist for the scope; Reset restores fresh layout |
| 13 | Import and export | Import/paste a SPICE netlist in Netlist; export SVG, PNG, Analog Canvas and RNL from Export | Files download/open; exported drawing matches canvas; devices/wires intact |
| 14 | Switching blocks | Switch between two DUT blocks/subcircuits in Spice Sim, then check Schematic | Each block uses only its own DC Setup/OP; no cross-block hints |
| 15 | No foreign or stale OP | Run `.op` on block A, switch to block B, then change block A netlist/models | Block B shows `otherBlock`/not configured; block A shows `Stale` after edit; neither applies hints |
| 16 | Analog Netlist vs Spice Sim layout status | Open the same die in **Spice Sim** and **Analog Netlist → Schematic → Layout settings** for the full module (`full/<module>` scope) and for a floorplan block such as `bandgap` | For the same scope both pages show the same status (`Not configured`, `Ready to run`, `Valid`, `Stale`, etc.), same mapped nets/models/DC excitation/scope; Analog Netlist never shows `unavailable`/`Not configured` when Spice Sim is configured |
| 17 | Deep link and Configure/Return scope | Open `/analog-netlist?die=<id>&dut=bandgap`, `/analog-netlist?die=<id>&dut=<module>`, `/analog-netlist?die=<id>&dut=unknown` and choose the **Flat schematic** scope; click **Configure in Spice Sim** → **Return to schematic** | `bandgap` selects the matching region/subcircuit; the full module name (even if a region has the same name) and unknown names stay on the full/flat scope; Configure sets `dut` to the current scope (module name for full, subcircuit name for `bandgap`) and Return restores the same page/search/scope |
| 18 | Row budget geometry progression | With DC OP off in Layout settings choose rows 2, 3, 4, …, 12, Custom 13, Custom 14 and Auto in both soft and strict; also switch between **Flat schematic** and block scopes | Each budget redraws/changes the schematic geometry and diagnostics; budgets below the baseline row count never plateau (no two different budgets with identical geometry); Auto restores the exact baseline; changing scope redraws and updates diagnostics |
| 19 | Light/Dark theme | Open Settings (Ctrl+,) → Appearance → Interface theme; toggle Light and Dark | Schematic, symbols, voltage overlay colors and labels remain legible in both themes |
| 20 | Vertical OP placement and suffix rails | Run `.op` on a circuit with a 20 V supply, ground, a ~0.7 V bias node and extracted suffix rails such as `VCC_1`/`GND_1`; enable **Use node voltages for placement** with Balanced, then switch to Low | Balanced/High place the 20 V source and supply-referenced mirrors at the top, 0 V ground devices at the bottom and ~0.7 V bias devices near the bottom; rows follow descending DC potential; `VCC_1`/`GND_1` render as VCC/ground symbols (not inverted or open); Low is orientation-only with baseline rows and no OP-promoted rails; no overlaps/open nets; any row budget is still met |

## 3. DC Setup and operating point acquisition

1. Open **Spice Sim** for the analog design. In the left panel confirm the DUT
   selector lists `.subckt` blocks (SPICE and native Spectre `subckt`/`ends`).
2. Select the DUT. Under **DC operating point setup** choose **DC Setup**.
3. Verify the terminal table shows each DUT pin with excitation types
   Reference / Ground, DC voltage, DC current, High impedance, External
   testbench. Apply a pin-name suggestion (if present) and confirm no voltage
   value is auto-filled.
4. Set the reference pin (e.g. GND/VSS) to Reference / Ground, supply pin to
   DC voltage (e.g. 5 V), add a bias if needed. Confirm **Generated SPICE
   sources** updates and **Show deck** displays a derived deck containing
   exactly one `.op` and no conflicting analysis/directives from the original.
5. Check **Models**: `Configured` or explicit missing-model warnings; open
   **Configure models…** if needed. Verify malformed model parameters block
   `Run .op` with a clear validation message.
6. Select backend WASM or Server, click **Run .op**. Confirm progress/cancel
   work; on success the status shows mapped nets and node voltages list.
7. Switch to **Custom testbench**: verify the editor text is preserved, edits
   do not overwrite DC Setup, and the note explains sources are not injected.
   Switch back; DC Setup table is intact.
8. Click **Configure in Spice Sim ↗** from Layout settings and confirm Spice
   Sim focuses DC Setup and shows **← Return to schematic** to go back.

## 4. Operating-point guidance and overlay

1. Return to the schematic (e.g. Spice Sim → **Schematic** tab, or the
   netlist schematic view). Open **Layout settings**.
2. Verify status: Disabled → Not configured / Ready to run / Valid / Partial /
   Stale / Failed / Unavailable, with mapped nets `N / M`, device models, DC
   excitation and scope shown.
   - **Parity check:** open the same DUT scope in **Spice Sim** and **Analog
     Netlist → Schematic → Layout settings** (full module `full/<module>` and a
     floorplan block such as `bandgap`). Both pages must show the same status
     and the same net/model/excitation/scope details. On `/analog-netlist` the
     scope selector's **Flat schematic** corresponds to the full module;
     selecting a floorplan region corresponds to its generated subcircuit
     (`sanitizeSpiceName(region.name || Region_<id8>)`). `?dut=bandgap`
     deep-links directly to that region; `?dut=<module>` and unknown `dut`
     values stay on the full/flat scope; explicit **Flat schematic** wins over
     `?dut=`.
   - **Configure/Return check:** from each scope click **Configure in Spice
     Sim**; the URL must carry `dut=<module>` for full or `dut=<subcircuit>`
     for a region, and **Return to schematic** must restore the same
     `/analog-netlist` search/scope.
3. Toggle **Use node voltages for placement** on. Keep **Voltage influence:
   Balanced**. Click **Arrange**. Confirm diagnostics show strategy
   `Semantic + OP`, OP `valid` (or `partial` with warnings), mapped/usable/
   ignored hints, OP orientations/ordering and preserved semantic groups.
4. Switch **Low / Balanced / High** and Arrange. Observe orientation/ordering
   changes and diagnostics `influence`. Low should only apply high-confidence
   hints and must keep baseline device rows (orientation-only); High may
   reorder more bands. Compare with OP off baseline.
   - **Vertical potential check (Balanced/High):** with a real `.op` (e.g. the
     bandgap or a 20 V supply/bias circuit), confirm the 20 V source and
     supply-referenced mirrors sit in the top row(s), 0 V ground-referenced
     devices in the bottom row, and ~0.7 V bias devices near the bottom.
     Mirrors/pairs stay aligned, stacks keep top-to-bottom order, X columns
     are unchanged, and the drawing has no overlaps, open nets or foreign
     contacts. Re-running Arrange twice gives identical positions.
   - **Suffix rail symbols:** when extracted nets are named `VCC_1`/`GND_1`
     and the mapped OP places `VCC_1` at the supply rail and `GND_1` at 0 V,
     both appear as power symbols with the correct VCC/ground symbol kind
     under Balanced/High. With Low influence or OP off, legacy behavior is
     preserved (no OP-promoted suffix rail symbols). Any row budget (e.g.
     rows 3, strict) is measured after the vertical remap and remains met with
     connectivity and semantic groups intact.
5. Toggle **Show DC voltages on schematic** independently of the placement
   toggle. Confirm voltage labels appear on wired nets with formatted units
   (e.g. `5.000 V`, `712.4 mV`, `-1.230 V`); unknown/unmapped nets show no
   label and never `0 V`. Toggle placement off while overlay stays on: overlay
   must remain visible.
6. Edit the netlist or a model and return to Layout settings: status becomes
   **Stale** with reasons (netlist/models/excitation/mapping changed), hints
   and overlay disappear, and Arrange uses standard layout with an explicit
   fallback reason. Re-run `.op` to refresh.
7. Test a circuit with a floating node (benchmark circuit 14) in Custom
   testbench: confirm reliability warnings and `Partial` status, and that
   diagnostics are labeled heuristic.
8. Switch to another DUT block and confirm a snapshot from the previous block
   is reported as `otherBlock` and never applied.
9. Export SVG and PNG from the canvas **Export** menu with overlay visible.
   Confirm exports omit DC voltage labels by default and the schematic is
   intact. (Headless `renderSchematicSvg` with `showNodeVoltages: true` is the
   opt-in overlay export path.)

## 5. Independent vertical row budget

1. With OP guidance off, open **Layout settings → Vertical placement**.
2. Select preset rows 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12 and **Custom** (enter a
   positive integer such as 13 or 14; invalid input such as 0/-1/decimal shows a
   validation message and is not applied). Confirm rows and `limit met/exceeded`
   in the compact diagnostics bar update after Arrange. Changing the selection
   must visibly redraw the schematic (device transforms/SVG/geometry signature
   change), not merely persist the preference; this must hold for both soft and
   strict without any `.op`. On a wide multi-stack schematic, every distinct
   budget below the baseline visual row count must yield a distinct geometry
   (no plateau where e.g. budgets 8–12 draw identically while 13 jumps); budgets
   at or above the baseline row count leave the baseline unchanged.
3. Select **Auto** and Arrange: baseline layout is reproduced byte-for-byte
   (same device positions/geometry signature), no row limit diagnostics.
4. Keep rows = 3 and switch **Prefer limit (soft)** vs **Strict limit**. Soft
   folds long stacks (e.g. benchmark 02 chain / 18 long stack) and reports
   exceed only when constraints prevent it. Strict reports
   `Strict row limit 3 was not met (actual N rows).` when impossible (e.g.
   locked devices/ELK path), still producing a valid drawing with diagnostics.
   On wide schematics (> 14 columns, e.g. many parallel branches) the trigger
   uses the actual row count after skyline packing, so a budget smaller than
   those rows must fold even if raw constraint levels are fewer than `maxRows`.
   Live verification on the 91-device die example: Auto 12 rows; rows 2/3
   soft or strict fold to 2/3 rows with `limit met` and a new geometry
   signature; returning to Auto restores the exact baseline signature.
5. Enable both a small row budget and OP guidance (e.g. rows 4 + Balanced).
   Confirm diagnostics show both row fields (`requestedRows`, `actualRows`,
   `rowLimitMode`, `rowLimitSatisfied`, `rowLimitApplied`, `rowViolations`)
   and OP fields; connectivity and semantic-group preservation stay valid.
6. With locked devices, Arrange with strict rows: locked positions stay,
   movable devices reflow around them, and strict failure is reported if
   locked + movable rows exceed the limit.
7. In an ELK layout (Layout settings → engine ELK), apply a row budget:
   columns/rows reflow, wires re-route, and no symbols overlap or foreign
   contacts appear.

## 6. Benchmark gallery

Open `http://localhost:4175/` and verify:

- All 18 circuits are listed with OP status/sim time and modes A, B-3, B-4,
  B-6, C, D, E, F-3, F-4, F-6, G (circuit 17 skips hint modes with an explicit
  message).
- Toggle circuit mode cards, inspect SVG and the mode A voltage overlay, and
  compare the benchmark table/deltas with `results.json`.
- Confirm the invariant line reports 18 deterministic baselines, 0 errors, 0
  connectivity violations and 0 electrical-preservation violations.

## 7. Cleanup / reporting

- Note any mismatch with expected results, including browser/theme and the
  block used.
- Stop servers with Ctrl+C when finished; no publish/merge is performed by the
  feature branch.
