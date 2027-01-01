# MMO-CHIP-A

**Open-source software for analog and mixed-signal IC reverse engineering**

**English** · [Русский](README.ru.md) · [Key features](#key-features) · [Getting started](#getting-started) · [Documentation](#documentation)

MMO-CHIP-A helps you reconstruct a circuit from microscope images of an IC die. Mark up device regions and trace interconnects across metal layers. The software uses those annotations to extract a transistor-level netlist and draw a schematic you can inspect block by block.

MMO-CHIP-A preserves the original [MMO-Chip](https://github.com/giulioz/mmo-chip) digital extraction workflow and extends it with a dedicated analog device extraction pipeline. Both workflows operate on a shared DIE annotation model and can reference the same manually reconstructed electrical connections. Supported technologies include CMOS, bipolar and BiCMOS.

If you are looking for an open-source option for parts of the workflow from die image annotation to analog schematic reconstruction, alongside projects such as [MITRE Pix2Net](https://www.mitre.org/our-impact/intellectual-property/mitre-pix2net) and [ChipJuice](https://texplained.com/chipjuice/), MMO-CHIP-A is one project to evaluate.

> **Alpha.** Extraction depends on the annotations you supply. Review the connections, device parameters and generated schematics before using them for analysis.

## Key features

### Inspect the die across multiple layers

The Die Viewer keeps the base image and aligned overlays in the same coordinate system. Follow a net across the die, then zoom in on a contact and switch layers to check where the connection continues. For large tiled or pyramidal TIFF images, the viewer reads the tiles needed for the current view.

![Die viewer with annotations](imgs/die_viewer.png)
*Die viewer with extracted devices, nets and overlay layers.*

Trace wires on up to six metal layers (ME1–ME6). A crossing between different layers only connects through a matching via annotation. The outline tree lets you find a named net or cell and locate it on the die.

### Combine photos and align images

The **Workspace** tab contains **Photo Stitch** for mosaicking overlapping micrographs and **Align** for registering a moving image to a reference image. Photo Stitch places up to 32 sources automatically, by filename pattern, or by list order, refines translations, and exports a JPEG mosaic (up to 32,768 px per side and 160 MP) to the project library. Align offers control points, automatic NCC alignment and a transform editor, and can save a registered PNG copy without modifying originals. See the [user guide](docs/user-guide.md#photo-stitch-and-align).

### Find repeated cells and extract individual devices

Use a crop of a known cell as a template to locate similar regions. Matching uses image edges (Sobel-based template matching), and an optional AKAZE check helps verify candidates; contour detection is experimental. In Merge Cells, overlay several instances to compare their geometry. If one instance differs, use **Make Unique** to edit it independently.

Cell matching and automatic vectorization require the optional Python ML sidecar. Without it, the rest of the application still runs, and devices can be drawn and extracted from geometry you annotate by hand.

Inside a cell, draw the device regions and contacts. For a MOS transistor, the extractor uses the well to determine polarity and the intersections of polysilicon and diffusion to identify gates. For a bipolar transistor, it uses the marked collector, base and emitter regions. The [device table](#device-extraction) lists the parameters available for each type.

![BJT and passive devices on a die](imgs/BJT_die_example.png)
*Extracted BJTs, resistors, diodes and capacitors annotated on the die.*

### Organize a flat extraction into functional blocks

Draw a rectangular or polygonal floorplan region around a group of devices. Name the block and assign aliases to the nets crossing its boundary. A region can be exported as a subcircuit with internal nets and explicit ports, so you can inspect the block in isolation and see how it connects to the rest of the circuit.

![Hierarchical block overview](imgs/block_view_example.png)
*Hierarchical block overview of floorplan blocks.*

### Read the netlist and schematic side by side

The analog workspace offers **Code**, **Schematic** and **Graph** views. Select a device in the netlist to locate its symbol, or select the symbol to find the corresponding line. Search by device or block name to navigate a larger design.

[NetlistDraw](https://github.com/flxkrlv/NetlistDraw) recognizes common structures such as current mirrors and differential pairs and uses them to guide placement. Turn on the semantic overlay to see which groups were recognized. The pattern set is limited, so some circuits still need manual rearrangement.

**Schematic → Layout settings** offers DC-guided placement and MOS/BJT operating-region badges from a fresh ngspice operating point. See the [schematic guide](docs/user-guide.md#netlist-export-schematic-and-hierarchy).

For a simpler view, collapse series or parallel resistor and capacitor networks and compatible parallel transistors into equivalent components. Inspect the members of a group when you need to relate the equivalent value back to individual devices. Hierarchy, equivalent blocks, the semantic overlay and bulk-lead display affect layout and rendering only; the exported netlist does not change.

![Analog Netlist schematic](imgs/BJT_bandgap_schmatic_example.png)
*Analog Netlist workspace: Spectre netlist with equivalent blocks and a schematic for a bandgap subcircuit.*

![Charge-pump block schematic](imgs/block_chargepump_exampple.png)
*Block-level schematic with hierarchy and equivalent blocks inside a charge-pump block.*

### Check connections and compare revisions

Use **ERC** while tracing to flag problems with wires, vias, I/O labels and analog devices. Rules are configurable per project.

Once you have a netlist, **N2N** compares it with another extraction or a reference SPICE netlist. Match by name when device identifiers are stable. If the devices have been renumbered, use topology-based comparison with `vyges-lvs`. Both inputs are netlists; N2N is not a layout-versus-schematic check. See the [N2N notes](docs/guides/lvs-plan.md) for engines and limitations.

### Export and simulate

Export CDL/HSPICE or Spectre netlists, generate a `.SUBCKT` per floorplan region, average similar devices, or download the placement CSV for the [Analog Canvas bridge](tools/analog-canvas/README.md). The RNL workflow is separate: it requires an external `analog-canvas` installation, set up with `npm run analog:rnl:setup`.

Run **ngspice** on the whole circuit or a selected block, in-browser via WASM or server-side with a native ngspice installation. Set up sources, device models and analysis directives in the Testbench view, then inspect operating-point results or waveforms. Generic models are useful for initial checks; quantitative results depend on how well the models and extracted values represent the process. There is no direct export to a commercial schematic editor.

Already have a netlist? Try the [standalone NetlistDraw demo](https://flxkrlv.github.io/NetlistDraw/) or explore the [schematic benchmark](https://flxkrlv.github.io/NetlistDraw/benchmark/).

## Getting started

Windows x64 installers and a portable ZIP are available from [GitHub Releases](https://github.com/flxkrlv/mmo-chip-a/releases/latest). See the [v2.4.0 release notes](docs/releases/RELEASE_v2.4.0.md) for the analog layout changes.

### Run from source

You need Git, npm and Node.js. Use Node.js 20.18+ on the 20.x line, 22.x, or 24.16+. (`vitest` 4.1.10 declares `^20 || ^22 || >=24`, and the lockfile requires at least 20.18.1 through `undici`. On Windows, Node.js 24.0–24.15 crashes in the Vite proxy because of a libuv issue fixed in 24.16.)

From a terminal, run

```sh
git clone https://github.com/flxkrlv/mmo-chip-a.git
cd mmo-chip-a
npm install
npm run dev
```

`npm run dev` starts the backend (port 3001), the frontend through Vite (normally [localhost:5173](http://localhost:5173), or the next free port), and the launcher for the optional Python ML sidecar. Python and ML are not required: when the ML sidecar cannot start, the launcher reports an error (for example `ENOENT`) while the backend and frontend keep running. Cell matching and automatic vectorization remain unavailable until the sidecar is installed.

To run only the backend and frontend, open two terminals in the repository root. Run `npm run dev -w backend` in one and `npm run dev -w frontend` in the other.

`npm run build` builds the backend and frontend. `npm test` runs both test suites.

**First session.** Start with a small area of a die image you have permission to use. Annotate one device and its contacts, then check the extracted terminals and parameters before repeating the cell across the die.

### Desktop builds

**Tauri 2 (`desktop-tauri/`) is the main desktop version.** Electron (`desktop/`) is kept as legacy.

- **Tauri 2 (`desktop-tauri/`, main)** — bundled official Node.js LTS runtime runs the existing backend; NSIS installer, MSI and portable ZIP on Windows; AppImage/deb/rpm pipeline on Linux. Build locally with `npm run desktop:tauri:build:win` or `npm run desktop:tauri:build:linux`; Windows release artifacts are collected under `dist-tauri/` by `npm run desktop:tauri:portable`. The optional ML sidecar can be installed from **Settings → ML Sidecar → Run Install script**, which detects the platform and runs the bundled installer with a live log; the manual `installers/setup_ml.*` scripts remain available as a fallback. See the [Tauri build guide](docs/TAURI_BUILD.md), [migration design](docs/TAURI_MIGRATION_DESIGN.md), [Gate 10 benchmark report](docs/reports/gate10-benchmark-report.md) and [Gate 10 final report](docs/reports/gate10-final-report.md). Tauri local mode binds its backend to `127.0.0.1`; use `--serve` to expose it on the network. Linux bundles are wired into CI but not yet runtime-verified.
- **Electron (`desktop/`, legacy)** — covered by the [Electron desktop build guide](docs/DESKTOP_BUILD.md). Build locally with `npm run desktop:build:win` or `npm run desktop:build:linux`; artifacts are written to `desktop/build/dist/` (on Windows a zip of the unpacked app; on Linux AppImage and deb). The desktop workflow builds on `desktop-v*` tags or by manual dispatch and uploads artifacts per OS.

Both shells can run as a local instance, as a shared server (`--serve`), or as
a client connected to a remote server (`--connect <host:port>`). Launch modes,
user data compatibility (`%APPDATA%/mmo-chip`), the `window.chipDesktop`
contract and the single-backend data-root lock are described in the build
guides. Existing Electron data is reused directly; nothing is migrated or
deleted automatically.

### Shared projects and network access

Development mode and the shared server (`--serve`) are reachable from the network: the backend listens on all interfaces and Vite binds to `0.0.0.0`. The Tauri shell's default local mode binds its backend to `127.0.0.1` only; pass `--serve` when network exposure is intended. The legacy Electron local server keeps its existing all-interfaces port exposure. Authentication is enabled only when `JWT_SECRET` is set. Without it, anyone who can connect to the server has full read and write access, including to the MCP endpoint. Set `JWT_SECRET` and restrict network access with firewall rules or a trusted network before sharing a project. Do not run an unauthenticated server on a shared network.

Remote cursors and comments help coordinate edits. Agree on who edits each region to avoid conflicting changes.

## Device extraction

The extractor works from annotated geometry. Device types are recognized from well and layer relationships; bipolar, diode and capacitor extraction also uses marker layers.

| Device | What to annotate | Extracted or estimated parameters |
| --- | --- | --- |
| NMOS, PMOS | `nwell` (PMOS) or `pwell` (NMOS), `diffusion`, `polysilicon` gates, contacts; a well tap contact for the bulk | Channel width and length from the poly ∩ diffusion overlap. Each gate crossing becomes a separate device with fingers = 1 and multiplier = 1; multi-gate diffusion is split into separate segments rather than aggregated. Without a well tap contact the bulk defaults to VDD (PMOS) or GND (NMOS). Requires Clipper2. |
| NPN, PNP, lateral PNP | `npn_id`, `pnp_id` or `lpnp_id` marker with `collector`, `base` (falls back to `bulk`) and `emitter` regions | Emitter area (base ∩ emitter on the emitter), emitter perimeter where base and emitter exist, multiplier equal to the number of emitters. Multiple emitters are summed and averaged. Lateral PNP without a base uses the emitter bounding box. Vertical PNP (`vpnp`) is not extracted. |
| Diode | `diode_id` marker, or an NPN/PNP structure without a collector | Junction area estimate. A marker gives the bounding-box area; without a collector, base is PLUS, emitter is MINUS, and area comes from the base ∩ emitter overlap. |
| Resistor | A resistive body layer (`poly`/`polysilicon`, `base`, `emitter`, `hsr`, `film`) overlapping `metal1`, with at least two contact groups | Number of squares from the drawn geometry (polyline or bounding box); resistance = squares × sheet resistance of the body type. Defaults: poly 25, hsr 1500, pb 200, npl 5, film 500 Ω/□, configurable in Settings → Editor. Written to the netlist as Ω or sq·Rs. |
| Capacitor | `cap_id` marker and contacts inside it | Capacitance = marker area × specific capacitance (default 1 fF/µm²). Experimental and not verified against known devices. |

Only the device types in this table have detectors. The simulator and netlist writer carry generic models for more types (JFETs, zener and Schottky diodes, inductors), but a model in the library does not mean the extractor can produce that device.

Check the image scale and process parameters before relying on extracted values. A resistor's geometry gives its number of squares; converting that to ohms requires the sheet resistance of the material. Extracted device values are geometric estimates, not measurements.

## Automation and limits

- **ML sidecar.** CV cell detection and the trace vectorizer are optional and require the Python ML sidecar. Without it they are unavailable; the rest of the application works. Template matching is the stable detection method, AKAZE verification is optional, and contour detection is experimental.
- **Vectorizer.** Automatic trace vectorization currently handles one metal layer at a time and does not extract vias. Check for unintended connections between nearby traces.
- **MCP.** The optional [MCP server](docs/mcp.md) at `POST /mcp` lets compatible clients read annotations and run analysis tools. Each die requires approval on first use, writes are gated (off/create/edit/full plus a separate wires toggle), and MCP writes keep their own undo stack. Authentication follows `JWT_SECRET`.
- **External services.** The optional LLM assistant sends project or netlist data to the provider configured in Settings → General. Review what is sent and avoid sharing project data you cannot disclose.

## Documentation

| Task | Guide |
| --- | --- |
| Learn the tools, hotkeys, Photo Stitch and Align, projects, simulation and diagnostics | [User guide](docs/user-guide.md) |
| Draw and extract analog devices | [Analog device detection](docs/guides/analog-devices.md) |
| Understand how MOS devices are extracted | [MOS detection](docs/guides/mos_detection.md) |
| Build and run the desktop application | [Tauri build (main)](docs/TAURI_BUILD.md) · [Electron build (legacy)](docs/DESKTOP_BUILD.md) |
| Review the Tauri shell architecture and Gate 10 results | [Migration design](docs/TAURI_MIGRATION_DESIGN.md) · [Benchmark](docs/reports/gate10-benchmark-report.md) · [Final report](docs/reports/gate10-final-report.md) |
| Check connectivity and compare netlists | [ERC](docs/guides/erc.md) · [N2N](docs/guides/lvs-plan.md) |
| Explore automatic wire tracing | [Vectorization](docs/design/VECTOR_SKELETON.md) |
| Understand QOI tile storage | [QOI](docs/guides/QOI.md) |
| Export schematic layouts | [Analog Canvas bridge](tools/analog-canvas/README.md) |
| Connect automation tools | [MCP server](docs/mcp.md) |
| Review placement v3 static gallery and benchmark status | [v3 report](docs/supply-oriented-layout/v3-final-report.md) — P0 met, P1 timing FAIL, default unchanged |

## Contributing

[Report an issue](https://github.com/flxkrlv/mmo-chip-a/issues) or open a pull request. For extraction bugs, include the version, steps to reproduce, expected connections and actual netlist. A small synthetic example is often enough. Share only material you have permission to publish.

Run `npm test` from the repository root to run the backend and frontend test suites.

## Acknowledgements

Thank you to [Giulio Zausa](https://github.com/giulioz) for creating [MMO-CHIP](https://github.com/giulioz/mmo-chip) and making it open source, and to [lytex](https://github.com/lytex) for contributions to image processing and the user interface.

The schematic workspace uses [NetlistDraw](https://github.com/flxkrlv/NetlistDraw), which is also available as a standalone project.

## License

[MIT](LICENSE)
