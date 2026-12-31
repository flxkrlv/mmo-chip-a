# Node mapping

`frontend/src/lib/simulation/operatingPoint/nodeMapping.ts` (MMO-CHIP-A) maps
simulated ngspice vectors onto MMO circuit nets and into NetlistDraw net names.
NetlistDraw resolves the resulting hints again against its own circuit net names
with `packages/core/src/layout/electrical.ts` (`canonicalNetKey`,
`resolveElectricalHints`). Both sides use the same canonicalization and exact
matching rules.

## Chain

```text
MMO net ID
  → exported SPICE net name (or explicit exportedNames override)
  → normalized ngspice node name (canonical key)
  → simulation result vector
  → NetlistDraw net ID / net name
```

## Canonicalization

`canonicalNetKey(name)`:

1. Trim and convert to string.
2. Strip up to three nested wrappers matching `v(...)`, `i(...)` or `(...)`
   (case-insensitive).
3. Unescape SPICE backslash escapes (`\ `, `\:` etc.).
4. Trim and fold to lowercase (SPICE is case-insensitive).

`sanitizeSpiceNetName(name)` mirrors the MMO SPICE exporter: characters other
than `[A-Za-z0-9_]` become `_`, and names starting with a digit get an `n_`
prefix (empty names become `n_`).

There is no substring, prefix or suffix matching. A hint or vector matches only
an exact canonical key (after the explicit rules below).

## Vector classification

During mapping (`buildVoltageIndex`):

- Non-finite values are ignored with reason `non-finite voltage vector`.
- Vectors typed `current`, or names `i(...)` / `... #branch` are collected as
  currents. `time`/`frequency` and other non-node types are ignored.
- Duplicate vectors for the same canonical node with the same voltage
  (`|a-b| ≤ 1e-9 · max(1,|a|,|b|)`) are accepted with a warning. Duplicate
  vectors with different voltages mark the node as a conflict; conflicts are
  excluded rather than resolved by order.

## Candidate rules and confidence

For each MMO named net, candidates are built in this order:

| Candidate | Confidence | Kind |
|---|---:|---|
| explicit `exportedNames` override | 1.0 | exact |
| raw MMO net name | 1.0 | exact |
| sanitized raw/exported name | 0.85 | sanitized |
| explicit deck hierarchy node paths (`hierarchyNodes`) | 0.9 | hierarchical |
| hierarchical `instancePath.name` (exported and raw) | 0.9 | hierarchical |
| hierarchical sanitized name | 0.85 | hierarchical |
| explicit `globals` binding (MMO id/name → sim node) | 0.9 | alias |
| one-level collapse equivalent name (+ sanitized/hierarchical) | 0.85 | alias/sanitized/hierarchical |
| reverse explicit user aliases (`simulator → MMO net`) | 0.85 | alias |

The explicit SPICE reference node `0` is special: a candidate whose key is `0`
resolves to 0 V with `status: "reference"` without needing a `v(0)` vector.

### Resolution

- All matching candidates are resolved against the voltage index.
- Two candidates matching distinct voltages make the net `ambiguous`; the net
  is excluded with reason `ambiguous simulation node match: ...`.
- Multiple candidates matching the same voltage pick the highest confidence
  (then reference, then key order) and add a diagnostic warning. Non-exact
  matches record `mapped via ...` warnings.
- Conflicting vector duplicates mark the entry `conflicting` and exclude it.
- Missing exact matches are `missing` (not zero).
- If two different MMO net IDs share a name with different voltages, the name
  is marked `conflicting` and excluded from hints; equal voltages merge with
  the higher confidence.
- Hints are keyed by MMO net name, sorted, with deduplicated warning text.

### Hierarchical node resolution

ngspice names subcircuit-local nodes as `<instance>.<node>` and nests them
further for subcircuits inside subcircuits (`x1.x1.net_35`). Legacy mapping
only tried `instancePath.name`, so for a full DUT or a nested block it missed
internal nets and mapped only top-level nodes such as VDD/GND. (The observed
`2 / 94` snapshot itself came from `dedupeDeviceLines` dropping the top-level
DUT instance because a child subcircuit also used `X1`; dedupe is now scoped
per subcircuit. With the DUT simulated, the hierarchy map below resolves the
internal nets, e.g. 91 mapped of 94 MMO nets on `import-051b66d5e52b`.)

The current mapping derives explicit node paths from the
composed deck instead of guessing prefixes, suffixes or leaf names:

- `parseHierarchyNetlist(netlist)` parses `.subckt`/`.ends`, continuation
  lines (`+`), `.global`, top-level devices/nets and nested `X…` instances.
  Subcircuit ports resolve through each instance connection; `params:` and
  `name=value` tokens are excluded.
- `buildHierarchyNodeMap(netlist)` walks the hierarchy from top-level
  instances and produces `canonical local net → sorted simulator node paths`.
  Ports resolve upward through all enclosing instances, `0` maps to `0`,
  declared globals keep their global name, and other local nets get their
  full `<instance path>.<node>` path. Cyclic subcircuit definitions are
  ignored; duplicate paths are deduplicated.
- The resulting map is passed as `hierarchyNodes` to
  `mapOperatingPointToHints()` / `remapSnapshot()` from the runner and
  layout-state resolver. For each MMO net, candidate paths are looked up by
  the exact raw, exported, sanitized-raw and sanitized-exported keys; each
  found path is added as a confidence-0.9 `hierarchical` candidate. This is
  still exact matching only: an unresolved net is `missing`, never guessed
  from a similar leaf name.
- `instancePath` remains an explicit optional scope path for local-name
  candidates; `hierarchyNodes` takes precedence for full/nested scopes.

### Floorplan port aliases

The hierarchical netlist generator can rename global floorplan port nets
(for example `VCC` → `VCC_1` or `ref`). `buildGeneratorNetAliases()` mirrors
`resolveGlobalPortAliases()` and skips the same VDD/GND/reference names the
generator leaves unchanged, producing the exact net id → exported alias map
used by the deck. `buildOperatingPointDutInventory()` exposes it as
`netAliases`; the shared DUT context forwards it to `DcSetupWorkspace` and
`buildDutMappingContext()`. It is used both to filter block-scope nets and to
build `exportedNames` (`sanitizeSpiceNetName(alias ?? name)`; the selected
reference terminal still maps to `0`). This makes alias-named nets such as
`VCC_1`, `GND_1`, `ref`, `Net 54` and `Net 116` resolvable in full and
subcircuit scopes.

The mapping fingerprint is versioned as `mapping|v2|…` (over normalized
instance path, exported names, aliases and collapse equivalents) so snapshots
created with the legacy mapping cannot be silently reused; the deck-derived
hierarchy paths themselves are not user-editable state.

### Rail metadata

- `referenceVoltage = 0` only when an entry mapped to the explicit `0`
  reference (or a reference entry exists). Otherwise it is omitted.
- `supplyVoltage` is the maximum mapped hint voltage (diagnostic bootstrap for
  normalization), not a claim about a specific rail.
- NetlistDraw treats missing rails by falling back to the observed min/max of
  resolved node voltages within a tolerance and deadband check.

## NetlistDraw side

`resolveElectricalHints(hints, devices, namedNets)` in NetlistDraw:

- Builds an exact canonical index of circuit net names. Duplicate canonical
  circuit net names are ambiguous and never matched.
- Applies optional explicit `aliases` (source canonical key → one target). An
  alias mapping to multiple targets is ignored with reason
  `ambiguous alias target`.
- Ignores entries with invalid structure, non-finite voltage/confidence, zero
  confidence, empty canonical name, no exact match, or conflicting duplicate
  hints for one circuit net (voltage comparison relative tolerance `1e-9`).
- Clamps confidence to `[0, 1]`; defaults to `1` when omitted. A confidence
  below `0.5` adds a confidence warning that makes diagnostics `partial`.
- Duplicate hints for one net with the same voltage merge (max confidence,
  union of warnings).
- Counts `mappedNets`, `totalNets` (device terminal nets), `usableHints` and
  `ignoredHints`; all ignored entries carry an explicit reason.

## Diagnostics and never-zero rule

- A missing / ambiguous / conflicting / invalid net contributes no hint and
  therefore no placement hint and no voltage label. It is never rendered or
  treated as `0 V`.
- Only SPICE node `0` (or an explicitly mapped reference entry) can produce
  `0 V`.
- `resolveElectricalHints` never modifies devices, terminals or nets; it only
  returns a map of circuit net id → resolved voltage/confidence/warnings.
- Integration tests cover hierarchy flattening, aliases, sanitization,
  equivalents and conflict exclusion in
  `frontend/src/lib/simulation/operatingPoint/nodeMapping.test.ts` and the
  Gate 8 regression suites.
