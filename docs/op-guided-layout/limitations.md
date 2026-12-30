# Limitations and open items

The feature is experimental and optional. This list records known limits of the
current implementation so they are not mistaken for defects or guarantees.

## Operating-point infrastructure (MMO-CHIP-A)

- **Synthetic validation scope.** The Gate 8 benchmark and regression suites
  use open synthetic circuits; real silicon-extracted netlists and real
  foundry models were not benchmarked. Heuristic reliability thresholds are
  tuned on synthetic cases and are explicitly marked `heuristic: true`.
- **Derived deck transformation is conservative.** Conflicting analyses,
  `.save`/`.print`/`.plot`/`.measure`/`.step` and `.control` blocks are stripped
  from the derived copy. A custom testbench whose behavior depends on complex
  control logic needs explicit DC Setup instead; the UI reports the stripped
  items.
- **Model validation** checks referenced model cards and malformed parameter
  syntax in the derived deck. Generic model cards are flagged as a warning, not
  a hard error, and simulated values may differ substantially from real
  devices.
- **Node mapping is exact-only by design.** Matching never uses substring or
  suffix heuristics. Renamed local nodes, unexpected sanitization differences
  or ambiguous duplicate names are excluded (safe, but may make a snapshot
  `partial` or `unavailable`). Users can supply explicit aliases/exported
  names/global bindings and collapse equivalents; automatic inference is not
  attempted.
- **Fingerprints** cover normalized netlist, models, excitation and mapping
  inputs. A change in an input that normalizes to the same text (comments,
  whitespace, case) correctly keeps the snapshot fresh; changes outside those
  fingerprints (e.g. external server environment or ngspice version) are not
  detected.
- **Timeout** defaults to 30 s; large decks or slow server-side runs may need a
  larger configured timeout. Cancellation aborts the run and marks it
  `failed`, leaving the previous snapshot state per store semantics.
- **Snapshot store** uses browser `localStorage` when available; private modes
  or full quota can prevent persistence across reloads (in-memory store still
  works during the session). Corrupt entries are ignored.
- **`filterTopLevel` remains heuristic.** Gate 0 improved it to detect the
  uninstantiated block from X-instances first, falling back to the legacy
  last-subcircuit rule when ambiguous. Netlists with multiple uninstantiated
  top candidates still need manual DUT selection in Spice Sim.

## Layout guidance (NetlistDraw)

- **Placement scope.** OP hints adjust graphical orientation of non-transistor
  principal-terminal pairs, semantic band ordering, and (at `balanced`/`high`
  influence) vertical row assignment from DC potential. Transistors are never
  rotated by OP; vertical remapping works on structural equality units (paired
  devices move together) and preserves stack order and X columns. There is no
  analog matching, symmetry enforcement, wire-length optimization or layout
  compaction driven by OP. `low` influence remains orientation-only.
- **No quality guarantee.** Real-ngspice mode D reduced voltage-order
  inversions to 0 but increased mean wire length by +13% (+283.94 px), mean
  rows by +0.29 and bbox size, with slightly more crossings (+0.06 mean);
  passive networks (divider, bridge, floating nodes) can grow substantially
  because polarity-driven orientation differs from legacy rail flipping.
  Balanced is the default recommendation; high influence is experimental.
- **Low-confidence and partial hints.** Warnings/factors lower confidence and
  can make diagnostics `partial`; placement still applies hints above the
  influence threshold. Unknown, ambiguous, conflicting or invalid nets are
  never treated as 0 V and produce no orientation or label.
- **Rails.** Normalization uses `referenceVoltage`/`supplyVoltage` when present
  and falls back to observed min/max mapped voltages; circuits with a single
  mapped voltage or zero span get no relative-potential ordering. Supply-like
  suffix names such as `VCC_1`/`GND_1` are recognized only under active
  `balanced`/`high` OP guidance and only when their hint passes the confidence
  threshold and lies within 1e-3 of a normalized rail; `low` influence and
  inactive hints keep legacy rail naming. Unknown or intermediate nets are
  never classified as rails or shown as 0 V.
- **Row budget.** `soft` is best-effort by design. `strict` reports
  `strictFailure` and still returns a valid best-effort drawing rather than
  refusing to lay out. For ELK/grid reflow, locked devices (`excludeKeys`) are
  excluded from reflow, keep stored positions, and are counted conservatively
  (`max(clustered rows, locked count)`), so a strict limit can fail when locked
  devices + movable rows exceed it. Row counting uses rounded semantic Y levels
  or a center-Y cluster tolerance (`max(15, 0.35 × avg height)`) for ELK.
- **Row-budget geometry cost.** Folding long stacks reduces rows but increases
  horizontal extent, wire length and bends (see benchmark table). It does not
  try to minimize wire length across chunks.
- **Routing.** Semantic routing uses the deterministic `TreeRouter`; row-budget
  folding may create longer paths. ELK routing runs before row reflow and is
  re-routed when positions change, but post-refold routing quality is not
  optimized.
- **Determinism** holds for fixed inputs and code; the operating-point hints
  must themselves be deterministic. Differential ngspice/WASM builds or
  platform floating-point differences are outside the guarantee. Mode A
  baseline is reproducible for the tested circuits.
- **Overlay.** Only nets with resolved hints and visible wire segments get
  labels; collision-aware placement may omit/offset labels. Unknown or invalid
  voltages are omitted, never shown as 0 V. React overlay rendering is covered
  by core geometry/label tests and integration tests, not browser DOM snapshot
  tests. Canvas UI SVG/PNG exports intentionally omit the overlay; headless
  `renderSchematicSvg(..., { showNodeVoltages: true, electricalHints })` is
  opt-in. Analog Canvas/RNL exports include devices/wires only, not overlays.
- **Saved positions and manual placement.** Layout guidance does not override
  user-saved positions/locks; applying a new layout mode updates only unlocked
  devices. Saved manual positions persist separately per scope and can make
  the visible drawing differ from the automatic layout diagnostics.
- **Import/export.** There is no layout-file import parser in either project.
  Netlist/SPICE import and SVG/PNG/Analog Canvas/RNL/JSON export continue to
  work; layout state is persisted internally per scope. Exporters do not accept
  foreign layouts.
- **Stale/foreign OP safety.** A snapshot for another block or an outdated
  snapshot is never applied; the UI shows `Stale`/`otherBlock` reasons and
  falls back to standard Arrange.
- **Performance.** Semantic layout is synchronous on the UI thread. The
  benchmark shows sub-millisecond semantic placement and ~29 ms ELK placement
  on the synthetic set, but very large real schematics may need debouncing or
  worker offload; no such offload is implemented.
- **No publishing.** Changes stay on `feature/op-guided-layout` branches.
  NetlistDraw packages are linked locally by copying `dist`
  (`scripts/link-netlistdraw-local.mjs`); no npm publish, lockfile change,
  merge to `main` or deployment is performed.
- **Generated benchmark log.** `benchmarks/op-guided-layout/last-run.log` is a
  generated artifact and excluded from commits; `results.json` and
  `gallery/index.html` are committed deliverables.
- **Test coverage gaps.** GPU/browser visual regressions, real touch devices,
  and React DOM tests for the voltage overlay layer are not automated; manual
  GUI verification is documented in `manual-test-plan.md`.
