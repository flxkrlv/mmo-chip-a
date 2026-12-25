# Analog Device Detection

## For users: how to draw devices

Device detection runs per **cell type**. A cell type can contain multiple
devices; instances are mapped onto die-level nets by the extraction pipeline.

| Device | How the extractor recognizes it |
|---|---|
| NMOS, PMOS | Well (`nwell` / `pwell`) containing `diffusion` crossed by `polysilicon` gates |
| NPN, PNP, lateral PNP | Marker `npn_id` / `pnp_id` / `lpnp_id` with `collector`, `base` (or `bulk`), `emitter` shapes |
| Diode | Marker `diode_id`, or an NPN/PNP structure without a collector |
| Resistor | Resistive body layer overlapping `metal1`, with at least two metal-connected contact groups — no `res_id` marker |
| Capacitor | Marker `cap_id` with contacts inside it |

`vpnp` is mapped to an unknown device kind and is not extracted. The
extractor only has detectors for the device types in this table; other models
in the simulator/export library (JFET, zener, Schottky, inductor) cannot be
produced by extraction.

---

### MOS Transistor — well-based (no markers)

| Layer | Purpose |
|---|---|
| `nwell` | PMOS transistors |
| `pwell` | NMOS transistors |
| `diffusion` | Body region (drain + source); must overlap the well |
| `polysilicon` | Gate stripes crossing the diffusion |
| `contact` | S/D contacts on diffusion; well tap contacts on the well |

**Geometry:** for every diffusion inside a well, each `polysilicon` shape that
intersects the diffusion is a gate. For each gate, the intersection bbox of
gate ∩ diffusion gives the channel intersection: `W` is the mean of the longer
intersection side across all gates on that diffusion, `L` is the shorter side
of the first intersection; both are converted with `umPerPx`.

**Per-gate devices:** every gate on a diffusion becomes a separate MOS device
with `fingers = 1` and `multiplier = 1`. Gates are not aggregated into a
multi-finger device and identical devices are not grouped. Device id is
`mos_well_<nwell|pwell>_<n>_finger<i>`; one counter is advanced per diffusion.
A diffusion with no gate poly does not produce a device.

**Diffusion split (Clipper2):** the diffusion is physically cut at every gate
poly with `polygonDifference()`, giving N+1 segments for N gates. For gate i,
`seg[i]` is its source side and `seg[i+1]` its drain side; the segment between
two gates is shared (drain of one, source of the next). Each terminal
references its own segment shape so drain and source are not shorted during
contact/wire resolution. If Clipper2 is not loaded, `detectMOSFromLayers()`
returns no devices and the caller warns the user; if the split segment count
does not equal `gates + 1`, that diffusion is skipped with a console warning.

**Poly gate nets:** connected polysilicon shapes are grouped into one gate net
(Union-Find over `polygonsIntersect()`), so gates that share a poly bus get the
same gate net id and their overlay terminal shape list includes every poly in
the component (including bus polys that do not cross diffusion).

**Bulk (well tap):** a `contact` is a well tap only if it overlaps the well
and is **not** on any diffusion inside that well and **not** on any
`polysilicon` shape. If a tap exists, the bulk gets a fresh positive cell-level
net id; if there is no tap at all, bulk uses sentinel `-2`, which the die-level
pipeline resolves to the configured VDD (PMOS) / GND (NMOS).

See [MOS detection](mos_detection.md) for the algorithm notes.

---

### BJT (NPN / PNP / lateral PNP)

| Layer | Purpose |
|---|---|
| `npn_id` / `pnp_id` / `lpnp_id` | Marker bounding box; all three produce a BJT (`pnp_id` and `lpnp_id` are `bjt_pnp`) |
| `collector` | Collector region |
| `base` | Base region; falls back to shapes on `bulk` if no `base` shapes exist |
| `emitter` | Emitter region |
| `contact` | Contacts on the terminal regions |

**Geometry:**
- **AE** = base ∩ emitter overlap, measured per emitter (the largest overlap
  with any base shape), summed over emitters and divided by the emitter
  count, then × `umPerPx²`.
- For a lateral PNP (emitters present and no base shapes after the `bulk`
  fallback), AE is instead the raw emitter bounding-box area, averaged the same
  way.
- **PE** = sum of each emitter bbox perimeter `2·(w + h)` in µm. It is written
  when base and emitter shapes are both present, and for lateral PNP.
- **multiplier** = number of emitter shapes (at least 1); `emitterFingers` is
  recorded as the same count.
- `totalAE_um2` is the un-averaged total emitter area.
- `bjtType` = `npn` for `npn_id`, `pnp` for `pnp_id` / `lpnp_id`.
- Terminals: `C` (collector), `B` (base / bulk fallback), `E` (emitter).
- `vpnp` markers are ignored.

---

### Diode

Two ways to draw:

1. **Marker `diode_id`** — diode from the marker bounding box:
   `area_um2 = width × height × umPerPx²`, `perimeter_um = sqrt(area) × 4`,
   `multiplier = 1`, `diodeType = "pn"`. `PLUS` and `MINUS` both use the
   contacts inside the marker bbox.

2. **NPN/PNP structure without a collector** — an `npn_id` / `pnp_id` marker
   with base (or `bulk` fallback) and emitter shapes but **no** `collector`
   shapes becomes a `diode`:
   - **PLUS** (anode) = base shapes; **MINUS** (cathode) = emitter shapes.
   - Area = base ∩ emitter overlap per emitter, averaged over emitters
     (`area_um2`).
   - Perimeter = sum over emitters of `2·(w + h)` in µm.
   - `multiplier` = emitter count, `diodeType = "pn"`.

---

### Resistor (geometric, no marker)

| Layer | Purpose |
|---|---|
| `poly` / `polysilicon` / `resistor_body` | Resistive body → type `poly` |
| `base` | Resistive body → type `pb` |
| `emitter` | Resistive body → type `npl` |
| `hsr` | Resistive body → type `hsr` |
| `film` | Resistive body → type `film` |
| `metal1` | Metal that connects the body to contacts |
| `contact` | Contacts on the metal; at least two groups |

There is no `res_id` marker: the `resistor` marker case in
`extractMarkedDevices()` is unreachable because no marker maps to it. Resistors
come from the geometric pass at the end of `extractMarkedDevices()`:

1. For each body layer above, split its shapes into connected groups:
   `line` shapes are grouped end-to-end within 1 px tolerance; every non-line
   shape (rect / polygon / circle / …) is its own group.
2. Skip a group whose bbox centre lies inside any detected BJT / capacitor /
   diode marker bbox.
3. Find `metal1` shapes intersecting any shape in the group. Need at least two
   such `metal1` shapes. Overlapping `metal1` shapes are merged with
   Union-Find; contacts intersecting those `metal1` shapes are collected per
   component. Components with no contacts are dropped. Need at least two
   contact-bearing components.
4. **Geometry:** for a line group, width is the first sorted line's `width`
   (default 4 when unset). Lines are walked end-to-end; total length is summed;
   a corner is counted whenever the direction changes by more than 30°. Then
   `L = totalLength × umPerPx`, `W = width × umPerPx`, and
   `squares = (totalLength − corners × width) / width + 0.55 × corners`
   (lengths in px). For a non-line group, `W = bbox.width × umPerPx`,
   `L = bbox.height × umPerPx`, `squares = max(L, W) / min(L, W)`; `shape` is
   `"meander"` for line groups and `"straight"` otherwise.
5. Contact groups (by their first contact's centroid) are sorted along X when
   the group bbox is wider than tall, otherwise along Y. The first group
   becomes **PLUS**, the second **MINUS**. Any further groups are not attached.
   Body shape ids are added to both terminal shape lists for overlay
   highlighting.
6. `resistance_ohms = squares × effectiveSheetR(type)`. Defaults: `poly` 25,
   `hsr` 1500, `pb` 200, `npl` 5, `film` 500 Ω/□; edit them in
   Settings → Editor → Sheet Resistance. The Analog Netlist format toggle (`R`)
   switches output between Ω and `sq·Rs`.

Device id is `analog_resistor_geo_<n>`, instance name `R<n>`; the anchor is
`geores:<bodyIds>:<contactIds>`.

---

### Capacitor

| Layer | Purpose |
|---|---|
| `cap_id` | Marker bounding box (area = capacitance) |
| `contact` | Contacts inside the marker |

`area_um2 = width × height × umPerPx²`, `perimeter_um = sqrt(area) × 4`,
`capacitance_fF = area × 1` (default 1 fF/µm², configured in Settings → Editor
→ Specific Capacitance), `multiplier = 1`, `capType = "unknown"`. `PLUS` and
`MINUS` both use the contacts inside the marker bbox. Experimental; not
verified against known devices.

---

## For developers: architecture & how to add a new device

### Code layout

```
frontend/src/api/
  dieWideAnalog.ts            ← Die-wide collection, instance processing,
                                cellNetCache, VDD/GND net resolution
  analogNetlist.ts            ← SPICE netlist generation, SpiceConfig API
  dies.ts                     ← Die-level device queries

frontend/src/lib/extraction/
  simpleAnalog.ts             ← extractMarkedDevices (markers + geometric
                                resistors), detectMOSFromLayers,
                                mergeMetalConnectedTerminals,
                                resolveDeviceContacts,
                                DEVICE_TERMINAL_DEFS
  clipper.ts                  ← Clipper2 WASM wrapper for polygon booleans
  common.ts                   ← shapeToPolygon, polygonBounds, etc.

frontend/src/lib/export/
  spice.ts                    ← CDL/HSPICE/Spectre netlist generation

frontend/src/components/dieViewer/
  AnalogDeviceHighlights.tsx  ← Canvas overlay with labels and colors

docs/
  analog-devices.md           ← This file
  mos_detection.md            ← MOS detection specifics
```

### Pipeline

```
CellType layers
    │
    ├── extractMarkedDevices()      // npn_id/pnp_id/lpnp_id, cap_id, diode_id
    │     │                         // + geometric resistor pass (metal1)
    │     └─ shapesInside()         // shapes inside a marker bbox
    │
    ├── detectMOSFromLayers()       // wells → diff → poly → contacts
    │     │                         // one device per gate, Clipper2 split
    │     └─ splitDiffusionAtGates()
    │
    └─ extractAnalogDevicesFromCellType()  // both result sets
          ├─ mergeMetalConnectedTerminals() // D/S and resistor PLUS/MINUS
          │                                 // through metal1/via/metal2
          └─ consumeSegmentShapes()         // inject split diffusion segments
    │
    ▼
  collectDieWideAnalogDevices()
    │
    ├── resolveDeviceContacts()     // match contacts to terminal names
    │         │                     // + termPoints / termContacts
    │         └── DEVICE_TERMINAL_DEFS
    │
    ├── matchWireToPoint()          // find die-level wires by proximity
    │   └── tolerance = contactTolerance(shape)  // half contact size
    └── cellNetCache                // instance:cell-net → die net
```

### Terminal definition table

`DEVICE_TERMINAL_DEFS` lives in `simpleAnalog.ts` and maps a `DeviceKind` to a
list of terminal definitions:

```typescript
interface TerminalDef {
  name: string;        // D, G, S, B, E, C, PLUS, MINUS…
  layers: string[];    // layout layers searched for this terminal
  priority?: number;   // lower number wins when a contact is in several layers
}

const BJT_DEFS: TerminalDef[] = [
  { name: "E", layers: ["emitter"], priority: 0 },
  { name: "C", layers: ["collector"], priority: 1 },
  { name: "B", layers: ["base", "bulk"], priority: 2 },
];

const MOS_DEFS: TerminalDef[] = [
  { name: "D", layers: ["diffusion"] },
  { name: "G", layers: ["polysilicon"] },
  { name: "S", layers: ["diffusion"] },
  { name: "B", layers: ["bulk", "nwell", "pwell"] },
];

const DEFAULT_2T_DEFS: TerminalDef[] = [
  { name: "PLUS", layers: ["contact"] },
  { name: "MINUS", layers: ["contact"] },
];

const DIODE_DEFS: TerminalDef[] = [
  { name: "PLUS", layers: ["base", "bulk"], priority: 1 },
  { name: "MINUS", layers: ["emitter"], priority: 0 },
];
```

`resistor`, `capacitor` and the simulator-only models use `DEFAULT_2T_DEFS`.
`DIODE_DEFS` applies to diode-from-BJT shapes; a `diode_id` marker diode uses
`DEFAULT_2T_DEFS`.

### How `resolveDeviceContacts` works

1. Collect contacts from the cell type's layers (all terminal shapes resolved
   from `ctLayers`, including injected diffusion segments for MOS).
2. For each contact, check each terminal's declared layers by point-in-shape:
   a contact matches a terminal if its centre lies inside any shape on those
   layers (rect, polygon via ray casting, circle, point, line).
3. When a contact matches several terminals and the device has priority
   definitions (BJT / diode), the lowest `priority` wins — E beats B, emitter
   beats base.
4. For shared-layer terminals without priority (MOS D + S, 2-terminal
   PLUS + MINUS), contacts are grouped by the set of matching terminals and
   distributed round-robin.
5. Bulk exclusion for MOS: a contact on `nwell`/`pwell` counts as B only when
   it is not inside a diffusion or polysilicon shape.
6. Output: `termPoints` (display labels) and `termContacts` (contacts per
   terminal index for wire matching).

### Wire matching tolerance

Each terminal's contacts are matched to die-level annotation wires by
proximity. Tolerance is computed per contact shape via `contactTolerance()`:

| Contact shape | Tolerance formula |
|---|---|
| `rect` | `max(w, h) × 0.5` |
| `point` | `size × 0.5` |
| `circle` | `radius` |
| `polygon` | max distance from centroid to vertex |
| fallback | 2 px |

Tolerance is half the contact size with no extra margin: a wire that does not
reach the contact area stays unmatched (visible as an unconnected-pin halo)
rather than snapping to a nearby net. Tolerance scales with contact size.

### Bulk and die-level resolution

- A well tap contact gives the bulk a positive cell-level net id.
- With no well tap contact the bulk is sentinel `-2`, resolved to the
  configured VDD (PMOS) / NMOS GND at die level.
- `cellNetCache` (key `${instanceCellId}:${cellLevelNetId}`) maps several
  devices that share a cell-level gate, diffusion or resistor net to one
  die-level net; unresolved negative net ids are not cached.
- `@globalpowernet@` / `@globalgroundnet@` placeholders in the SPICE export
  carry the configured supply names; `SpiceConfig` is loaded from the backend
  and saved with debounce from the Analog Netlist page.

### Adding a new device type

1. **Define terminal layers** in `DEVICE_TERMINAL_DEFS` (`simpleAnalog.ts`).
2. **Add extraction** in `simpleAnalog.ts`: marker mapping in `findMarkers()`
   plus a `case` in `extractMarkedDevices()`, or a geometric pass (see the
   resistor path).
3. **Add netlist format** in `spice.ts`: terminal order, parameters, model
   prefix and per-dialect emission.
4. **Add overlay colour/label** in `AnalogDeviceHighlights.tsx`.

### Overlay rendering

`AnalogDeviceHighlights` draws a coloured bbox and label (`M1 pmos`,
`Q3 npn`, `R1`, …), device parameters below the label (W/L, AE, squares), and
terminal markers at contact positions. Terminal labels fade below 0.7× zoom,
parameters below 0.5×. Devices sharing a cell id concatenate instance names.

## Diagnostics

Most verbose debug `console.log` calls were removed in commit `2e700f2` for
performance. Remaining runtime messages are warnings: Clipper2 not loaded for
MOS detection, a failed diffusion split (unexpected segment count), and
per-cell extraction failures in `_processOneCellType`.
