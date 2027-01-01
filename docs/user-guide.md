# MMO-CHIP-A User Guide

**English** · [Русский](user-guide.ru.md) · [README](../README.md)

This guide collects the day-to-day instructions: Die Viewer tools and hotkeys, drawing devices in RE Cell, Merge Cells, floorplan regions, comments and cursors, folder projects, the Image Workspace (Photo Stitch and Align), netlist export and simulation, MCP, and diagnostics. Interface labels are given as they appear in the English UI; the Russian UI uses localized equivalents.

## Contents

- [Tabs and navigation](#tabs-and-navigation)
- [Die Viewer tools and hotkeys](#die-viewer-tools-and-hotkeys)
- [Wire tool, vias and metal stack](#wire-tool-vias-and-metal-stack)
- [Ruler tool](#ruler-tool)
- [Overlay images and layer visibility](#overlay-images-and-layer-visibility)
- [Cell operations and device registry](#cell-operations-and-device-registry)
- [Screenshots](#screenshots)
- [Drawing devices in RE Cell](#drawing-devices-in-re-cell)
- [Merge Cells](#merge-cells)
- [Floorplan regions](#floorplan-regions)
- [Comments, presence and remote cursors](#comments-presence-and-remote-cursors)
- [Folder projects and project export/import](#folder-projects-and-project-exportimport)
- [Photo Stitch and Align](#photo-stitch-and-align)
- [Netlist export, schematic and hierarchy](#netlist-export-schematic-and-hierarchy)
- [N2N — netlist-to-netlist comparison](#n2n--netlist-to-netlist-comparison)
- [SPICE simulation](#spice-simulation)
- [IC Package / Pin Planner](#ic-package--pin-planner)
- [CV cell detection and vectorization](#cv-cell-detection-and-vectorization)
- [Pcell library and upstream tools](#pcell-library-and-upstream-tools)
- [MCP server](#mcp-server)
- [Assistant and external providers](#assistant-and-external-providers)
- [Diagnostics and common issues](#diagnostics-and-common-issues)

## Tabs and navigation

| Key | Tab |
| --- | --- |
| `Shift+1` | Die viewer |
| `Shift+2` | Merge cells |
| `Shift+3` | RE cell |
| `Shift+4` | Code |
| `Shift+5` | Netlist (Analog) |
| `Shift+6` | Images |
| `Shift+7` | Workspace |

`Ctrl+/` opens the **Keyboard Shortcuts** panel in the Die Viewer, Merge Cells and other pages. `Ctrl+Z` / `Ctrl+Shift+Z` undo and redo (the Image Workspace also accepts `Ctrl+Y` for redo). `Ctrl+,` opens project settings.

### Working with digital and analog cells on one DIE

1. Align the images to the same DIE. Measure a known distance on any aligned image to set the common scale. Check another known feature after switching layers.
2. Double-click an instance to open **RE Cell**. Draw device geometry and local interconnects there. A type with a single instance is valid. Before changing a shared type, check which instances should inherit the edit. Use **Show Die Surroundings** for context.
3. In **Die Viewer**, use the same wire and via tools for digital and analog connections. For example, trace the inverter output Y to the NMOS gate contact on a net named SIG.
4. Check both endpoints. Inspect Y in the digital result and the gate connection in the analog result. The two extraction pipelines produce separate results. A shared wire does not generate a unified mixed-signal netlist.

A digital extractor may also recognize transistors in an analog cell. Review digital warnings in the context of the cell’s purpose. A warning about digital logic alone does not establish an analog wiring error. Check the terminal connections independently.

For a complex poly resistor, inspect the detected geometry and both contacts. A poly interconnect between two contacts may also be reported as a resistor. Review such candidates before using the analog netlist.

See [architecture and compatibility](architecture/ARCHITECTURE_PRINCIPLES.md).

## Die Viewer tools and hotkeys

| Key | Action |
| --- | --- |
| `S` | Select |
| `W` | Wire tool; repeat to cycle the active metal layer |
| `B` | Multi-wire / bus with multiple bends |
| `O` | Via tool; repeat to cycle the via type |
| `K` | Ruler / measurement |
| `Shift+K` | Delete all rulers |
| `Delete` | Delete selected ruler(s) or selection |
| `R` | Add cell |
| `P` | I/O point |
| `H` | Floorplan tool |
| `C` | Comment |
| `F` | Fit to screen |
| `+` / `=` / `-` | Zoom in / zoom out |
| `Space` (hold) | Temporary pan |
| `E` / `Q` | Place a via up / down at the wire-end preview |
| `1` … `N` | Select metal layer; the stack supports up to six metals, so with the default six layers the keys are `1`–`6` |
| `Alt+1` … `Alt+N` | Select via type (`Alt+1`–`Alt+5` for `VIA12`–`VIA56`) |
| `Ctrl+C` / `Ctrl+V` | Copy / paste selection |
| `Shift+U` | Make unique (detach a cell from its shared type) |
| `Ctrl+F` | Search nets and cells in the outline tree |
| `Ctrl+Shift+S` | Screenshot (PNG) |
| `Ctrl+/` | Keyboard shortcuts |
| `I` | Analog Pcell library (Lib tab of the right panel) |
| `Double-click cell` | Open the cell in RE Cell |
| `Ctrl+Double-click cell` | Change the cell type |
| `Right-click cell` | Context menu (Change cell type, Make Unique, rotate / flip, Make floorplan) |
| Hold left button on net | Select and fit the whole net (about 500 ms) |
| `Esc` | Cancel the active tool or editor, return to Select |

Angle modes (free, orthogonal, horizontal, vertical, diagonal) are remembered per die; hold `Shift` for free placement. Hover a net in the outline tree or on the canvas to zoom to it. Hold the left mouse button on a net for about 500 ms to select and fit the whole net. Double-click a cell to open it in RE Cell; `Ctrl`+double-click a cell (or right-click → **Change cell type**) opens the cell-type picker. Double-click a net to rename or recolor it. Right-click a cell to rotate or mirror it. Resize handles resize same-type instances together. I/O points can be dragged, their labels toggled, and a pad rename updates every pad with that pin number. The bottom panel shows details of the object under the pointer. Popovers are draggable and stay anchored while zooming.

Project JSON files (annotations, metadata, indexes, users, shortcuts, folder metadata and project files) are written atomically through a unique temporary file and rename, with a per-path write lock and retries for transient Windows sharing errors.

## Wire tool, vias and metal stack

- `W` activates the wire tool; pressing it again cycles the metal layer. `E` and `Q` insert a via up or down at the wire-end preview. `O` cycles the via type.
- Different metal layers connect only through a matching via annotation. **AutoVia** places a via when you click an adjacent-metal vertex.
- Device contacts connect to `metal1` only; connections to `metal2` and above need a via.
- Net width is stored per die. Nets can have custom colors and visibility; cell visibility toggles independently of global visibility.
- Double-click a placed via to open its color window. `Ctrl`+double-click a via starts a wire from it.
- **Net Settings → Metal layers** selects 1–6 metal layers per project (default 6). Layer colors, wire and via chips, hotkeys, the `W`/`E`/`Q` cycle and the ERC navigator follow the configured stack.
- Wire and via colors are set in the net and via settings and saved per project. At zoom ≥ 8×, **VIA LABEL** (Settings → Editor → Via labels) draws each via type on the via with a black background and white bold text.

## Ruler tool

Press `K` and drag across the die. Measurements are orthogonal by default. You can create multiple rulers; `S` selects one, `Shift`+click selects several, and clicking empty canvas clears the selection. `Delete` removes selected rulers; `Shift+K` removes all.

Set the scale with a double-click on the ruler or right-click → **Set scale from ruler**. The measure tool's double-click prompts for a known length in µm. Lengths display in µm, or nm below 1 µm. Below 20% zoom, inactive rulers are hidden while the preview and the selected ruler stay visible.

## Overlay images and layer visibility

| Key | Action |
| --- | --- |
| `Space+B` | Toggle the base image |
| `Space+C` | Toggle cell visibility |
| `Space+N` | Toggle net visibility |
| `Space+H` | Toggle floorplan visibility |
| `Space+M` | Toggle comment visibility |
| `]` / `[` | Next / previous overlay layer only |
| `Space+1` … `Space+8` | Show only overlay layer 1–8; repeat to hide it |

Overlay layer settings (visibility, opacity, offset) are saved per die in local storage. **Upload to Server** saves images to the die folder for automatic reload. Deleting an overlay on the server removes it for everyone using the project.

Large images: pyramidal and tiled TIFF, including SubIFD/OME-TIFF and SVS, serve zoomed-out views from stored levels and decode only the needed region at high resolution. PNG and JPEG originals are converted at import (and on project ZIP import) to tiled LZW pyramidal TIFF; TIFF originals stay byte-for-byte. QOI originals import directly (`tileFormat=jpg|png|qoi`); QOI originals are converted once at import to a lossless tiled pyramidal TIFF. `npm run import-die -w backend -- my-die.png` imports from the command line; `npm run qoi:demo -w backend` runs the QOI demo. Tile generation resumes after a backend restart and skips existing tiles. See [QOI](guides/QOI.md).

## Cell operations and device registry

| Action | How |
| --- | --- |
| Copy / paste | `Ctrl+C` / `Ctrl+V` or the right-click menu |
| Make unique | `Shift+U` or right-click; detaches a cell from its shared type |
| Rotate / flip | Right-click a cell → rotate 90° clockwise / flip horizontally / flip vertically (applies to the selection) |
| Copy I/O pads | Select pads with `Ctrl+C`, or right-click → copy pad; `Ctrl+V` adds pads with the same pin number and name |
| Cell relations | Toggle **CELL REL** in the right panel to highlight same-type cells and dim the others |
| Delete | `Delete` removes the selection |

Each device gets a stable UUID derived from `kind + position + subType`. Renames and parameter overrides persist across re-extraction and sessions.

The **Net ID overlay**, **Analog devices overlay**, **Floorplan overlay** and **Cell relations overlay** toggles are in Settings → Editor. The Perf HUD (fps, render ms, last render reason) is optional (Settings → General).

## Screenshots

`Ctrl+Shift+S`, or the download button in the SubBar, exports the current view as PNG with all overlay layers and analog highlights. Right-click the button for the resolution panel: a slider from 0.5× up to the die's native resolution for the current zoom (at least 4×), the output size in pixels, and a **Native** setting that follows zoom. The choice is remembered. Higher settings load finer tiles and re-render in bands streamed to PNG, up to 2 gigapixels; progress is shown and long exports can be cancelled. Overlay drawings are stretched from screen resolution.

## Drawing devices in RE Cell

All layers are drawn in RE Cell with the matching tool:

| Key | Tool |
| --- | --- |
| `R` | Rect |
| `P` | Polygon |
| `C` | Circle |
| `O` | Point / via / contact |
| `L` | Polyline |
| `T` | Text |
| `F` | Fit selected cell |
| `Ctrl+C` / `Ctrl+V` | Copy / paste shapes |
| `Esc` | Cancel the active tool |

Double-click a cell in the Die Viewer to open it in RE Cell on the `RE Cell` tab (`Shift+3`). To change a cell's type, `Ctrl`+double-click it or right-click it and choose **Change cell type**. Sheet resistance and specific capacitance are edited in Settings → Editor: **Sheet Resistance** (Ω/□ per resistor body type) and **Specific Capacitance** (fF/µm²). Both are global model preferences used when the netlist is written; extracted geometry keeps raw squares and raw area.

### MOS (NMOS / PMOS)

| Layer | Purpose |
| --- | --- |
| `nwell` / `pwell` | Well: `nwell` → PMOS, `pwell` → NMOS |
| `diffusion` | Source and drain region inside the well |
| `polysilicon` | Gate stripes crossing the diffusion |
| `contact` | Source/drain contacts on diffusion; well tap contacts on the well |

1. Draw the well, then `diffusion` inside it, then `polysilicon` across the diffusion.
2. Put a `contact` on the well, outside diffusion and polysilicon, to give the bulk a real net. Without one, the bulk falls back to VDD (PMOS) or GND (NMOS).
3. Clipper2 splits the diffusion at every gate crossing. Each gate crossing produces a separate MOS device with `fingers = 1` and `multiplier = 1`; multiple gates are not aggregated into one multi-finger device.
4. Drain and source segments cut from the same diffusion are kept separate, so they do not get shorted together. Contacts on the two sides of a gate connect to the corresponding source/drain segment; drain/source regions wired together by `metal1` (or `metal2` with a via) get the same net ID.

Details: [MOS detection](guides/mos_detection.md).

### BJT (NPN / PNP / lateral PNP)

| Layer | Purpose |
| --- | --- |
| `npn_id` / `pnp_id` / `lpnp_id` | Bounding box marker of the device |
| `collector` / `base` / `emitter` | Device regions |
| `contact` | Contacts giving each terminal its net |

1. Draw the marker box, then the device regions inside it, then a contact on each region. Terminals are matched to contacts by layer: emitter `E`, collector `C`, base `B` (base falls back to `bulk` when no base region exists).
2. Emitter area `AE` is the base ∩ emitter overlap measured on the emitter. `PE` (emitter perimeter) is written when base and emitter are present and for lateral PNP devices.
3. Multiple emitters are summed and divided by the emitter count; `multiplier` is the number of emitters. A lateral PNP without a base region uses the emitter bounding box.
4. The `vpnp` layer is not extracted.

### Diode

**Recommended:** draw an NPN/PNP structure without a collector; the extractor turns it into a diode with base as PLUS and emitter as MINUS, junction area from the base ∩ emitter overlap.

Alternatively draw a `diode_id` marker box and contacts inside it. The marker diode uses the bounding-box area, perimeter `sqrt(area) * 4`, and puts PLUS/MINUS on the contacts inside the box.

### Resistor

| Layer | Purpose |
| --- | --- |
| `poly` / `polysilicon` / `base` / `emitter` / `hsr` / `film` | Resistive body; choose one per resistor |
| `metal1` | Interconnect overlapping the body |
| `contact` | Contacts, at least two groups |

1. Select a body layer and draw the resistor. The polyline tool (`L`) has an orthogonal snap and a width in the toolbar (0–200 µm); rectangles work too.
2. Draw `metal1` overlapping the body and place at least two contact groups on it. Contacts on `metal1` are grouped into PLUS and MINUS, and a body with fewer than two contact groups falls back to attaching available contacts.
3. No marker layer is needed. The body layer type chooses the sheet resistance: `poly`/`polysilicon` → poly, `base` → pb, `emitter` → npl, `hsr` → hsr, `film` → film. Defaults: poly 25, hsr 1500, pb 200, npl 5, film 500 Ω/□. Edit them in Settings → Editor → Sheet Resistance.
4. Squares come from the drawn geometry: for a polyline `(total_length − corners × width) / width + 0.55 × corners`; for a box the usual `length / width` from the bounding box. Resistance = squares × effective sheet resistance. The Analog Netlist format toggle (`R`) switches between Ω (`ohms`) and `sqRs` output.

### Capacitor

Draw a `cap_id` marker box and contacts inside it (PLUS and MINUS both use contacts inside the box). Capacitance = box area in µm² × specific capacitance density. The default density is 1 fF/µm²; edit it in Settings → Editor → Specific Capacitance. Capacitor extraction is experimental and has not been verified against known devices.

### Pcell library

The right panel's **Lib** tab (`I`) offers built-in parametric cells — **PMOS, NMOS, NPN, LPNP** — with W, L, fingers, multiplier, bulk tap and base/emitter contact side. They are placed on the die at the current px/µm scale. The clean-specimen, wire-map and cross-die library tooling ported from upstream `mmo-chip` is present in the tree but is not used or tested for the analog workflow.

## Merge Cells

Compare and align instances of the same cell type. The multi overlay mode shows all instances; rotated instances are cropped from their real die footprint and shown upright in the type's frame. Drag and auto alignment use this frame, and merging keeps the cell-box center. Stretch lines (`S`) align non-uniform geometry piece by piece in overlay, difference and candidate views; edits are undoable. Thumbnails reuse die viewer tiles.

| Key | Action |
| --- | --- |
| `Alt+1` | Overlay |
| `Alt+2` | Side-by-side |
| `Alt+3` | Difference (pixel difference) |
| `Alt+4` | Specimen only |
| `Alt+5` | Candidate only |
| `Alt+6` | Multiple overlay (every instance of the type) |
| `←` / `→` (also `↑` / `↓`) | Previous / next candidate |
| `F` / `G` / `H` | Flip horizontally / flip vertically / rotate 90° clockwise |
| `J` | Auto-align from ML vias |
| `S` | Stretch lines on/off; drag to draw, drag a line/edge to stretch, double-click to remove |
| `Y` | Accept & merge |
| `N` | Dismiss the candidate proposal |
| `[` / `]` | Scale the other die against the filter (Shift: coarser step) |

## Floorplan regions

Rectangular or polygonal regions mark analog blocks. They support color, name, port aliases, reservation, global net rename, boundary port dots, editable geometry, copy/paste, multiline names and per-region visibility, with undo/redo and selection in the Inspector.

- `H` activates the floorplan tool. `Esc` exits the tool; `Enter` or double-click finishes a polygon.
- Right-click a cell or selection → **Make floorplan around cell/selection** creates an orientation-aware rectangular region around the footprint and opens its naming popover.
- `Space+H` toggles floorplan visibility. Settings → Editor → Floorplan overlay toggles the overlay itself.
- Regions and their aliases become child subcircuits in the exported hierarchy. See [Netlist export, schematic and hierarchy](#netlist-export-schematic-and-hierarchy).

## Comments, presence and remote cursors

Comments and replies sync over WebSocket. Drag a marker to move it; authors can edit or delete their comments and replies, with undo. The close button only hides a comment; use delete to remove it. `Space+M` toggles comment visibility, and the `C` tool places a new comment.

The top bar shows a compact presence strip (colored dot + username) of collaborators currently connected. Ephemeral remote cursors appear in the Die Viewer in project/image coordinates, follow zoom and pan, and expire after about 5 seconds or on leave/disconnect. Cursor updates are throttled to 40 ms and can be switched off in Settings → General → **Remote cursors**. Cursors are never persisted and never touch annotations, project revisions, undo or the project.

There is no conflict resolution (no locking, OT or CRDT): concurrent edits to the same document remain last-write-wins. Agree on who edits each region.

## Folder projects and project export/import

Projects can live in independent folders instead of the managed data directory.

- **Open folder** — reopen an existing folder project from the Library. A folder project gets a `folder-*` identifier and keeps its project data inside the folder.
- **Relocate…** — point a moved or renamed folder project at its new location.
- **Import image → folder** — create a project in a folder you choose by importing an image.
- **Import Project → folder** — import a project ZIP into a folder you choose.
- Removing a folder project from the Library only unregisters it; the folder stays on disk.

Project export and import are also available over HTTP:

```http
POST /api/dies/:dieId/export-project        # JSON body: mode "light" or "full"
PUT  /api/dies/:dieId/rename                 # JSON body: { "name": "new name" }
POST /api/dies/import-project                # multipart field "file"; optional query ?name=, optional folder target
POST /api/dies/open-folder                   # JSON body: { "path": "C:\\path\\to\\folder" }
POST /api/dies/:dieId/relocate               # move a folder project registration to a new path
```

- **Export `light`** includes annotations, metadata, SPICE configuration and netlists. **Export `full`** adds original die images and overlay images. Preferences are exported with the project.
- **Import** takes the ZIP in the multipart field `file`. Use `?name=...` to import under a new name and ID, and pass `folder`/`targetFolder` to import into a chosen folder. If the `dieId` already exists, the server returns `409` with the existing die info; there is no overwrite or skip parameter — delete the existing die first or import under a new name.
- The import response carries `{ ok, dieId, preferences, deviceRegistry, analogNames }`.

In the UI, use **Export project** / **Import project** in the Library. A duplicate die prompts for a new name; pass a new name to import as a copy.

## Photo Stitch and Align

Open the **Workspace** tab (`Shift+7`), choose a project, and pick **Фотосшивка / Photo Stitch** or **Совмещение / Align** in the toolbar. Saved sessions, render and stitch outputs, and project library sources live inside the project folder and travel with its ZIP. The left panel lists project and global library sources; the first added source becomes the reference, the second moving (Align) or the first two tiles (Photo Stitch).

### Photo Stitch

1. **Add photos.** Drop up to 32 images on the canvas or pick them from the library. Copies are saved in the project library.
2. **Arrange photos.** Either
   - **Find overlaps** — matches details automatically. Photos need overlap, a common scale and orientation; placement estimates X/Y translations.
   - **By filename** — set a filename pattern. `{r}{c}` maps `12.tif` to row 1, column 2; `tile_{rr}_{cc}` maps `tile_03_12.tif`. Swap the tokens for column-first names. Set X and Y overlap percentages and click **Arrange in grid**.
   - **By list order** — set the number of grid columns; order goes left to right, then down. Reorder sources with the ↑ / ↓ buttons.
   Then click **Refine using overlaps** to improve positions around the current layout. Refine is translation-only: reset rotation to 0° and scale to 1, or it refuses.
3. **Check seams.** Drag photos on the canvas; arrow keys move the selected photo by 1 px, `Shift`+arrows by 10 px. `Ctrl+Z` undoes placement. The selected frame has a canvas-opacity slider; **Rotation, scale and pivot** exposes numeric rotation, scale and pivot fields. **Fit view** (double-click the canvas) frames the layout. Manual placement works even when repetitive or blank areas prevent matching; check the seams before stitching.
4. **Save mosaic.** **Save session** keeps the editable layout (sessions can be reloaded, renamed or deleted). **Stitch to JPEG** feathers the overlaps, adds the result to the project library and offers a download. Output is limited to 32,768 px per side and 160 MP; for larger layouts choose **Fit within 4096 px**. The preview shows the output size; feather, background and the file name are editable. Overlap feather defaults to 32 px.

The stitch job runs server-side; progress and errors appear in the stitch panel, and a cancelled job leaves no output.

### Align

Align registers a moving microscope image to a reference image using native landmark coordinates, fitted registration models and an exact server-side export. All landmarks are stored in native source-image pixels (`(i + 0.5, j + 0.5)` pixel centres); zooming and panning never change stored coordinates.

The Align toolbar has a **Manual / Auto** mode switch. **Auto** is the advanced split/compare workbench described below and is the default for new sessions. **Manual** restores the classic single-canvas registration UI; older schema v1 sessions open in Manual. Switching modes keeps control points, display/export settings and the selected model, and work in either mode can be saved in the same session.

1. **Add a reference and a moving image.** In Auto mode the centre opens in **Split** view with **Reference** on the left and **Moving** on the right. Each pane has its own fit, `1:1`, wheel zoom at the cursor and pan (drag or `Space`+drag). The **Split navigation** selector offers **Linked (full sync)** (scale and X/Y offsets are synchronized; pan, wheel, fit and 1:1 copy the active pane to the other pane), **Independent** (each pane navigates on its own) and **Overlay check** (switches to **Compare** with the **Overlay** comparison mode active so you can use the blend slider as a transparent overlay check). The cursor chip shows native coordinates. Enable **Loupe magnifier** to inspect pixels under the cursor.
2. **Place matched landmark pairs.** Click **Add pair**, click the feature on either image, then click the same feature on the other image. Placement stays active for continuous pairs from either side; completing a pair fits the panes to the images, while the first (pending) half keeps your current pan/zoom. `Esc` cancels a pending half, then stops placing, then clears the selection. In the **Control points** table you can edit reference/moving X/Y, assign **Fit**, **Check** or **Disabled** roles, search, filter, sort, hide/show markers, nudge the selected point (`Ref` or `Move` side; arrow keys 1 px, `Shift` 10 px) and delete it. Markers can also be selected and dragged directly. **Undo/Redo** (`Ctrl+Z` / `Ctrl+Shift+Z`, `Ctrl+Y` redo) covers point edits, fit application, reset and revert; shortcuts are ignored while typing in fields or dialogs. **Import** and **Export** support CSV and JSON (`mmo-chip-control-points`); the limit is 512 pairs.
3. **Fit and apply a model.** In **Model & Fit** choose Translation, Similarity, Affine, Homography, Polynomial 2, Polynomial 3, Thin-plate spline (TPS) or Piecewise affine (Delaunay). Optional controls: **Allow reflection** for similarity, **TPS smoothing** and **Clamp outside control hull** for piecewise affine. Only **Fit**-role points solve the model; **Check** points are held out for validation and **Disabled** points are ignored. **Fit / Calculate** creates a **Draft (not applied)** showing fit/check RMS; **Apply** commits it as the **Applied model**, **Discard** drops a draft, **Reset correction** removes the applied model and **Revert to base** clears it while returning the selector to similarity. If fit-role points change after fitting or applying, a stale warning appears: a stale draft is never previewed, and a stale applied model is still previewed/exported with a warning until you refit or reset. Preview and diagnostics use a non-stale draft, else the applied model, else the legacy base similarity. Export uses only the applied model, else the legacy base similarity.
4. **Read diagnostics honestly.** Diagnostics report residual RMSE, mean, median, max and P95 in reference pixels, with separate **Fit RMS** and **Check RMS** plus counts. Without pixel calibration distances stay in reference pixels (µm appears only when calibrated). Enable **Leave-one-out cross-validation** for LOO RMS. The panel also shows local-scale range, extrapolated/foldover sample counts, reflection reporting (intentional flips are not foldovers) and warnings such as missing check points, local scale distortion or high residual. **Compare models** fits all built-in models on the current fit points and shows Fit RMS, Check RMS and RMSE; **Use** only patches the selected model. **Deformation grid** and **Residual vectors** show overlays on the preview (the grid is reference-pane-only in split view).
5. **Compare and filter.** Switch **Split** / **Compare**; comparison modes are **Overlay** (adjustable **Blend**), **Difference**, **Side by side**, **Checkerboard** (adjustable **Checker cell**), **Swipe** (drag the divider or set position), **Blink** (interval; hold `B` on the focused preview to freeze the after frame) and **Before / after**. **Grayscale** and **Invert** are display-only filters for checking alignment; side-by-side ignores pan/zoom. These settings are saved in the session.
6. **Export the registered PNG.** In **Output** choose the export **Frame** - **Reference frame (1:1)** is the default for new sessions and produces reference-sized pixels with transparency outside the moving image; **Moving bounds (legacy)** is retained for older sessions. Pick interpolation (**Nearest**, **Bilinear** or **Bicubic**), **Band rows**, **Tile size** and background (**Transparent**, black, white or custom). The panel shows the output size and the effective **Export model** (never a draft). **Save registered copy** renders the full-resolution moving image in bands server-side through the applied model, archives the PNG in the project library with provenance (session, source assets, model/parameters, frame, interpolation, dimensions, renderer version) and offers a download. Registered output is limited to 32,768 px per side and 160 MP. Originals never change. On the result banner, **Add to Die Viewer** optionally imports the registered PNG as a new overlay source in Die Viewer (non-destructive; originals and the base image stay untouched).
7. **Base transform and NCC remain available in Auto.** **Base transform** keeps numeric `dx`, `dy`, rotation, scale, pivot, `Flip X` / `Flip Y`, `Reset`, `Inverse`, `Fit to ref`, nudge arrows and the drag/scale/rotate gizmo. **Auto-align (NCC)** reports `dx`, `dy`, rotation, scale, score, elapsed time and confidence; review it and click **Apply to transform**. NCC updates only the legacy base similarity transform — it never deletes landmarks and preserves the selected/applied registration model. The base transform formula is `T(p) = pivot + scale * R(rot) * (p - pivot) + (dx, dy)`.
8. **Use Manual mode for classic single-canvas alignment.** Click **Manual** in the Align toolbar to restore the pre-workbench surface: a single canvas with **Overlay**, **Side-by-side** and **Difference** previews, a moving-opacity blend slider, fit view / zoom, and a transform gizmo for moving, scaling, rotating and moving the pivot. The right sidebar shows **Transform (moving to reference)** with numeric fields and flips, the numeric **Control points** list (`Add pair`, edit moving/reference X/Y, delete; **Fit transform from points** fits all listed pairs and shows method and RMS), **Automatic alignment (NCC)** with **Apply to transform**, and **Output** with **Save registered copy**. Canvas drag gestures commit one undo step, and `Ctrl+Z` / `Ctrl+Shift+Z` share the workspace history. Manual mode previews and exports the legacy base transform (no landmark model is applied); switching to **Auto** carries the control points into the workbench.

Sessions saved from the workspace toolbar (name, **Save session**, delete/clear) record `schemaVersion: 2`, `alignmentMode` (`auto` or `manual`; new sessions default to `auto`), control-point roles, selected and applied models, display/compare settings (including `splitNavigation` and the legacy `linkedNavigation` flag) and export configuration. Older schema v1 sessions load safely in Manual mode with the legacy similarity transform, moving-bounds export and all points as Fit; the manifest stays backward compatible. Registration is also covered by the design contract in [ADVANCED_IMAGE_REGISTRATION.md](design/ADVANCED_IMAGE_REGISTRATION.md) and the [final report](reports/advanced-image-registration-report.md).

## Netlist export, schematic and hierarchy

The **Netlist (Analog)** tab (`Shift+5`) renders the extracted netlist with NetlistDraw. Views: **Code**, **Schematic**, **Graph**. Select a device in the code to highlight its symbol and vice versa; search by device or block name. Generated netlists on the Code and Analog Netlist pages can be edited directly and re-parsed into the schematic.

In **Schematic → Layout settings**, enable operating-region badges or coloring. Configure a DC reference and excitation for the selected DUT and run `.op`. Use **Refresh OP** after changing the circuit, models, temperature, backend or bias, or when opening a snapshot that only contains voltages. Hover or focus a badge to inspect terminals, currents, the classification criterion and missing data. Press Escape to close the popup.

| Code | MOS level 1 | BJT level 1 |
| --- | --- | --- |
| 0 | Cutoff | Cutoff |
| 1 | Linear | Forward active |
| 2 | Saturation | Saturation |
| 3 | Reserved for weak inversion | Reverse active |
| ? | Unknown or boundary | Unknown or boundary |

`≈` marks an estimate. In particular, a neutral `≈0` can indicate very small terminal currents and conductances near zero bias. Check the card's confidence and simulator warnings before relying on it. `B` means **Base** on a BJT and **Bulk** on a MOS device. A merged symbol representing several instances has no single operating region.

**Layout settings** also offers supply-oriented Analog v3 placement, optional DC-guided placement and a vertical row budget. **Separate independent groups** treats confirmed shared power rails as service nets and separates groups that have no signal connection. Enable **Experimental Analog v4 placement** to compare an additional routed candidate. Grouping and v4 changes take effect on the next **Arrange**.

| Key | Action |
| --- | --- |
| `G` | Toggle Code / Graph |
| `H` | Toggle hierarchy |
| `R` | Toggle resistor format (Ω / sq·Rs) |
| `M` | Toggle device matching |
| `Alt+1` | Code |
| `Alt+2` | Graph |
| `Alt+3` | Schematic |
| `Alt+4` | N2N |
| `Alt+5` | RNL |

Export controls:

- **Dialect** — `CDL`, `HSPICE` or `Spectre`. CDL and HSPICE use positional parameters; Spectre export writes native syntax (`simulator lang=spectre`, `subckt ... ends`, `<module>.scs`). **Copy** and **Download** produce `.cdl`, `.scs` or `.sp` depending on the dialect.
- **Generate .SUBCKT per region** — each floorplan region becomes a child subcircuit with its internal nets, ports and power markers; the parent wires land on the derived pins. In the schematic, **Show hierarchy** collapses floorplan regions into blocks; double-click or right-click a hierarchy block to open its schematic.
- **Average similar devices** — averages parameters across matching devices of the same type.
- **Download placement CSV** — device placement for the external [Analog Canvas bridge](../tools/analog-canvas/README.md).

Schematic display options (they change layout and rendering, not the exported netlist):

- **Collapse equivalents** — collapses series/parallel resistor and capacitor networks and compatible parallel transistors into equivalent components; inspect group members to see the original devices.
- **Semantic overlay** — outlines recognized structures such as current mirrors, differential pairs and active loads.
- **Show MOS bulk leads** — draws every bulk lead as a dashed route, including default-rail bodies; when off, unambiguous default-rail NMOS/PMOS uses a compact three-terminal symbol while explicit body connections stay visible.
- **Engine** — `Auto (semantic)`, `Semantic first`, `ELK only`. The pattern set is limited; some circuits still need manual rearrangement.
- **Legacy static renderer** — optional netlist2svg view with a Static/Interactive toggle, block diagram, pan/zoom and SVG/PNG/JSON download.

### RNL workflow

The **RNL** tab exports SPICE+RNL or Spectre+RNL through the external `analog-canvas` headless MCP and renders it with the RNL viewer. It is a separate workflow: run `npm run analog:rnl:setup` to locate or build an `analog-canvas` checkout. The backend looks for `CHIPTOOL_ANALOG_CANVAS_HOME`, `ANALOG_CANVAS_HOME`, `_refs/analog-canvas` and `../_refs/analog-canvas`. Details: [Analog Canvas bridge](../tools/analog-canvas/README.md).

- RNL records are normalized on read/write: wrapped records are joined and a missing `;` is added; SPICE/Spectre statements stay byte-for-byte unchanged.
- Every schematic export, agent write and manual save becomes a version under `rnl/history/<module>/` with author, note, line counts and a diff. Restoring creates a new version; **Pin snapshot** freezes regeneration; regeneration asks before overwriting agent edits.
- A circuit fingerprint marks a drawing **may be stale** when extracted connectivity changes, without flagging value or preference edits.

## N2N — netlist-to-netlist comparison

Open N2N from the Analog Netlist page (`Alt+4`). Netlist A starts with the project's extracted netlist and can be replaced; paste the other netlist into B. Classical LVS extracts a netlist from a physical layout and checks it against a schematic; N2N compares the two netlists supplied to it. See [comparison and compatibility notes](guides/lvs-plan.md).

| Engine | When |
| --- | --- |
| `name-based` | Device names match (`Q1`, `M2`, `R5`…) |
| `vyges-lvs` (default) | Name-independent topology comparison (netgen-like) |

## SPICE simulation

The **Spice Sim** tab runs extracted analog netlists with ngspice. Open settings with `Ctrl+,` or the settings button; run with `Ctrl+Enter`.

- **Mode** (Settings → General → ngspice Simulation): **WASM (in-browser)** runs ngspice in a Web Worker — fast, no server needed, some directives such as `.step` may not be supported; **Server-side** runs native ngspice on the server via `POST /api/ngspice/run` with a configured binary path and requires ngspice installed on that machine. Full directive support including `.step`, `.param` and `.measure` comes with server-side ngspice.
- **Scope** — simulate the whole netlist or a selected subcircuit/block.
- **Models** — one model per device type (for example NMOS/PMOS Level 1, EKV, BSIM4; NPN/PNP Gummel–Poon or Ebers–Moll; junction, zener or Schottky diodes). A choice applies only to its type; custom model cards override the library, and each `.MODEL` appears once.
- **Simulation netlist** — hand-editable; ngspice runs exactly what is shown.
- **Testbench view** — the DUT is drawn as a block with its pins and attached sources/loads. A flat DUT (AI finding or hand-written fragment) is wrapped into a `.subckt` with inferred pins; an uninstantiated subcircuit gets an instance back. Testbench directives start empty because sources and analysis depend on the selected DUT.
- **Ask agent** — collapsible panel showing a trace of each run (netlist, measurements, warnings).
- **Results** — `.op` runs show `.measure` values and the operating point as tables instead of an empty chart; `.param`/`.step` show progress. Views: Waveform, Testbench, Schematic, Netlist. Interactive waveform inspection and white-background PNG export are available.

Extracted netlists use Spectre-like syntax and pass through `shared/spiceNetlist` first: parenthesized node lists become positional, arithmetic values (`16.8*250`) become numbers, `r=1.9*Rp` becomes `{1.9*Rp}`, missing model cards get generic defaults, and a title comment is added so SPICE does not treat `.model` as the title. A netlist without an analysis directive gets `.op`. The assistant SPICE tool also adds a missing supply, renames ground to node 0, instantiates a missing subcircuit, removes duplicate model device lines and returns `.measure` values; failures report the ngspice error.

## IC Package / Pin Planner

The **Pin planner** tab maps die I/O pins to package pins using a footprint from `@tscircuit/footprinter`. It is an alignment and bond-mapping tool, not a full package or mechanical land-pattern editor.

- Select a supported package footprint with numbered pins and place it on the canvas.
- Name package pins on the canvas (`T`, then click a pin).
- Rotate and mirror the die relative to the package frame.
- Create multiple bond wires between package pins and die I/O pads (`W`, click the pin, then the die pad). Bond wire width is configurable (default 30 µm).
- Apply names from named package connections back to the die I/O pins.
- Export the alignment view as PNG and the pin table as CSV.

| Key | Action |
| --- | --- |
| `S` | Pan / zoom |
| `T` | Name a package pin |
| `W` | Create a bond wire |

## CV cell detection and vectorization

Both features live in the right panel of the Die Viewer and depend on the optional Python ML sidecar. In the Tauri desktop app, open **Settings → ML Sidecar** to see Sidecar Status and press **Run Install script** to install it for the current platform; the rest of the application works without it.

### CV tab

| Method | Status | Description |
| --- | --- | --- |
| Template matching | Stable | Sobel-based matching against a reference crop; main detection method |
| AKAZE verify | Optional | Pairwise AKAZE keypoint check after template matching; removes low-similarity false positives |
| Contour detection | Experimental | Tree-based contour matching; not reliable yet |

### Vectorize tab

- **Preprocessing with preview** — the viewed region is processed on the server; sliders repaint the preview immediately.
- **Whole-die or region decode** — traces are extracted as polylines. The whole-die sweep stitches block masks into one mask and decodes in one pass, so wires are not cut at tile seams.
- **Traces become regular nets** — the metal routing uses the same model as hand-drawn wires, snapping to contacts in the traced area (one closed contour = one net). Results are editable and undoable.
- **Vector layers** — whole-die decodes stay pinned with per-layer visibility and colors.
- **Trace regions** — persisted rectangular or polygonal regions restrict vectorization to chosen areas; without regions the whole die is traced.
- **Trace blockages** — persisted `rect`/`poly` blockages exclude traces inside them, including inside a trace region (blockage wins). Both are editable, undoable and styled separately in the Trace tab.

Current limits: one metal layer at a time; vias are not extracted. Whole-die decoding of dense layouts can over-bridge nets. See [Vectorization](design/VECTOR_SKELETON.md).

## Pcell library and upstream tools

The Pcell library is described under [Pcell library](#pcell-library). The clean-specimen, wire-map and cross-die tools from upstream are present in the tree but are not used or tested for the analog workflow.

## MCP server

The backend serves [Model Context Protocol](https://modelcontextprotocol.io) at **`POST /mcp`** (Streamable HTTP, JSON responses). Clients: Claude Code, Claude Desktop (`.mcpb` via `npm run mcpb`), opencode or any Streamable HTTP client. The endpoint is shown in the Die Viewer's **MCP** tab (`http://127.0.0.1:3101/mcp` in the local desktop build, `:3001` in dev).

- **Per-die approval:** the first call on an unapproved die waits up to 50 s for accept/deny in the GUI; the decision persists per die.
- **Write gates:** `off / create / edit / full` plus a separate wires toggle. MCP writes have their own undo stack.
- **Auth** follows `JWT_SECRET` when set.
- The server exposes read, markup and analysis tools; the exact tool list is defined by the running server (`docs/mcp.md` describes them).

Full reference: [MCP server](mcp.md).

## Assistant and external providers

The optional LLM assistant is configured in Settings → General → LLM provider. It can generate ranked hypothesis cards from the extracted netlist (confidence, evidence, affected devices, suggested checks) with per-card discussion chats; cards can show hypotheses on the die and open them in the Net Graph. Reference netlist comparison, vision and ngspice checks remain available in chat. The in-app flow is limited; analysis is moving to the MCP server.

Data leaving the machine: the configured provider receives the prompt payload. **Text netlist** is a compact Spectre-like representation; **Full project JSON** (device geometry, bounding boxes, all nets) is large and may hang some providers. Enable only what you need, and do not send project data to a provider you cannot disclose it to.

## Diagnostics and common issues

- **Node version.** Use Node.js 20.18+ (20.x), 22.x or 24.16+. Older Node 20.x fails on the lockfile requirement (20.18.1); Windows Node 24.0–24.15 crashes in the Vite proxy (libuv), fixed in 24.16.
- **`npm run dev` shows an ML sidecar error (`ENOENT`).** Python or the ML environment is missing. The backend and frontend keep running; cell detection and vectorization stay unavailable. Run the two-terminal setup (`npm run dev -w backend`, `npm run dev -w frontend`) to skip the sidecar launcher, or install the ML dependencies. In the Tauri desktop app install them from **Settings → ML Sidecar → Run Install script**.
- **Port already in use.** The backend uses port 3001; if it is occupied the backend fails with `EADDRINUSE`. Vite normally uses 5173 and moves to the next free port (for example 5174) when 5173 is busy — open the URL printed by Vite.
- **401 responses from `/api/...`.** `JWT_SECRET` is set on the server, so log in. Without `JWT_SECRET` authentication is disabled for everyone who can reach the server.
- **No internet exposure.** Do not run an unauthenticated server on a shared network. Set `JWT_SECRET` and restrict access.
- **Stitching fails on large layouts.** Output is limited to 32,768 px per side and 160 MP; choose **Fit within 4096 px**.
- **ngspice `.step`/`.param` do not work.** Switch from WASM to server-side ngspice and set the binary path; the machine must have ngspice installed.
- **Template matching or vectorization is greyed out.** The ML sidecar is not available. In the Tauri desktop app open **Settings → ML Sidecar**: the status shows whether the plugin is installed and Python 3.10+ is available, and **Run Install script** installs the environment.
- **MCP client waits on the first call.** Approve the die in the GUI prompt (up to 50 s).
- **ERC findings.** See [ERC](guides/erc.md) and configure rules per project in ERC settings.
