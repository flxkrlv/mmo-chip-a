# ERC — Electrical Rule Check

Open **ERC** in the Die Viewer toolbar. The number is the count of findings
from enabled rules; the tooltip breaks it down by severity. Open a category
to see its findings. Click a finding to jump to its cell, net or point.
Focus the panel and use ↑/↓ to visit navigable findings in order.

Open **ERC Settings** in the panel to enable rules individually, change their
severity or adjust the distance of a proximity check in source-image pixels.
Settings are stored locally per die. Existing projects use the built-in
defaults; no conversion of project files is needed.

## Rules

- **Connectivity:** floating terminals, nets with one extracted device,
  I/O pin names that differ from the nearby annotated net node.
- **Physical:** near endpoints of different nets, dangling annotated vias
  and intersecting same-layer wire centerlines. These are checks on the
  available annotations, with no foundry design-rule deck.
- **Analog:** shorted passive, diode, BJT and MOS terminals; floating gate
  or base; suspect supply polarity; unresolved source/drain; automatic
  bulk connection.
- **Project Integrity:** extraction fallback when Clipper2 is unavailable.

Some rules intentionally report related findings (for example a floating MOS
gate is a floating terminal). A rule-specific switch affects its ERC findings
and toolbar count. ERC settings do not change connectivity or the legacy
warnings in Netlist/SPICE exports.

## Implementation

`frontend/src/lib/erc/rules.ts` defines stable IDs, defaults, descriptions
and the checks over annotations. `frontend/src/api/dieWideAnalog.ts` records
the rule ID with each extraction warning while preserving its existing
SPICE text. `frontend/src/components/dieViewer/ErcPanel.tsx` shares the
result with the toolbar. See [Netlist warnings](netlist_warnings.md) for
details about the existing extraction checks.
