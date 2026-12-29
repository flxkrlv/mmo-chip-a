# OP-guided layout — architecture and baseline audit

Gate 0 audit for the operating-point-guided schematic layout feature. It records
the state of both repositories before any feature edits and the integration
plan used by Gates 1–8.

## Repositories and baselines

| Repository | Branch | Base SHA |
|---|---|---|
| `mmo-chip-a` | `feature/op-guided-layout` | `2d8514d37deeb443146000a51c5ed2f54a9c3f15` |
| `NetlistDraw` | `feature/op-guided-layout` | `a39456fc8c6fc970364629efc9f37ef08c3ac733` (`origin/main`) |

The MMO-CHIP-A base already contains `2d8514d`, which normalizes native
Spectre `subckt`/`ends` lines in `shared/src/spiceNetlist.ts` before device
conversion. The NetlistDraw working tree keeps the user's pre-existing
`scripts/inspect-drawing.mjs` modification and untracked `benchmarks/reverse/`
directory untouched.

### Baseline tests

- NetlistDraw: 7 test files, 167 tests passed (`npm test`).
- MMO-CHIP-A backend: 362 tests, 355 passed, 7 skipped, 0 failed.
- MMO-CHIP-A frontend: 107 files, 871 tests passed (with `JWT_SECRET` and
  `MMOCHIP_TOKEN` cleared).

### Baseline builds

- NetlistDraw `npm run build`: core, react, cli and web build successfully;
  only Vite chunk-size warnings in the web app.
- MMO-CHIP-A `npm run build`: backend `tsc` and frontend `tsc --noEmit && vite
  build` succeed; only chunk-size warnings.

### Baseline benchmark

`NetlistDraw/benchmarks/gallery/report/results.json` (schema 1, 2026-12-19,
netlistdraw 0.2.3) stores semantic-alternate results for the open gallery
netlists using crossing, bend, length, overlap, contact, intrusion and
aligned-analog-motif metrics (`benchmarks/gallery/svg-metrics.mjs`).

## MMO-CHIP-A architecture (integration points)

- **Composition:** `shared/src/spiceModels.ts` `composeSimulationNetlist()`
  merges DUT model cards, selected library/generic models, user models and
  testbench directives, wraps a flat DUT (`WrapFlatDutResult`) and auto-
  instantiates it (`autoInstantiateDut`). `shared/src/spiceNetlist.ts` exposes
  `splitSimulationSections`, `findAnalysisDirectives`, `requestedSignals` and
  `convertNetlistToNgspice`.
- **DUT discovery:** `SpiceSimulationPage.tsx` converts the extracted Spectre
  netlist with `spectreToNgspice()`, parses `.subckt` blocks with
  `parseSubcircuits()` and removes the top module with `filterTopLevel()`.
  The latter previously assumed the last entry is always the top module; it is
  improved to detect the uninstantiated subcircuit from X-instances first and
  fall back to the old heuristic when ambiguous.
- **Simulation runner:** `frontend/src/lib/simulation/spiceService.ts` wraps a
  Comlink worker (`eecircuit-engine` WASM) or `POST /api/ngspice/run`
  (server). `sanitizeNetlistForRun()` strips interactive plotting commands and
  adds `.op` when no analysis exists. `parseDcOperatingPoint()` accepts only
  single-point results and turns vectors into a `Record<string, number>`.
- **Persistence:** `useSpicePersistence.ts` stores per-die model text, model
  selection and per-die/per-subcircuit testbench directives in localStorage.
  Global UI preferences live in `state/preferences.ts` (zustand persist,
  `mmo-chip-preferences`, version 2, explicit `partialize` whitelist). Project
  electrical data must stay in per-die/per-scope storage, never global prefs.
- **Schematic UI:** `SchematicViewPanel.tsx` wires layout preferences into the
  adapter `InteractiveAnalogSchematic.tsx`, which builds a `CircuitModel` with
  `circuitFromDevices`, calls `layoutCircuit` / `buildScene` from the
  `netlistdraw` package and renders `@netlistdraw/react`. Manual positions and
  orientations are persisted by `state/interactiveSchematic.ts`. Collapse
  equivalents and hierarchical region cells are implemented in the adapter.

### Spectre hierarchy check

The existing converter handles parenthesized and bare Spectre `subckt`/`ends`
case-insensitively; the bare `subckt name a b` form without parentheses is now
also normalized. `parseSubcircuits()` supports named and unnamed ends, mixed
case and nested bookkeeping, and `filterTopLevel()` preserves the legacy
last-entry fallback when instantiation evidence is ambiguous.

## NetlistDraw architecture (integration points)

- **Public pipeline:** `parseNetlist` → `loadCircuit` / `circuitFromDevices`
  → `layoutCircuit` → `buildScene` → `renderSchematicSvg` /
  `exportAnalogCanvas`. `packages/react` renders the scene on an interactive
  pan/zoom canvas and persists positions/locks/orientations through a zustand
  store.
- **Layout:** `layout/engine.ts` `runInteractiveLayout()` tries
  `semanticLayout()` first for auto/semantic vertical layouts, otherwise runs
  ELK layered with fixed pin ports and orthogonal routing (with strategy and
  compaction degradation and a deterministic grid fallback).
- **Semantic placement:** `layout/topology.ts` recognizes diode-connected
  devices, mirrors, cascode mirrors, differential pairs, active loads, gain
  stages, inverters, shared bias and cross-coupled pairs. `layout/placement.ts`
  `placeBranches()` builds union-find rank constraints per branch, merges
  disjoint columns into bands, orders bands with bounded insertion sweeps,
  packs large schematics with a skyline, and returns centers, orientations,
  pitch and height. `layout/semantic.ts` places symbols on conduction axes,
  adds power/io nodes, reserves obstacles and routes all nets with `TreeRouter`.
- **Scene and labels:** `scene.ts` `buildScene()` assembles render nodes and
  runs `render/labels.ts` `placeSceneLabels()` which places collision-aware
  labels. The React canvas renders labels with `nodeLabels()`.
- **Baseline invariance requirement:** all new behavior is gated by
  `electricalHints` and/or `verticalPlacement`; with both absent the existing
  code paths and outputs are unchanged.
- **Dependencies:** NetlistDraw core stays free of ngspice, WASM, server,
  models and testbench code. OP data reaches it only as serializable
  `ElectricalLayoutHints` through the public API.

## Implementation plan

1. **Gate 1 (MMO):** Add a framework-independent operating-point snapshot
   store, explicit node mapping service, derived `.op` deck builder, model/
   excitation validation, fingerprints and cache invalidation. The lifecycle
   lives outside React components so tab switches preserve valid results.
2. **Gate 2 (MMO):** Add a DC Setup / Custom testbench mode switch in Spice
   Sim with terminal excitation table (reference, DC V, DC I, high-Z,
   external testbench), generated source preview, deck preview, model warnings
   and Run `.op`. Existing user testbench text is never overwritten.
3. **Gate 3 (MMO):** Add UI preference fields (`useOperatingPoint: false`,
   `voltageInfluence: "balanced"`, `showNodeVoltages: false`,
   `maxDeviceRows: null`, `rowLimitMode: "soft"`), layout settings groups,
   OP status states, explicit fallback and "Configure in Spice Sim" navigation
   with return to schematic. Per-die/per-scope DC setup is stored separately
   from global preferences.
4. **Gate 4 (NetlistDraw):** Public `ElectricalNodeHint(s)` /
   `VerticalPlacementOptions` API, exact canonical net resolution (no substring
   matching, zero default or ambiguous matches), validation, diagnostics and a
   placement-stage row-budget algorithm (column chunking in semantic placement,
   connectivity-aware reflow and local rerouting for non-semantic paths) with
   soft/strict modes. Document a local no-publish linkage workflow.
5. **Gate 5 (NetlistDraw):** Principal-terminal voltage extraction, deadband
   and confidence handling, graphical rot-180/ordering orientation for
   passives/chains and constrained transistors without changing terminal
   identity, net assignments or models.
6. **Gate 6 (NetlistDraw):** Normalized relative-voltage relationships,
   influence presets (low/balanced/high), semantic-group preservation and
   deterministic vertical ordering constraints before routing.
7. **Gate 7 (NetlistDraw + MMO):** Operating-point validity diagnostics,
   confidence warnings, independent DC voltage overlay with unit/format rules,
   tooltip and exported-off default, compact layout diagnostics report and
   MMO integration.
8. **Gate 8:** Synthetic fixtures (18 required circuits), baseline regression
   tests, benchmark modes A–G and metrics, local HTML comparison gallery, docs
   suite and full test/build verification.
