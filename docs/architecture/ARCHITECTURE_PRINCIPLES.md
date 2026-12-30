# MMO-CHIP-A architecture principles

The engineer chooses how much physical layout to reconstruct to recover an electrically correct circuit. A damaged metal layer, an inaccessible contact or a missing image may leave a gap in the physical evidence. An engineer can still record a connection established through measurements or analysis of repeated structures.

## Geometry belongs to a cell

RE Cell owns process-layer geometry, device markers, terminals and local interconnects. A cell can represent one device, a group of devices or a digital standard cell. A single instance is valid. Reusing a type lets engineers correct a repeated structure once, compare images of its instances and run extraction on a bounded region.

Die Viewer owns instance placement, global wires, vias, pads and investigation annotations. Keep arbitrary process-layer shapes out of Die Viewer, including metal polygons. Floorplan regions, rulers and comments are investigation tools. Editing a device in a different visual context must reuse the same cell definition and editing operations.

Ownership depends on the role of the geometry. Metal1 can connect devices inside a cell or connect that cell to another instance. A shared template should capture the local structure that repeats. Routing specific to an instance belongs to the DIE.

## One annotation graph, separate extraction results

Digital and analog elements share manually drawn DIE nets. Keep explicit connections intact when running extraction. Geometric overlap alone must never silently merge manual nets.

Digital logic inference and analog device recognition can interpret the same Poly and Diffusion. A recognized MOS alone does not classify a cell. Preserve analog bulk connections independently of supply assumptions. Review each extractor’s output in its own context. A common annotation graph does not imply identical generated net IDs or a unified mixed-signal netlist.

## Coordinates and calibration

Image registration maps source pixels into a shared DIE frame. Once images are correctly aligned, one physical calibration applies across them. Preserve the existing Y-down coordinates and `umPerPx` convention. Changing calibration must leave stored geometry in place. Check derived physical dimensions after recalibration. GDSII database units belong to the export conversion.

## Compatibility direction

The compatibility target is the original MMO-Chip digital workflow and existing data moving into MMO-CHIP-A. Loading MMO-CHIP-A projects back into original MMO-Chip is unsupported. Validate specific upstream revisions and workflows before claiming compatibility. A successful JSON read alone cannot establish electrical equivalence.

## Engineering changes

Architectural changes must be justified by a documented engineering requirement, a reproducible defect, a measurable performance limitation or a demonstrated improvement to the reverse engineering workflow.

Before changing extraction, record representative device parameters, terminal assignments, manual connections and digital logic. Check these against independent expected results. Keep intentional corrections separate from behavior-preserving refactoring.
