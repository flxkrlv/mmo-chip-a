# mmo-chip — analog-re-wip

> **ENG** | [**RU**](README.ru.md)

**Fork of [mmo-chip](https://github.com/giulioz/mmo-chip) for analog and mixed-signal IC reverse engineering.**
Adds transistor-level extraction for **BJTs, BiCMOS, resistors, capacitors and diodes** to the original digital CMOS pipeline, with SPICE/CDL/Spectre netlist export.

## About this fork

[flxkrlv/mmo-chip-a](https://github.com/flxkrlv/mmo-chip-a) extends [mmo-chip](https://github.com/giulioz/mmo-chip) with analog and mixed-signal workflows, plus image-processing and UI improvements from [lytex](https://github.com/lytex). The original CMOS pipeline (standard cells, logic, Verilog) is unchanged.

## Schematic rendering and RNL

Analog netlists render with [NetlistDraw](https://github.com/flxkrlv/NetlistDraw) and its [`@netlistdraw/react`](https://www.npmjs.com/package/@netlistdraw/react) canvas package. The app keeps application state, netlist workflow and project integration; layout and rendering come from NetlistDraw.

- **Analog Netlist workspace:** single-pane or split Code / Schematic / Graph views, searchable device and block panel, contextual actions, two-way selection between code devices and schematic symbols, optional equivalent blocks for series/parallel R/C and compatible parallel transistors, and per-account workspace settings.
- **Semantic overlay:** outlines recognized analog structures such as current mirrors, differential pairs and active loads.
- **Show MOS bulk leads:** draws every bulk lead as a dashed route, including default-rail bodies. When off, unambiguous default-rail NMOS/PMOS uses a compact three-terminal symbol; explicit body connections stay visible.
- **Hierarchy:** floorplan blocks export as real child cells with devices, internal nets, ports and power markers; parent wires land on derived pins. Double-click or right-click a hierarchy symbol to open its schematic.
- **Layout:** non-finite ELK segments and corrupt stored positions are skipped instead of freezing the canvas; ctrl+wheel zoom, net-name tooltips and PNG/SVG export are supported.
- **Legacy static renderer:** optional netlist2svg view with Static/Interactive toggle, block diagram, pan/zoom and SVG/PNG/JSON download.

![Analog Netlist schematic](imgs/BJT_bandgap_schmatic_example.png)
*Analog Netlist workspace: Spectre netlist with equivalent blocks and a schematic for a bandgap subcircuit.*

![Charge-pump block schematic](imgs/block_chargepump_exampple.png)
*Block-level schematic with hierarchy and equivalent blocks inside a charge-pump block.*

![Hierarchical block overview](imgs/block_view_example.png)
*Hierarchical block overview of floorplan blocks.*

The **RNL** tab exports SPICE+RNL or Spectre+RNL through the external [analog-canvas](https://github.com/cascode-ai/analog-canvas) headless MCP and renders it with the MIT RNL viewer. Run `npm run analog:rnl:setup` to find or build an analog-canvas checkout; the backend checks `CHIPTOOL_ANALOG_CANVAS_HOME`, `ANALOG_CANVAS_HOME`, `_refs/analog-canvas` and `../_refs/analog-canvas`.

- RNL records are normalized on read/write: wrapped records are joined and a missing `;` is added. SPICE/Spectre statements stay byte-for-byte unchanged.
- Spectre export uses native syntax (`simulator lang=spectre`, `subckt ... ends`, `<module>.scs`); SPICE stays CDL/HSPICE.
- Every schematic export, agent write and manual save becomes a version under `rnl/history/<module>/` with author, note, line counts and diff. Restore creates a new version; **Pin snapshot** freezes regeneration; regeneration asks before overwriting agent edits.
- A circuit fingerprint marks a drawing **may be stale** when extracted connectivity changes, without flagging value or preference edits.
- MCP tools: `rnl_read`, `rnl_write` (with `note`), `rnl_history`. Details: [tools/analog-canvas/README.md](tools/analog-canvas/README.md).

The renderer packages can also be used in another project:

```sh
npm install netlistdraw @netlistdraw/react
```

## Quick Start

```sh
# Node ≥ 20
npm install
npm run dev               # backend + frontend + ML sidecar
# or individually:
npm run dev -w backend    # http://localhost:3001
npm run dev -w frontend   # http://localhost:5173

# Tests:
npm test
```

## Photo Stitch

Open a project → **Images → Workspace → Photo Stitch**. Drop up to 32 photos on the canvas or pick them from the library.

- **Find overlaps** matches photos in any order. Use overlapping tiles with the same scale and orientation. Automatic placement estimates X and Y translations.
- **By filename**: use `{r}{c}` for `11.tif`…`24.tif` (row, column), or `tile_{rr}_{cc}` for `tile_03_12.tif`. Swap the tokens for column-first names. **By list order** uses a column count. Estimate the overlap on each axis, click **Arrange in grid**, then **Refine using overlaps**.
- **Manual placement**: drag tiles, zoom into a seam with the wheel and adjust the selected tile's canvas opacity. Arrow keys move it by 1 px, Shift + arrows by 10 px. Ctrl+Z undoes placement. You can export the manual layout even when repetitive or blank areas prevent matching.

**Save session** keeps the editable layout. **Stitch to JPEG** feathers the overlaps, adds the result to the project library and offers a download. Output is limited to 32,768 px per side and 160 MP. For larger layouts choose **Fit within 4096 px**.

## Desktop app (binary build)

The Electron build bundles the backend, frontend, MCP endpoint, ngspice and vyges-lvs:

```sh
npm run desktop:build:win    # → desktop/build/dist/ (zip + win-unpacked)
npm run desktop:build:linux  # → AppImage + deb
```

### Launch modes

| Command | What it does |
|---------|--------------|
| `mmo-chip.exe` | Local (default) — private backend and window on `http://127.0.0.1:3101` |
| `mmo-chip.exe --serve` | Shared server — backend without a window; tray shows LAN URLs. Closing the window keeps it running (`MMOCHECK_ROLE=server` does the same) |
| `mmo-chip.exe --connect <host:port>` | Client — no local backend; attaches to a remote server |
| `mmo-chip.exe --local` | Forget the saved remote connection and return to local mode |
| `mmo-chip.exe --dev-vite` | Attach to a running `npm run dev` stack (Vite on `:5173`) without spawning anything |

### Shared server

1. On the host, run `mmo-chip.exe --serve` and allow TCP 3101 in the firewall if prompted.
2. On each client, open `http://<ip>:3101` in a browser, or run `mmo-chip.exe --connect <ip>:3101`. The address is remembered; `--local` switches back.
3. Data and heavy jobs (ngspice, N2N, ML) stay on the host; clients only need the browser.

Auth is optional: set `JWT_SECRET` on the server to require login. Without it, anyone on the LAN has full access. ML is optional: run `setup_ml.bat`/`setup_ml.ps1` (Linux: `setup_ml.sh`) in the app folder to install the Python sidecar as a plugin (GPU auto-detected); otherwise everything else works. The desktop window uses an in-app title bar. Details: [docs/DESKTOP_BUILD.md](docs/DESKTOP_BUILD.md).

---

## Data and Editing

Wire, bus, ruler and polygon tools support free, orthogonal, horizontal, vertical and diagonal angle modes remembered per die; hold `Shift` for free placement. Colors can be inspected or copied in the Inspector. Tooltips show shortcuts, and popovers scroll. Older `data/` projects remain supported.

Project JSON files (annotations, metadata, indexes, users, shortcuts, folder metadata and project files) are written atomically through a unique temp file and rename, with a per-path write lock and retries for transient Windows sharing errors.

---

## Supported Devices

![BJT and passive devices on a die](imgs/BJT_die_example.png)
*Extracted BJTs, resistors, diodes and capacitors annotated on the die.*

| Device | Detection | Parameters |
|--------|-----------|------------|
| **NMOS / PMOS** | Well-based via Clipper2 (diffusion split at poly gates). No markers needed | W, L, fingers, M. Bulk: contact on well → netId; absent → VDD/GND |
| **NPN** | Marker `npn_id` + collector/base/emitter | AE (base∩emitter overlap), M |
| **PNP / LPnp** | Marker `pnp_id` | AE, PE (emitter perimeter), M |
| **Diode** | Marker `diode_id` **or** NPN/PNP without collector | Area (AE from base-emitter overlap) |
| **Resistor** | Geometric: body (poly/base/emitter/hsr/film) → ME1 → contacts → PLUS/MINUS groups. No marker needed | Ω or squares × Rₛ. Body layers: poly-R, p-base, n+, HSR, thin film |
| **Capacitor** | Marker `cap_id` (overlap area) | fF = area × density (needs verification) |

---

## How to Draw Devices

All layers are drawn in **Cell RE** with the matching tool (rect/polygon/polyline).

### MOS

| Layer | Purpose |
|-------|---------|
| `nwell` / `pwell` | Well — nwell→PMOS, pwell→NMOS |
| `diffusion` | Source + drain region |
| `polysilicon` | Gate(s) crossing diffusion |

1. Draw well → diffusion inside well → polysilicon across diffusion.
2. **Bulk:** place `cont` on the well, **outside** diffusion/poly. If absent → VDD (PMOS) / GND (NMOS).
3. **Multi-finger:** Clipper2 splits diffusion between gates → N separate MOS.
4. **Metal-connected D/S:** drain/source connected by ME1 (or ME2+via) inside the cell get a shared netId.

> Detailed pipeline: [`docs/mos_detection.md`](docs/mos_detection.md)

### BJT

| Layer | Purpose |
|-------|---------|
| `npn_id` / `pnp_id` | Bounding box |
| `collector` / `base` / `emitter` | Device regions |

1. Draw bounding box → layers inside → `cont` on each layer (terminals matched automatically).
2. **Multi-emitter:** multiple emitters → summed AE, multiplier M = count.
3. **PNP/LPnp:** PE = emitter perimeter (primary parameter).

### Diode

**Recommended:** draw NPN/PNP without collector → automatic diode. Base = anode, emitter = cathode.

### Resistor

| Layer | Purpose |
|-------|---------|
| `poly` / `base` / `emitter` / `hsr` / `film` | Body (choose one) |
| `contact` | Contacts (min 2) |

1. Select a **body layer** → draw with the **polyline tool** (`L`): orthogonal snap, width in toolbar (0–200 µm).
2. Draw ME1 overlapping the body → place 2+ contacts (become PLUS/MINUS).
3. Click any segment → entire chain selected → edit width in the right panel.
4. Use the opacity slider to align width with the image.

> Sheet R₀: configurable in GUI (poly=25, hsr=1500, pb=200, npl=5, film=500 Ω/□)

### Capacitor

Draw `cap_id` (bbox) — PLUS/MINUS both on `contact`. Not tested.

---

## Metal Stack

Die viewer supports 1–6 metal layers (ME1–ME6) and matching vias (VIA12–VIA56).

**Net Settings** → **Metal layers** selects 1–6 (saved per project; default 6). Layer color pickers, wire/via chips, hotkeys, W/E/Q cycles and ProblemNavigator follow the configured stack.

Wire and via colors are set in Net Settings / Via Settings and saved per project. At zoom ≥ 8×, **VIA LABEL** shows each via type on the via with a black background and white bold text.

---

## Die Viewer Features

![Die viewer with annotations](imgs/die_viewer.png)
*Die viewer with extracted devices, nets and overlay layers.*

### Large Images and Overlays

- Import dies and overlays from pyramidal or tiled TIFF, including SubIFD/OME-TIFF and SVS. Stored levels serve zoomed-out views; high-resolution tiles decode only their region.
- **QOI tiles:** base and overlay images support `tileFormat=jpg|png|qoi`; `.qoi` originals import directly and tile routes serve `image/qoi`. QOI originals are converted once at import to a lossless tiled pyramidal TIFF for sharp-based ML/CV readers. See [`docs/QOI.md`](docs/QOI.md).
- **Faster imports:** PNG/JPEG originals are converted at import (and project ZIP import) to tiled LZW pyramidal TIFF, so tiles read stored resolution levels. TIFF originals stay byte-for-byte. CLI: `npm run import-die -w backend -- my-die.png`; demo: `npm run qoi:demo -w backend`.
- Tile generation resumes after a backend restart and skips existing tiles.
- Deleting an overlay on the server removes it for everyone using the project.
- Screenshots can be exported at very high resolution (see [Screenshot](#screenshot)).

### Wire Tool

- `W` activates the wire tool; repeat cycles metal layers. `E`/`Q` place a via up/down at the wire-end preview; toggle **Via: cursor / wire-end** for cursor mode. `O` cycles via types. `B` multi-wire supports multiple bends and aligns staggered starts.
- Different metals connect only through a matching via annotation. **AutoVia** places it when clicking an adjacent-metal vertex. Device contacts connect to ME1 only; ME2+ needs a via.
- Angle modes are remembered per die; hold `Shift` for free placement.
- Net width is stored per die. Nets can have custom colors and visibility; cell visibility toggles independently of global visibility.
- Hover a net in the Outline Tree or canvas to zoom to it; net vertex crosses are toggleable. Right-click a cell to rotate/mirror; resize handles resize same-type instances together.
- I/O points can be dragged and their labels toggled. Pads may share one pin number; copy/paste pads, and renaming a pad updates all pads for that pin.
- Double-click a net to rename/color it, a cell to change its type, or an I/O pin to rename it. Popovers are draggable and stay anchored while zooming; the selection rectangle auto-pans at the canvas edge.
- The bottom panel shows details of the object under the pointer.

### ProblemNavigator

The Die Viewer **ERC** panel checks connectivity, wiring, vias, I/O labels and analog devices. Use **ERC Settings** to configure rules per project. Details: [`docs/erc.md`](docs/erc.md).

### Cell Operations

| Action | How |
|--------|-----|
| **Copy / Paste** | `Ctrl+C` / `Ctrl+V` or right-click menu |
| **Make Unique** | `Shift+U` or right-click — detach a cell from its shared type |
| **Rotate / Flip** | Right-click a cell → Rotate 90° clockwise / Flip horizontally / Flip vertically (applies to selection) |
| **Copy I/O pads** | Select pads + `Ctrl+C`, or right-click → Copy pad; `Ctrl+V` adds pads with the same pin number and name |
| **Cell Relationship** | Toggle **CELL REL** in the right panel to highlight same-type cells and dim others |

### Device Registry

Each device gets a stable UUID from `kind + position + subType`. Renames and parameter overrides persist across re-extraction and sessions.

### Layer Reference (Cell RE)

| Layer | Group |
|-------|-------|
| `diffusion` / `polysilicon` / `nwell` / `pwell` | MOS |
| `collector` / `base` / `emitter` | BJT |
| `hsr` / `film` | Resistors |
| `npn_id` / `pnp_id` / `res_id` / `cap_id` | Markers |
| `metal1`–`metal6` | Metallization |
| `via1`–`via5` | Via layers |
| `contact` | Contacts |

### Screenshot

`Ctrl+Shift+S` (or the download button in the SubBar) exports the current view as PNG with all overlay layers and analog highlights. Right-click the button for the resolution panel: a slider from 0.5× to the die's native resolution for the current zoom (at least 4×), the output size in pixels, and a **Native** setting that follows zoom. The choice is remembered. Higher settings load finer tiles and re-render in bands streamed to PNG, up to 2 gigapixels; progress is shown and long exports can be cancelled. Overlay drawings are stretched from screen resolution.

### Search

`Ctrl+F` filters nets/cells in the Outline Tree. Enter focuses the first match on canvas; Esc closes.

### Miscellaneous

- **Net ID overlay:** human-readable net names on the die viewer (toggle in side panel); VDD/GND hidden.
- **Layout comments:** clickable annotation icons with text, author and replies (WebSocket sync).
- **Shortcuts panel:** `Ctrl+/` or the `?` button shows all shortcuts by category.
- **Perf HUD (optional):** fps, render ms and last render reason in the canvas corner (Settings → Die Viewer Settings).

---

## CV Cell Detection

Tools in the right panel's CV tab:

| Method | Status | Description |
|--------|--------|-------------|
| **Template matching** | Stable | Sobel-based matching against a reference crop; main detection method |
| **AKAZE verify** | Optional | Pairwise AKAZE keypoint check after template matching; removes low-similarity false positives |
| **Contour detection** | Experimental | Tree-based contour matching; not reliable yet |

---

## Vectorization (Trace → Nets)

The optional sidecar plugin vectorizes metal routing from the die image, driven by the **Vectorize** tab.

- **Preprocessing with preview** — the viewed region is processed on the server; sliders repaint the preview immediately.
- **Whole-die or region decode** — traces are extracted as polylines. The whole-die sweep stitches block masks into one mask and decodes in one pass, so wires are not cut at tile seams.
- **Traces become regular nets** — the metal routing uses the same model as hand-drawn wires, snapping to contacts in the traced area (one closed contour = one net). Results are editable and undoable.
- **Vector layers** — whole-die decodes stay pinned with per-layer visibility and colors.
- **Trace regions** — persisted rectangular or polygonal regions restrict vectorization to chosen areas; without regions the whole die is traced.
- **Trace blockages** — persisted `rect`/`poly` blockages exclude traces inside them, including inside a trace region (blockage wins). Both are editable, undoable and styled separately in the Trace tab.

Currently one metal level only; vias are not supported yet.

> Details: [docs/VECTOR_SKELETON.md](docs/VECTOR_SKELETON.md) · [docs/PHASE2_PLAN.md](docs/PHASE2_PLAN.md)

---

## Cells — Specimens & Wire Map (upstream)

The clean-specimen / wire-map / cross-die library tooling is ported from upstream mmo-chip and is **not used and not tested** for the analog workflow.

For analog, devices are placed from the built-in **Pcell library** in the right panel (**Inspector → Lib**) or drawn by hand in RE Cell: parametric **PMOS, NMOS, NPN, LPNP** cells with W, L, fingers, multiplier, bulk tap and base/emitter contact side, placed directly on the die at the current px/µm scale.

---

## N2N — Netlist-to-Netlist Comparison

Compare two SPICE netlists from any source (`Alt+4` on the Analog Netlist page).
Netlist A starts with the project's extracted netlist and can be replaced;
paste the other netlist into B. Classical LVS extracts a netlist from a
physical layout and checks it against a schematic. N2N compares the two
netlists supplied to it. See [comparison and compatibility notes](docs/lvs-plan.md).

| Engine | When |
|--------|------|
| **name-based** | Device names match (Q1, M2, R5…) |
| **vyges-lvs** | Name-independent topology comparison (netgen-like) |

---

## Floorplan Regions

Rectangular or polygonal regions mark analog blocks. They support color, name, port aliases, reservation, global net rename, boundary port dots, editable geometry, copy/paste, multiline names and per-region visibility, with undo/redo and selection in the Inspector. `Esc` exits the tool; `Enter` or double-click finishes a polygon; `Space+H` toggles floorplan visibility. Right-click a cell or selection → **Make floorplan around cell/selection** creates an orientation-aware rectangular region around the footprint and opens its naming popover.

| Key | Action |
|-----|--------|
| `H` | Activate tool |
| `Ctrl+Shift+H` | Toggle overlay |

---

## Project Export / Import

```http
POST /api/dies/:dieId/export-project    # JSON: light (annotations) / full (+ images)
POST /api/dies/import-project           # Conflict handling (overwrite/skip)
POST /api/dies/:dieId/rename            # Rename die
```

Full export preserves original and overlay images; preferences export from localStorage.

---

## Layout Comments

Comments and replies sync over WebSocket. Drag a marker to move it; authors can edit or delete their comments and replies, with undo. The close button only hides a comment; use delete to remove it. `Space+M` toggles comment visibility.

### Presence and Remote Cursors

The top bar shows a compact presence strip (colored dot + username) of collaborators currently connected. Ephemeral remote cursors appear in the Die Viewer in project/image coordinates, follow zoom/pan, and expire after ~5 s or on leave/disconnect. They are throttled to 40 ms and can be switched off in Die Viewer Settings → Remote cursors. Cursors are never persisted and never touch annotations, `rev`, undo or the project.

There is no conflict resolution (no locking, OT or CRDT): concurrent edits to the same document remain last-write-wins.

---

## Merge Cells

Compare and align instances of the same cell type. Multi overlay shows all instances; rotated instances are cropped from their real die footprint and shown upright in the type's frame. Drag and auto alignment use this frame, and merging keeps the cell-box center. Stretch lines (`S`) align non-uniform geometry piece by piece in overlay, difference and candidate views; edits are undoable. Thumbnails reuse die viewer tiles.

---

## Code Editing

Generated netlists on the Code and Analog Netlist pages can be edited directly and re-parsed into the schematic. Popovers scroll; UI tooltips show shortcuts.

---

## Folder Projects

Projects can live in independent folders instead of the managed data directory.

- **Open folder** — reopen an existing folder project from the Library
- **Create in folder** — create a project in an empty directory
- Import images or project ZIPs into a selected folder
- Relocate a folder project after moving or renaming its folder
- Removing a folder project from the Library does not delete its folder

---

## SPICE Simulation

Run extracted analog netlists with ngspice in the app.

- WASM or server-side ngspice; run the full netlist or a selected subcircuit.
- **One model per device type:** NMOS/PMOS Level 1, EKV or BSIM4; NPN/PNP Gummel–Poon or Ebers–Moll; junction, zener or Schottky diode. A choice applies only to its type; user cards override the library, and each `.MODEL` appears once.
- **Hand-editable simulation netlist:** ngspice runs exactly what is shown.
- **Testbench view:** the DUT is drawn as a block with its pins and attached sources/loads. A flat DUT (AI finding or hand-written fragment) is wrapped into a `.subckt` with inferred pins; an uninstantiated subcircuit gets an instance back.
- **Ask agent** collapsible panel with a trace of each run (netlist, measurements, warnings).
- `.op` runs show `.measure` values and the operating point as tables instead of an empty chart. `.param`/`.step` show progress.
- Waveform, schematic and netlist views; interactive waveform inspection and white-background PNG export.
- Testbench directives start empty because sources and analysis depend on the selected DUT. Ask the agent to write the testbench, or type it.

Extracted netlists use Spectre-like syntax and pass through `shared/spiceNetlist` first: parenthesized node lists become positional, arithmetic values (`16.8*250`) become numbers, `r=1.9*Rp` becomes `{1.9*Rp}`, missing model cards get generic defaults, and a title comment is added so SPICE does not treat `.model` as the title. A netlist without an analysis directive gets `.op`, so ngspice returns circuit results instead of built-in constants. The assistant SPICE tool also adds a missing supply, renames ground to node 0, instantiates a missing subcircuit, removes duplicate model device lines and returns `.measure` values; failures report the ngspice error.

`testdata/analog/lm2937_bandgap.cir` is a ready bandgap testbench (`ngspice -b lm2937_bandgap.cir` → `v(ref) ≈ 0.91 V` with generic models).

| Key | Action |
|-----|--------|
| `Ctrl+Enter` | Run simulation |
| `Ctrl+,` | Open simulation settings |

---

## IC Package / Pin Planner

Map die I/O pins to package pins using a footprint from `@tscircuit/footprinter`. This is an alignment and bond-mapping tool, not a full package or mechanical land-pattern editor.

- Select a supported package footprint with numbered pins.
- Name package pins on the canvas.
- Rotate and mirror the die relative to the package frame.
- Create multiple bond wires between package pins and die I/O pads.
- Configure bond wire width (default 30 µm).
- Apply names from named package connections back to die I/O pins.
- Export the alignment view as PNG and the pin table as CSV.

| Key | Action |
|-----|--------|
| `S` | Pan / zoom |
| `T` | Name a package pin |
| `W` | Create a bond wire |

---

## LLM-Assisted Analysis

An optional read-only assistant generates ranked hypothesis cards from the extracted netlist (confidence, evidence, affected devices, suggested checks) with per-card discussion chats. Cards can show hypotheses on the die and open them in Net Graph; reference netlist comparison, vision and ngspice checks remain available in chat. The current in-app flow is limited; analysis is moving to the MCP server.

---

## MCP Server

The backend serves a [Model Context Protocol](https://modelcontextprotocol.io) endpoint at **`POST /mcp`** (Streamable HTTP, JSON responses).

- **Clients:** Claude Code, Claude Desktop (`.mcpb` via `npm run mcpb`), opencode or any Streamable HTTP client. The endpoint is shown in the die viewer's **MCP** tab (`http://127.0.0.1:3101/mcp` in the local desktop binary; `:3001` in dev).
- **37 tools** in three groups: *Read* — die info, annotations (paged + bbox filter), images/crops, annotated renders, region summaries, wire search, SPICE/comparison configs; *Markup* — comments/replies, floorplan regions, rulers, wires/vias with ownership rules, cells/I-O pads (full-edit gate), batch annotation editing; *Analysis* — netlist export (CDL/Spectre/HSPICE), RNL read/write/history (`rnl_read`, `rnl_write`, `rnl_history`), ngspice runs with publish-to-UI, rigid block simulation (`.SUBCKT` with inferred ports), N2N (`run_lvs`), project ZIP export, ML/cell-detection jobs.
- **Per-die approval:** the first call on an unapproved die waits up to 50 s for accept/deny in the GUI; the decision persists per die.
- **Write gates:** `off / create / edit / full` plus a separate wires toggle. MCP writes have their own undo stack. Auth follows `JWT_SECRET` when set.

> Full tool reference: [docs/mcp.md](docs/mcp.md)

---

## Hotkeys

| Key | Action |
|-----|--------|
| `S` | Select |
| `W` | Wire tool (repeat → cycle metal layer) |
| `E` | Via up (wire-end preview, switches to next metal) |
| `Q` | Via down (wire-end preview, switches to previous metal) |
| `B` | Multi-wire / Bus |
| `O` | Via tool (repeat → cycle via type) |
| `K` | Ruler / measurement: draw multiple rulers |
| `Shift+K` | Delete all rulers |
| `Delete` | Delete selected ruler(s) |
| Right-click ruler | `Delete ruler` or `Set scale from ruler`; double-click also sets scale |
| `R` | Add Cell |
| `P` | I/O Point |
| `F` | Fit to Screen / Pan |
| `H` | Floorplan tool |
| `+` / `=` | Zoom in |
| `-` | Zoom out |
| `1` … `6` | Select metal ME1 … ME6 |
| `Alt+1` … `Alt+5` | Select via VIA12 … VIA56 |
| `Shift+1` … `Shift+5` | Navigate tabs: Die / Merge / RE Cell / Code / Analog Netlist |
| `Ctrl+Z` / `⌘Z` | Undo |
| `Ctrl+Shift+Z` / `⌘⇧Z` | Redo |
| `Ctrl+C` / `⌘C` | Copy selected cells / I/O pads / wires |
| `Ctrl+V` / `⌘V` | Paste |
| `Shift+U` | Make Unique (cell) |
| `Ctrl+Shift+S` | Screenshot (PNG; right-click for resolution) |
| `Ctrl+F` | Search nets / cells |
| `Ctrl+/` | Shortcuts panel |
| Space (hold) | Temporary pan |

### Ruler tool

Press `K` and drag across the die. Measurements are orthogonal by default. Create multiple rulers; `S` selects one, `Shift+click` selects several, and clicking empty canvas clears the selection. `Delete` removes selected rulers; `Shift+K` removes all.

Set scale with double-click or right-click → **Set scale from ruler**. Lengths display in µm, or nm below 1 µm. Below 20% zoom, inactive rulers are hidden while the current preview and selected ruler stay visible.

### Cell RE

| Key | Tool |
|-----|------|
| `R` | Rect |
| `P` | Polygon |
| `O` | Point / via |
| `L` | Polyline (resistor) |

### Overlay Images

| Key | Action |
|-----|--------|
| `Space+B` | Toggle base image |
| `Space+C` | Toggle cell visibility |
| `Space+N` | Toggle net visibility |
| `Space+H` | Toggle floorplan visibility |
| `Space+M` | Toggle comment visibility |
| `]` / `[` | Next / previous overlay layer only |
| `Space+1..8` | Show only overlay layer N; repeat to hide |

Overlay layer settings (visibility, opacity, offset) are saved per die in localStorage. **Upload to Server** saves images to the die folder for automatic reload.

### Analog Netlist

| Key | Action |
|-----|--------|
| `G` | Toggle Code / Graph |
| `H` | Hierarchical on/off |
| `R` | Resistor format (Ω / sq·Rs) |
| `M` | Device matching on/off |
| `Alt+1..5` | Code / Graph / Schematic / N2N / RNL |

### Merge Cells

| Key | Action |
|-----|--------|
| `Alt+1`…`6` | Overlay / Side-by-side / Diff / Specimen / Candidate / Multi overlay |
| `←` / `→` | Previous / next candidate |
| `F` / `G` / `H` | Flip horizontally / Flip vertically / Rotate 90° (as shown) |
| `J` | Auto-align from ML vias |
| `S` | Stretch lines on/off |
| `Y` | Accept & merge |

---

## What's Not Done Yet

- **DMOS, Schottky diode, VPNP, JFET** — no detection or markers.
- **Polyline post-edit** — only redraw from scratch.
- **Hierarchical netlist / floorplan** — the viewer supports it; alias collisions and rename speed need real-world validation.
- **Vectorize tuning** — whole-die decoding of dense layouts can over-bridge nets; per-process threshold tuning and confirm-by-one navigation are still ahead.

---

## Status

**Alpha / WIP.** Frontend: 547 unit tests (vitest) green. Backend: `node --test` suites cover extraction, import, ML and MCP (some Windows filesystem tests can flake while a dev stack holds temp files). No e2e tests; the full vectorize flow is not yet tested in packaged builds.

---

## Repository Structure

```
frontend/   Vite + React + TypeScript — die viewer, cell RE, analog netlist
backend/    Node + TypeScript API — import, tiling, JSON persistence, WebSocket, MCP
shared/     shared TypeScript types and QOI codec
ml/         optional Python U-Net sidecar (traces/vias)
desktop/    Electron launcher (local/--serve/--connect), staging manifest
docs/       feature notes: analog-devices, mos_detection, netlist_warnings,
            erc, lvs-plan, mcp, DESKTOP_BUILD,
            VECTOR_SKELETON, PHASE2_PLAN, QOI, RELEASE_v2.0
```

Key extraction files: `dieWideAnalog.ts`, `simpleAnalog.ts`, `spice.ts` (`frontend/src/`).
