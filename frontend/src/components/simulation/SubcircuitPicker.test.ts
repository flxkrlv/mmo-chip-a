import { describe, expect, test } from "vitest";
import { spectreToNgspice } from "../../lib/simulation/spectreToNgspice";
import { filterTopLevel, parseSubcircuits } from "./SubcircuitPicker";

describe("parseSubcircuits and filterTopLevel", () => {
  test("discovers SPICE .subckt/.ends with named and unnamed ends", () => {
    const netlist = `.subckt leaf a b
R1 a b 1k
.ends leaf
.subckt top in out
X1 in out leaf
.ends`;
    const parsed = parseSubcircuits(netlist);
    expect(parsed.map((e) => e.name)).toEqual(["leaf", "top"]);
    expect(parsed[0].deviceCount).toBe(1);
    expect(filterTopLevel(parsed).map((e) => e.name)).toEqual(["leaf"]);
  });

  test("normalizes native Spectre subckt/ends including bare form and mixed case", () => {
    const spectre = `simulator lang=spectre
subckt bias (vdd ref)
R1 (vdd ref) resistor r=1000
ends bias
SUBCKT mirror (vdd ref out)
X1 (vdd ref) bias
M1 out ref vdd vdd pch
ENDS mirror
subckt top in out vdd ref
X2 (vdd ref) bias
X3 (vdd ref out) mirror
ENDS top`;
    const ngspice = spectreToNgspice(spectre);
    expect(ngspice).toMatch(/^\.subckt bias vdd ref$/m);
    expect(ngspice).toMatch(/^\.subckt top in out vdd ref$/m);
    const parsed = parseSubcircuits(ngspice);
    expect(parsed.map((e) => e.name)).toEqual(["bias", "mirror", "top"]);
    // It must work without parentheses too (the native exporter's bare form).
    const bare = parseSubcircuits("subckt a x\nR1 x 0 1k\nends a\nsubckt top x\nX1 x a\nends top");
    expect(bare.map((e) => e.name)).toEqual(["a", "top"]);
    expect(filterTopLevel(bare).map((e) => e.name)).toEqual(["a"]);
  });

  test("finds the uninstantiated top module even when it is not the last block", () => {
    const entries = parseSubcircuits(`.subckt top in out
X1 in mid child
X2 mid out child
.ends top
.subckt child a b
R1 a b 1k
.ends child`);
    expect(filterTopLevel(entries).map((e) => e.name)).toEqual(["child"]);
  });

  test("keeps a single block and flat netlists unchanged; preserves fallback when ambiguous", () => {
    const single = parseSubcircuits(".subckt only a b\nR1 a b 1k\n.ends only");
    expect(filterTopLevel(single).map((e) => e.name)).toEqual(["only"]);
    const flat = parseSubcircuits("V1 in 0 5\nR1 in out 1k\nR2 out 0 1k\n.end");
    expect(flat).toEqual([]);
    const ambiguous = parseSubcircuits(".subckt a x\nR1 x 0 1k\n.ends a\n.subckt b y\nR1 y 0 1k\n.ends b");
    expect(filterTopLevel(ambiguous).map((e) => e.name)).toEqual(["a"]);
  });

  test("handles subcircuit parameters and X instances", () => {
    const entries = parseSubcircuits(`.subckt inv in out vdd vss w=1 l=0.18
MP out in vdd vdd pch w=w l=l
MN out in vss vss nch w=w l=l
.ends inv
.subckt chain in out vdd vss
X1 in mid vdd vss inv w=2 l=0.18
X2 mid out vdd vss inv
.ends chain`);
    expect(filterTopLevel(entries).map((e) => e.name)).toEqual(["inv"]);
    expect(entries[0].name).toBe("inv");
  });
});
