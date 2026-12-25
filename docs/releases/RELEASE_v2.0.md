# v2.0 — Schematic-First Analog Netlist, RNL Drawings, NetlistDraw, QOI Tiles

> **Changes since v1.9-alpha (`2896347`).** Schematic rendering now runs on the
> shared NetlistDraw engine, the Analog Netlist page is a real schematic-first
> workspace, schematics can be exported to Rich Netlist (RNL) with full version
> history, and the die-viewer stack gained QOI tiles, faster imports, trace
> regions and safer persistence.

## Schematic-first Analog Netlist workspace

- New workspace layout with contextual **Code / Schematic / Graph** actions,
  a searchable device and block panel, project rail settings, and single-pane
  or split presentation.
- Two-way selection between Code device rows and schematic symbols.
- Optional **equivalent blocks** for series/parallel resistors and capacitors
  and compatible parallel transistors. The original netlist stays intact; the
  tooltip describes the connection tree and member terminal nets.
- Workspace preferences (single/split mode, both pane choices, equivalent
  collapse) are stored per account, with a separate local profile when auth is
  off. Tool and assistant links no longer replace the saved workspace.
- **Semantic overlay** highlights recognized analog structures such as current
  mirrors, differential pairs and active loads.
- Existing manual schematic edits are kept separately from automatic layout;
  old mixed position stores are backed up before migration.

## NetlistDraw renderer

- The in-project schematic engine was replaced by the shared
  [NetlistDraw](https://github.com/flxkrlv/NetlistDraw) engine and published
  [`@netlistdraw/react`](https://www.npmjs.com/package/@netlistdraw/react)
  canvas package. Roughly 7,600 lines of duplicated renderer code were removed.
- Netlist settings, hierarchy navigation, host preferences and RNL integration
  stay in mmo-chip-a; layout and rendering come from NetlistDraw.
- **Show MOS bulk leads** export option keeps every bulk lead as a dashed route,
  including bodies on the default rail. With it off, unambiguous default-rail
  NMOS/PMOS uses the compact three-terminal symbol while explicit body-bias
  connections remain visible.
- Fixed ELK layouts that silently returned non-finite coordinates (for example
  `Infinity` in node positions or edge bend points) and froze the tab. Layout
  results are validated, non-finite segments are skipped, and corrupt stored
  positions are pruned or treated as absent.

## RNL export, editing and version history

- The Schematic toolbar's **RNL** action exports the current schematic as
  **SPICE+RNL** or **Spectre+RNL** through the external
  [analog-canvas](https://github.com/cascode-ai/analog-canvas) headless MCP
  (`--local`, `netlist_code rnl:true`) and stores the result beside the project
  under `rnl/<module>.rnl`.
- New **RNL** tab (`Alt+5`) edits and saves the text and renders it with the
  official MIT RNL web viewer in canvas mode. On plain-HTTP LAN addresses where
  WebCrypto is unavailable, the tab offers **Full viewer** in a top-level
  secure-context tab while keeping the text editor.
- Spectre export uses native syntax (`simulator lang=spectre`, `global 0`,
  `subckt`/`ends`) and opens as `<module>.scs`; SPICE export remains
  CDL/HSPICE. A dialect selector switches between them.
- RNL records are normalized on read and write: wrapped continuation lines are
  joined and a missing `;` is closed. Non-comment SPICE/Spectre statements stay
  byte-for-byte unchanged.
- Hierarchy blocks export as real child cells with their devices, internal
  nets, ports and power markers; the parent uses a hierarchical symbol and its
  wires land on the derived pins.
- **Version history** under `rnl/history/<module>/`: every schematic export,
  agent write and manual save becomes a version with author, note,
  added/removed line counts and a line diff. Restore writes an old text as a
  new version. Files predating history are adopted as a baseline.
- **Pin snapshot** freezes regeneration (`409 frozen`); regenerating over agent
  edits asks for confirmation (`409 agent-edits`). The RNL tab shows history,
  diffs, restore, pin and overwrite controls.
- A connectivity fingerprint marks the drawing **may be stale** after a
  schematic change without flagging value or preference changes.
- MCP tools added: `rnl_read`, `rnl_write` (with a user-visible `note`) and
  `rnl_history` (list, or one version's text and diff). A user rollback appears
  as an `author: "user"` version with `restores`.
- Analog-canvas discovery searches `CHIPTOOL_ANALOG_CANVAS_HOME`,
  `ANALOG_CANVAS_HOME`, `_refs/analog-canvas` and `../_refs/analog-canvas`;
  `npm run analog:rnl:setup` reports or builds the checkout. A stock
  analog-canvas main/release checkout is sufficient.

## SPICE / Spectre export correctness

- Flat CDL, Spectre and HSPICE exporters now receive the extractor's matched
  pad net IDs explicitly. The outer `.subckt` declares only die pads as
  top-level formals; internal nets and single-terminal nets stay internal.
- Hierarchical exports declare only nets crossing a device region or reaching a
  die pad on each child interface. Region instantiations reuse the child's
  ordered port list, and hidden supply connections remain one electrical net in
  the parent even when the overview omits their wire.
- External pins are preserved even when attached to only one region; net `0`
  and negative IDs are excluded; names are sanitized consistently.
- Spectre now emits native `subckt NAME (...)` / `ends NAME` instead of
  dot-prefixed CDL-style cards, and supplies are no longer blindly appended to
  every port list.
- Extraction CLI (`scripts/netlist-export.ts`) uses the same explicit interface
  data.

## Image pipeline: QOI tiles and faster imports

- Added **QOI** as a third tile format (`jpg | png | qoi`) for base die images
  and overlay images, alongside a dependency-free codec in `shared/src/qoi.ts`.
- `.qoi` files can be imported directly; overlay uploads also accept
  `?tileFormat=qoi` for PNG/JPEG/WebP sources. Tile routes serve
  `image/qoi`; manifest, disk scans, crop assembly and project ZIP round-trips
  follow `tileFormat`.
- QOI originals are converted once at import to a lossless tiled pyramidal TIFF
  for sharp-based readers (ML/CV), keeping lazy tile generation fast. Browser
  tiles are fetched as bytes and decoded to `ImageBitmap` in a worker pool
  (`frontend/src/renderer/qoi/`).
- Fixed overlay `<img>` tiles rendering at zero size after the tile refactor.
- PNG/JPEG originals are now converted at import (and on project ZIP import)
  to tiled LZW pyramidal TIFF, so tiles are cut from stored resolution levels
  instead of re-decoding the whole source per tile. TIFF originals are kept
  byte-for-byte.
- New **`npm run import-die -w backend -- <file>`** CLI imports a die directly
  from disk.
- Demo/test generator: `npm run qoi:demo -w backend`; documentation in
  [`docs/guides/QOI.md`](../guides/QOI.md).

## Die viewer, trace regions and floorplans

- **Persisted trace regions** (`rect`/`poly`) restrict vectorization to chosen
  areas; absent regions mean the whole die. **Trace blockages** exclude traces
  inside them even when nested in a region (blockage wins). Both are editable,
  undoable and rendered with their own styling.
- Trace toolbar controls are gated to the **Trace** tab.
- Right-click a cell or a selection for **Make floorplan around cell/selection**,
  creating an orientation-aware rectangular floorplan region enclosing the
  footprint with its naming popover opened immediately.
- Browser scrollbars are themed to the app's gray palette.

## Reliability and resource bounds

- Every persisted project JSON file (annotations, metadata, indexes, users,
  shortcuts, folder metadata, project files) is written through an atomic
  unique-temp-file + rename helper, with a per-target-path write lock and
  Windows retries for transient sharing errors. Crash or restart can no longer
  leave a truncated file.
- Import job progress stays `running` until die registration completes, closing
  the completed-without-dieId window.
- Specimen and wire-map imaging jobs gained a **2 GiB stacking budget** and a
  loose **imaging region bound** (16.7 MP, 8192 px per side). A type whose
  padded crop exceeds the bound is skipped and named in the job result instead
  of failing the whole job or exhausting memory.
- Limits are configurable via `CHIPTOOL_SPECIMEN_BUDGET_BYTES`,
  `CHIPTOOL_MAX_IMAGING_REGION_PIXELS` and
  `CHIPTOOL_MAX_IMAGING_REGION_DIMENSION`.

## MCP server

- Now **37 tools**: added `rnl_read`, `rnl_write` and `rnl_history` for saved
  SPICE/Spectre+RNL drawings and their version history.
- Documentation for `:3001` (dev) versus `:3101` (desktop), token auth
  (`MMOCHIP_TOKEN`) and per-die approval updated in `docs/mcp.md`.

## Documentation

- README (EN and RU): updated schematic rendering, workspace, RNL workflow,
  QOI/import notes, trace regions, resource bounds, MCP tool count, hotkeys and
  repository structure.
- Added `docs/guides/QOI.md`; updated `docs/mcp.md` and
  `tools/analog-canvas/README.md` for stock analog-canvas setup.

## Breaking changes and upgrade notes

- **Regenerated `.subckt` interfaces changed.** Flat exports now expose die pads
  as top-level formals instead of every net touched by a device; hierarchical
  children expose only their boundary and pad nets. Testbenches written against
  the old over-declared port list should be updated to the new ordered formals.
  Device node membership is unchanged.
- **Spectre exports use native syntax** (`subckt`/`ends`, `simulator lang=spectre`)
  rather than `.subckt`/`.ends`. Consumers expecting the old CDL-style Spectre
  cards need to accept the native form.
- **RNL export requires an analog-canvas checkout** for the headless MCP; run
  `npm run analog:rnl:setup` or set the discovery variables above. No
  analog-canvas code is linked into this repository.
- **QOI trades disk size for decode speed**: tiles are typically somewhat
  larger than JPEG, which is a win on local disk/loopback and worth watching on
  remote links.
- Update any existing project ZIP import that re-converts at import time:
  PNG/JPEG originals in a bundle are normalized to pyramidal TIFF; QOI
  originals are accepted and become QOI-tiled projects.

**Install:** use the release binary artifacts, or build with
`npm run desktop:build:win`. ML sidecar — run `setup_ml.bat` next to the exe.
MCP endpoint — `http://127.0.0.1:3101/mcp` in the local binary.
