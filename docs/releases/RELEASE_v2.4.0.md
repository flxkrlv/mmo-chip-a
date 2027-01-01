# v2.4.0 — Analog Schematic Placement and Transistor Operating Regions

## Analog Netlist and Spice Sim

- **Operating regions**: enable badges or coloring under **Schematic → Layout settings**, then configure DC excitation and run `.op`. Hover or focus a badge to see terminal voltages, currents, classification criteria and confidence. The same overlay is available in Spice Sim when its DUT matches the drawing.
- **MOS and BJT support**: verified with ngspice WASM 45.2 and native ngspice 47 for MOS level 1 and Gummel–Poon BJT level 1, including nested devices and exported BJT substrate pins. An estimate is marked `≈`; unsupported, ambiguous or near-boundary devices can show `?`. Refresh older operating points to obtain the additional simulator data.
- **OP-guided and supply-oriented placement**: use valid DC voltage hints and an optional row budget to guide placement. Legacy layout is available; Analog v3 uses supply domains to guide the schematic, and the optional v4 experiment compares a second routed placement candidate.
- **Independent groups**: keep separate signal-connected groups apart, even when they share confirmed supply rails. Grouping and v4 settings apply on **Arrange**. Existing manual arrangements are retained until a new arrangement is requested.
- **NetlistDraw packages**: uses `netlistdraw@0.2.4` and `@netlistdraw/react@0.2.6`. The [NetlistDraw browser demo](https://flxkrlv.github.io/NetlistDraw/) also lets you compare v1–v4 under Canvas settings.

## Windows downloads

| Asset | Use |
| --- | --- |
| `mmo-chip-a-windows-x64-setup.exe` | NSIS installer; can download WebView2 if needed |
| `mmo-chip-a-windows-x64.msi` | MSI installer |
| `mmo-chip-a-windows-x64-portable.zip` | Extract to a writable directory and run `mmo-chip.exe`; requires WebView2 |
| `SHA256SUMS.txt` | Checksums of the three downloads |

The installers are unsigned. Existing user data stays in the same app data directory. For an isolated portable profile, run `mmo-chip.exe --local --portable`.

See the [user guide](../user-guide.md#netlist-export-schematic-and-hierarchy) and [Tauri build guide](../TAURI_BUILD.md).
