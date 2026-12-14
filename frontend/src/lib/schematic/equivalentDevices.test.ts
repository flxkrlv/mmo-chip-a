import { describe, expect, it } from "vitest";
import { loadCircuit } from "netlistdraw";
import { collapseEquivalentDevices } from "./equivalentDevices";

function reduce(source: string, boundary: string[] = []) {
  const circuit = loadCircuit(source);
  return collapseEquivalentDevices(circuit.devices, {
    namedNets: circuit.namedNets,
    protectedNets: circuit.nets.filter(n => n.name && boundary.includes(n.name)).map(n => n.id),
    vdd: "VDD",
    gnd: "GND",
    spiceMultipliers: true,
  });
}

describe("equivalent schematic devices", () => {
  it("reduces reversed parallel resistors followed by a series segment", () => {
    const r = reduce("R1 a tap 12\nR2 tap a 6\nR3 tap b 4");
    const [equivalent] = r.equivalents.values();
    expect(r.devices).toHaveLength(1);
    expect(equivalent.device.geometry).toMatchObject({ resistance_ohms: 8 });
    expect(equivalent.members.map(d => d.id)).toEqual(expect.arrayContaining(["R1", "R2", "R3"]));
    expect(equivalent.connection).toMatchObject({ operation: "series", parts: [{ device: { id: "R3" } }, { operation: "parallel" }] });
  });

  it("adds parallel capacitance and calculates the reciprocal for series", () => {
    const r = reduce("C1 a tap 2p m=2\nC2 a tap 2p\nC3 tap b 3p");
    expect(r.devices).toHaveLength(1);
    expect(r.devices[0].geometry).toMatchObject({ capacitance_fF: 2000, multiplier: 1 });
  });

  it("preserves ports, supply nets and nodes with other device terminals", () => {
    expect(reduce("R1 a pad 12\nR2 pad b 6", ["pad"]).devices).toHaveLength(2);
    expect(reduce("R1 a VDD 12\nR2 VDD b 6").devices).toHaveLength(2);
    expect(reduce("R1 a tap 12\nR2 tap b 6\nC1 tap 0 1p").devices).toHaveLength(3);
    expect(reduce("R1 a b 0\nR2 a b 6").devices).toHaveLength(2);
  });

  it("sums MOS width only for compatible models, lengths and matching named terminals", () => {
    const r = reduce([
      "M1 d g s body nch w=2u l=1u nf=2",
      "M2 d g s body nch w=3u l=1u m=2",
      "M3 d g s body nch w=7u l=2u",
      "M4 d g s other nch w=7u l=1u",
      "M5 s g d body nch w=7u l=1u",
      "M6 d g s body nch2 w=7u l=1u",
    ].join("\n"));
    expect(r.devices).toHaveLength(5);
    expect([...r.equivalents.values()][0].device.geometry).toMatchObject({
      W_um: 10, L_um: 1, totalW_um: 10, multiplier: 1, fingers: 1,
    });
  });

  it("keeps BJT multiplier and total emitter area and perimeter", () => {
    const r = reduce("Q1 c b e 0 pnp ae=2 pe=3 m=2\nQ2 c b e pnp ae=5 pe=7");
    const [equivalent] = r.equivalents.values();
    expect(equivalent.device.geometry).toMatchObject({ multiplier: 3, totalAE_um2: 9 });
    expect(equivalent.value).toContain("PE=13 µm");
  });
});
