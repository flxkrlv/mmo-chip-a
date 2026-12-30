# Limitations and open items (v2)

This feature is experimental and opt-in. Known limits and the P1
separate-analysis cases are listed here so they are not mistaken for bugs or
silent guarantees.

## Scope and validation

- **Synthetic circuits only.** All 46 benchmark circuits are open synthetic
  SPICE netlists with explicit models and sources; no private/foundry netlists
  or real silicon-extracted schematics were benchmarked. Heuristics are tuned on
  these fixtures; two fixtures (`p15`, `p23`) are held out from tuning.
- **OP unavailable cases.** Real ngspice OP succeeded for 44/46 circuits.
  `p21-plusminus-reference` fails in ngspice (`instance vg is a shorted
  VSRC`) and `17-invalid-models` has intentionally invalid models; both are
  run without hints and excluded from OP comparisons (no invented relations).
  A host simulator is still required; NetlistDraw never solves circuits.
- **Legacy default.** The public default remains the legacy placement path
  until the owner accepts the GUI/gallery. v2 is activated only by an explicit
  `layoutShape` (or MMO Layout shape). A saved manual schematic is never
  overwritten by preference changes.
- **Manual GUI acceptance.** Automated frontend tests, typecheck/build,
  real-browser gallery verification and standalone linked-package checks pass;
  the owner's 10-minute manual acceptance in MMO-CHIP-A (plan in
  `gui-and-migration.md`) is still pending. Until then do not switch the
  public default.
- **No CLI flag.** v2 is exposed through the `layoutCircuit` /
  `runInteractiveLayout` / `@netlistdraw/react` API and MMO GUI; standalone
  use is verified via a Node script importing the linked package, not a new
  CLI option.

## Algorithmic limits

- **v2 declines and falls back** for hierarchy blocks, non-`DOWN` direction,
  <2-terminal devices, unsupported symbol templates, missing locked/excluded
  coordinates, extreme gaps, and any failed scene invariant. Fallback uses
  legacy semantic/ELK/grid and records `layoutShape: "legacy"`,
  `placementVersion: "v1"`, the reason, and Strict failure where applicable.
- **Strict impossibility** returns a valid drawing with a warning/failure
  reason; it does not throw and does not claim success. Callers must inspect
  `diagnostics.strictFailure` / `rowLimitSatisfied` (MMO UI shows the warning).
- **Soft guard thresholds** (15% length / 25% width growth without structural
  or crossing improvement) are heuristics; deliberate exceeds keep the
  baseline and report `satisfied: false`.
- **Locked devices** are honored only with explicit `lockedPositions`; locks
  can make a row limit impossible (two locked devices on one line) or cover
  two different constraints, which v2 reports as Strict failure. Locked rows
  are counted in the assembled scene.
- **OP influence is not a universal geometric win.** Balanced improves DC
  ordering on most applicable circuits but can add rows/length and worsened
  `p28-cascode-mirror-bank6` by one violation (3→4). `p21`/`17` have no
  usable OP. Equal/unusable hints leave geometry identical to OP Off (verified
  for all equal-hint cases), but partial hints can change geometry when the
  usable subset passes confidence thresholds.
- **Cross-domain constraints** are not compared across independent supply
  domains; devices spanning domains are logged as conflicts rather than
  guessed.

## P1 separate-analysis cases (not failures)

These exceed the P1 monitoring thresholds and require separate review:

- **Length growth >20%** (large analog, OP Off, legacy continuous → v2
  Analog continuous): `13-dual-supply-domains` +24.0% (3202→3972),
  `p19-dual-domain-ota-pair` +92.3% (32280→62070), `p23-large-ota-bias-mirror-60`
  +35.9% (32504→44174), `p25-miller-ota-bias-bank` +43.1% (16700→23900),
  `p26-bandgap-buffer` +21.9% (15634→19064), `p28-cascode-mirror-bank6`
  +42.1% (15280→21710).
- **Width growth >50%**: `p05-par-16-d2` +165%, `p06-par-32-d2` +248%,
  `p10-par-14-d2` +135%, `p11-par-15-d2` +150%, `p19` +214%, `p23` +116%,
  `p25` +94%, `p26` +228%, `p27-four-channel-diff-bank` +180%, `p28` +62%.
  These are the intended trade of fewer rows/less crossing for wider
  side-by-side placement (e.g. `p06` rows 8→2, crossings 5→0; `p12` rows
  16→8, crossings 2→0).
- **Crossings growth ≥3**: `p19` 70→92 (+22), `p28` 21→24 (+3). Both also
  have reduced rows (13→3 and 7→3); `p19` is the worst timing case.
- **Timing worst case**: `p19-dual-domain-ota-pair` ratio 3.23 (placement
  3.02→6.29 ms, routing 19.62→66.75 ms) because v2 routes more candidate
  layouts/fewer rows; median over the 17-circuit large set is 1.19, worst
  3.226 (within the ≤2× median P1 gate). `p18`, `p28`, `p23`, `p25` are
  1.4–1.6× because of long rail buses/candidate routing.
- **Wide shape** deliberately increases width and reduces rows; it must not
  add a second shelf due to column count. On `p12` Wide rows 4 vs Analog 8
  (width 5340 vs 2820). Compact is denser but not guaranteed shorter wires
  (`01`: 858 vs 898 length, height 610 vs 630).

## Open items / recommendations

- Review the gallery worst cases (`p19`, `p17`, `03`, `p25`, `p28`, `p15`)
  before deciding the public default; consider keeping legacy for dense
  multi-channel layouts or introducing a size-based shape recommendation.
- Decide whether to tune the cost weights (currently `V2_COST_WEIGHTS`:
  structural 100, voltage 30, crossings 2.5, wireLength 0.01, bends 0.2,
  signalDirection 10, height 5, excessWhitespace 4, softRowExcess 12) to
  reduce length/width growth on large dual-domain cases without losing OP
  gains.
- `p28` Balanced regression (+1 violation) is a known local trade-off; no
  structural regression was detected. `13-dual-supply-domains` improves
  OP violations 3→0 at +1300 px length (3972→5272).
- No known unresolved P0/P1 failure or NOT TESTED item remains in the final
  local run. The remaining gates are owner acceptance and the decision on the
  default; no push, merge or public default change has been made.
