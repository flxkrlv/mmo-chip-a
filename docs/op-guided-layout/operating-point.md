# DC operating point (MMO-CHIP-A)

This document describes the reusable DC operating-point (OP) infrastructure in
MMO-CHIP-A. NetlistDraw never runs a simulator; it only receives resolved node
voltages through its public `ElectricalLayoutHints` API.

## Guarantees

- The extracted DUT netlist and the user's testbench are never mutated. All
  changes happen in a derived `.op` deck.
- The OP lifecycle is framework-independent and lives outside React components
  (`frontend/src/lib/simulation/operatingPoint/store.ts`). Results and DC Setup
  configurations survive tab switches and page reloads.
- Every snapshot is stored per project/die/scope and validated by electrical
  fingerprints; layout preferences and view state never invalidate it.
- Unknown, ambiguous or unmapped nodes are never treated as `0 V`. Only the
  explicit SPICE reference node `0` maps to 0 V.
- Reliability findings are explicitly heuristic (`heuristic: true`), never hard
  circuit facts. Voltages outside the estimated supply range are informational.

## Data model

Types live in `frontend/src/lib/simulation/operatingPoint/types.ts`.

```ts
interface DcOperatingPointSnapshot {
  id: string;
  projectId: string;
  dieId: string;
  scope: { kind: "full" | "subcircuit"; name: string; instancePath?: string };
  backend: "wasm" | "server";
  netlistFingerprint: string;
  modelsFingerprint: string;
  excitationFingerprint: string;
  mappingFingerprint?: string;
  createdAt: string;
  status: "valid" | "partial" | "invalid" | "stale" | "failed";
  nodeVoltages: Record<string, number>;      // raw simulator vectors
  deviceCurrents?: Record<string, number>;   // raw current vectors
  diagnostics: OperatingPointDiagnostics;
}
```

`DcSetupConfig` stores `mode` (`"dcSetup"` or `"customTestbench"`), terminal
excitations (`reference`, `dc_voltage`, `dc_current`, `high_z`, `external`),
optional `temperature` (°C) and an optional `customReferenceTerminal` for the
custom testbench mode. Switching modes never overwrites the other mode's data.

### Store and persistence

`DcOperatingPointStore` is a small observable store with optional `localStorage`
persistence (injectable storage for tests). Keys:

- `mmo-chip-op:snapshot:<projectId>:<dieId>:<scope>`
- `mmo-chip-dc-setup:<projectId>:<dieId>:<scope>`

where `<scope>` is `kind:name` plus an optional `:instancePath`, URI-encoded.
Corrupt or structurally invalid stored entries are ignored on read. Per-die and
per-scope DC data never goes into global UI preferences.

## DC Setup workspace

`SpiceSimulationPage.tsx` hosts the setup workspace (`DcSetupPanel`) with two
modes:

1. **DC Setup** — one row per DUT terminal with an excitation kind and value.
   Suggestions come only from pin names; no voltage or current values are
   assumed. The selected reference terminal is rewired to SPICE node `0` in the
   derived deck only.
2. **Custom testbench** — the existing user testbench text is used as-is for
   the derived `.op` deck. The editor text is never overwritten by switching
   modes. An optional reference terminal can be rewired to node `0`.

The panel shows generated SPICE sources, the derived deck preview, model
warnings (including generic model cards), terminal/model/excitation status,
Run `.op`, Re-run and Cancel. Existing testbench persistence remains unchanged.

### Derived deck

`deck.ts` `buildDerivedOpDeck()` creates a separate deck:

- DC Setup mode generates one source per configured terminal; `customTestbench`
  composes DUT + testbench models.
- Conflicting analyses, `.save`/`.print`/`.plot`/`.measure`/`.step` directives
  and `.control` blocks are stripped from the derived copy only (reported in
  diagnostics, with warnings for state-changing control blocks).
- The chosen reference terminal is rewired to node `0` in the derived copy only
  when needed.
- Exactly one `.op` is inserted before `.end`.
- Model validation checks that referenced device models have cards (own DUT
  cards, selected library options or custom text). Malformed model cards with
  missing/non-numeric required parameters mark the deck invalid before any
  simulator run; missing models are reported explicitly.

## Runner

`runner.ts` `runOperatingPoint()` uses injectable dependencies (defaulting to
`spiceService`):

- Backends: `wasm` (`eecircuit-engine` Web Worker) or `server`
  (`POST /api/ngspice/run`).
- Default timeout: 30 000 ms (`DEFAULT_OP_TIMEOUT_MS`), external `AbortSignal`
  cancellation and in-flight run registry deduplication per project/die/scope.
- Validation failures produce a snapshot with status `invalid` and no simulator
  launch. Timeouts/cancellation/simulator errors produce `failed`.
- Only a single-point result (`numPoints === 1`) is accepted. Multi-point or
  empty output is `failed`. Non-finite vectors are excluded and make the
  snapshot `partial`. Time/frequency vectors are ignored; current vectors are
  separated from node voltages.
- After mapping, heuristic reliability diagnostics are computed, attached to
  diagnostics and applied as per-net warnings/confidence factors.

## Fingerprints and cache invalidation

`fingerprints.ts` computes 64-bit FNV-1a fingerprints (16 lowercase hex chars):

| Fingerprint | Inputs |
|---|---|
| `netlist` | scope + normalized DUT netlist (comments, blank lines, whitespace and case ignored) |
| `models` | normalized final `.model` cards (DUT + selected library + custom) and model selection ids |
| `excitation` | mode, temperature, sorted terminal excitations, normalized custom testbench text, custom reference |
| `mapping` | explicit exported names, aliases, collapse equivalents and hierarchical instance path |

A snapshot is fresh only when all current fingerprints match. A mismatch marks
the snapshot `stale` with explicit reasons (`netlist changed`, `models changed`,
`DC excitation changed`, `node mapping changed`) on lookup; layout, pan/zoom,
theme, saved positions and placement preferences are deliberately excluded.

## Reliability diagnostics (heuristic)

`reliability.ts` inspects the DUT netlist, mapping and simulated values. Every
finding has `heuristic: true`. Findings that name nets attach a warning and a
confidence multiplier to mapped hints (minimum when several apply):

| Finding code | Confidence factor | Main trigger |
|---|---:|---|
| `floating_nodes` | 0.35 | node without a DC-conducting connection (capacitor/gate-only/open) |
| `no_dc_path` | 0.4 | node not reachable from reference/network root |
| `unset_inputs` | 0.5 | DUT terminal with no DC excitation/DC path |
| `conflicting_names` | 0 | ambiguous/conflicting node mapping |
| `invalid_reference` | 0.5 | reference terminal missing/non-zero, or simulator node `0` non-zero |
| `missing_supply` | 0.6 | no non-zero DC voltage source, or supply excitation not mapped |
| `self_biased_zero_op` | 0.3 | all internal mapped nodes at reference while supply is energized |
| `zero_voltage_span` | 0.3 | all simulated voltages equal (non-zero) |
| `zero_operating_point` | 0.2 | all simulated voltages zero |
| `switched_capacitor_op` | 0.6 | capacitor/clock structure suggesting a clocked circuit |
| `voltage_outside_supply_range` | 0.8 | mapped node outside estimated supply range ±max(0.5 V, 15% span) — informational |

Additional non-net findings: `non_finite_vectors`, `missing_models`,
`insufficient_node_mapping`, `multiple_supply_domains` (info),
`dead_bias_branches` (all currents ≈ 0 while sources are energized).

## Layout state resolution

`layoutState.ts` `resolveOperatingPointLayout()` is pure over the store and
produces a serializable resolution with status, localized keys, diagnostics,
preview mapping and optional hints.

Statuses: `disabled`, `notConfigured`, `readyToRun`, `running`, `valid`,
`partial`, `stale`, `failed`, `unavailable`.

Reasons: `modelsRequired`, `excitationRequired`, `noOperatingPoint`, `outdated`,
`simulationFailed`, `insufficientMapping`, `otherBlock`, `notConfigured`.

Rules:

- `canApplyHints` is true only for a fresh, enabled snapshot with mapped nodes
  that resolved to usable hints (statuses `valid` or `partial`).
- `overlayHints` is independent of `enabled`: the DC voltage overlay can display
  a fresh mapped snapshot even when OP-guided placement is switched off.
- `stale`, `failed`, `unavailable` and `otherBlock` expose no `hints` and no
  `overlayHints`. A snapshot for a different block is never used; the resolver
  reports `otherBlock` and keeps it only for diagnostics.
- `partial` is reported when the snapshot is partial, mapping is incomplete,
  hints were ignored, or ngspice reported errors.
- `verticalPlacementFromPreferences()` is completely independent of OP and
  discards invalid `maxDeviceRows` values (only positive integers are passed).

## Defaults

| Setting | Default |
|---|---|
| `useOperatingPoint` | `false` |
| `voltageInfluence` | `"balanced"` |
| `showNodeVoltages` | `false` |
| `maxDeviceRows` | `null` (Auto / no budget) |
| `rowLimitMode` | `"soft"` |
| `DEFAULT_OP_TIMEOUT_MS` | `30_000` |

## Local integration and tests

Build NetlistDraw and copy its `dist` into MMO-CHIP-A without publishing:

```powershell
# in NetlistDraw (feature/op-guided-layout)
npm run build:packages
# in mmo-chip-a
node scripts/link-netlistdraw-local.mjs --build
```

The link script clears both `frontend/node_modules/.vite` and
`node_modules/.vite`; Vite excludes `netlistdraw`/`@netlistdraw/react` from
dependency prebundling (only `elkjs` is prebundled) and serves the rebuilt ESM
directly. Restart the Vite dev server after relinking. Focused tests run from
`frontend/`:

```powershell
$env:JWT_SECRET=$null; $env:MMOCHIP_TOKEN=$null
npx vitest run src/lib/simulation/operatingPoint
```
