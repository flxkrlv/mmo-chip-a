# Documentation

Start with the user guide and the build guide for your target.

## Core

| Document | Description |
| --- | --- |
| [User guide](user-guide.md) | Tools, hotkeys, photo stitch/align, projects, simulation, diagnostics |
| [Руководство пользователя](user-guide.ru.md) | Russian translation of the user guide |
| [Architecture principles](architecture/ARCHITECTURE_PRINCIPLES.md) | RE Cell vs Die Viewer ownership, extraction boundaries, calibration and compatibility direction |
| [Advanced image registration: Workspace → Align](guides/advanced-image-registration.md) | What the advanced registration workbench does and how to work with it: modes, landmarks, models, diagnostics, export |
| [MCP server](mcp.md) | HTTP MCP endpoint, tools, approval and write gates |
| [Tauri 2 build (main)](TAURI_BUILD.md) | Windows/Linux desktop builds, bundled runtime, GUI ML sidecar installer |
| [Tauri migration design](TAURI_MIGRATION_DESIGN.md) | Desktop shell architecture and security model (Gate 10) |
| [Electron build (legacy)](DESKTOP_BUILD.md) | Legacy Electron desktop shell |

## Guides

- [Analog device detection](guides/analog-devices.md)
- [Analog library](guides/ANALOG_LIB.md)
- [MOS transistor detection](guides/mos_detection.md)
- [ERC](guides/erc.md) · [Netlist warnings](guides/netlist_warnings.md)
- [LVS / N2N](guides/lvs-plan.md) · [LVS patterns](guides/lvs_patterns.md)
- [Contour cell detection](guides/contour_cell_detection.md)
- [QOI image support](guides/QOI.md)
- [Training on Linux + Intel Arc](guides/training-xpu.md)

## Design and plans

- [Roadmap 2026](design/ROADMAP_2026.md)
- [Image workspace design](design/IMAGE_WORKSPACE_DESIGN.md)
- [Advanced image registration design](design/ADVANCED_IMAGE_REGISTRATION.md)
- [Vectorization notes](design/VECTOR_SKELETON.md)
- [Interactive schematic engine](design/interactive-schematic-engine-plan.md)
- [BunnyGS / neteditorlite integration](design/bunnygs-neteditorlite-integration-plan.md)
- [LLM circuit assistant, phase 1](design/assistant-phase1.md)
- [Phase 2 plan](design/PHASE2_PLAN.md)
- [Persistent level images](design/PERSISTENT_LEVEL_IMAGES_PLAN.md)
- [Upstream sync plan](design/UPSTREAM_SYNC_PLAN.md)
- [ML plan](design/ml_plan.md) · [ML implementation plan](design/ml_implementation_plan.md)

## Reports

- [GDSII core audit (Gate 0)](reports/gdsii-core-audit.md)
- Gate 2: [final report](reports/gate2-final-report.md) · [circle/text proposal](reports/gate2-circle-text-proposal.md) · [geometry proposal](reports/gate2-geometry-proposal.md) · [KLayout validation](reports/gate2-text-klayout-validation.md) · [local demo](reports/gate2-local-demo.md)
- Gate 3: [final report](reports/gate3-final-report.md) · [performance baseline](reports/gate3-performance-baseline.md)
- Gate 4: [theme report](reports/gate4-theme-report.md)
- Gate 5–8: [combined report](reports/gate5-8-final-report.md) · [settings](reports/gate5-settings-report.md) · [image library](reports/gate6-image-library-report.md) · [image workspace](reports/gate7-image-workspace-report.md) · [i18n](reports/gate8-i18n-report.md)
- Gate 10: [final report](reports/gate10-final-report.md) · [Electron vs Tauri benchmark](reports/gate10-benchmark-report.md)
- Advanced image registration: [final report](reports/advanced-image-registration-report.md) · [accuracy and benchmarks](reports/advanced-image-registration-benchmarks.md) · [E2E metrics](reports/screenshots/advanced-image-registration/metrics.json)
- Supply-oriented layout v2: [report summary](reports/supply-oriented-layout-report.md) · [full Russian report](supply-oriented-layout/final-report.md)

## OP-guided layout (experimental)

Documentation suite for the optional DC operating-point-guided placement,
independent vertical row budget and DC voltage overlay:

- [Architecture and baseline audit](op-guided-layout/architecture.md)
- [Operating point in MMO-CHIP-A](op-guided-layout/operating-point.md)
- [Operating regions, native ngspice and browser checks (RU)](reports/V4_ENGINE_HANDOFF.md)
- [Node mapping](op-guided-layout/node-mapping.md)
- [Placement algorithm](op-guided-layout/placement-algorithm.md)
- [Vertical row budget](op-guided-layout/row-budget.md)
- [Benchmark](op-guided-layout/benchmark.md)
- [Limitations](op-guided-layout/limitations.md)
- [Manual test plan](op-guided-layout/manual-test-plan.md)
- [Final report](op-guided-layout/final-report.md)

## Supply-oriented placement and OP-guided layout v2 (experimental)

Documentation suite for the opt-in supply-oriented semantic placement path
(`layoutShape: "analog" | "compact" | "wide"`), OP relations in constraints
and candidate ranking, row limits, the Gate 6 benchmark and the local Gate 7
A/B gallery. The public default remains the legacy placement path until owner
acceptance.

- [Architecture and pipeline](supply-oriented-layout/architecture.md)
- [API and options](supply-oriented-layout/api-and-options.md)
- [GUI, preferences, migration and manual acceptance](supply-oriented-layout/gui-and-migration.md)
- [Benchmark and A/B gallery](supply-oriented-layout/benchmark.md)
- [Limitations and separate-analysis cases](supply-oriented-layout/limitations.md)
- [Final report (Russian)](supply-oriented-layout/final-report.md)
- [Report summary](reports/supply-oriented-layout-report.md)

## Placement v3 static gallery and Gate E/F benchmark (current branch)

- [v3 final report, P0/P1 results and 10-minute review route](supply-oriented-layout/v3-final-report.md)
- [Limitations and open items](supply-oriented-layout/limitations.md)
- Generator and committed compact summaries: `benchmarks/placement-v3-static/`
  (local generated gallery: `benchmarks/placement-v3-static/dist/index.html`;
  portable ZIP: `benchmarks/placement-v3-static/placement-v3-static.zip`).
- Status: P0 17/17 met, P1 9/10 (`fixedLargeAnalogTiming` FAIL, median 9.8774
  vs ≤2); v3 remains experimental, public default unchanged, owner acceptance
  pending. Build with `npm run benchmark:v3:build`; see the report for all
  commands, loopback port 4186 and stop command.

## Releases

- [v1.9-alpha](releases/RELEASE_v1.9-alpha.md)
- [v2.0](releases/RELEASE_v2.0.md)
- [v2.1.0](releases/RELEASE_v2.1.0.md)
- [v2.4.0](releases/RELEASE_v2.4.0.md)
- [v2.3.0](releases/RELEASE_v2.3.0.md)
- [Tiled overlay changelog (2026-08-14)](releases/CHANGELOG_2026-08-14_TILED_OVERLAY_RELEASE.md)

## Reference and assets

- [Reference code and notes](reference/README.md)
- `assets/` — documentation images.

## Archive

- [Archived docs](archive/) — old plans, contributor integration plan, README drafts.
- [Repository archive](../archive/README.md) — old agent notes, opencode plans, training scripts.
