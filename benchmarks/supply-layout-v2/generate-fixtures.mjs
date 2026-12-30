/**
 * Deterministic generator for the open synthetic Gate 6 matrix fixtures.
 * Outputs SPICE files under fixtures/ and fixtures.json. No external data.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.join(here, "fixtures");
mkdirSync(fixturesDir, { recursive: true });

const MODELS = [
  ".model nch nmos level=1 vto=0.7 kp=120u lambda=0.02",
  ".model pch pmos level=1 vto=-0.7 kp=40u lambda=0.02",
  ".model npn npn level=1 bf=100 is=1e-14",
  ".model pnp pnp level=1 bf=80 is=1e-14",
  ".model dmod d is=1e-14 n=1",
].join("\n");

const fixtures = [];
function add(entry, lines) {
  const file = `${entry.id}.sp`;
  writeFileSync(path.join(fixturesDir, file), lines.join("\n") + "\n", "utf8");
  fixtures.push({ ...entry, file: `fixtures/${file}`, source: "open synthetic generator (generate-fixtures.mjs)" });
}

function parallelBranches(branches, depth) {
  const lines = [`* ${branches} parallel identical ${depth}-high resistive branches`, MODELS, "V1 VDD 0 5"];
  for (let b = 0; b < branches; b++) {
    let prev = "VDD";
    for (let j = 0; j < depth; j++) {
      const next = j === depth - 1 ? "0" : `n${b}_${j}`;
      lines.push(`R${b}_${j} ${prev} ${next} 1k`);
      prev = next;
    }
  }
  lines.push(".op", ".end");
  return lines;
}

for (const [id, branches, depth, title, note] of [
  ["p01-par-1-d2", 1, 2, "Parallel branches: 1 x depth 2", "single branch baseline"],
  ["p02-par-2-d2", 2, 2, "Parallel branches: 2 x depth 2", "parallel growth"],
  ["p03-par-4-d2", 4, 2, "Parallel branches: 4 x depth 2", "parallel growth"],
  ["p04-par-8-d2", 8, 2, "Parallel branches: 8 x depth 2", "near 11/12/13 devices"],
  ["p05-par-16-d2", 16, 2, "Parallel branches: 16 x depth 2", "near 13/14/15 columns"],
  ["p06-par-32-d2", 32, 2, "Parallel branches: 32 x depth 2", "wide parallel branches must not create second shelf"],
  ["p07-par-4-d3", 4, 3, "Parallel branches: 4 x depth 3", "12 devices boundary"],
  ["p08-par-4-d3-plus1", 4, 3, "Parallel branches: 4 x depth 3 plus one", "13 devices boundary"],
  ["p09-par-13-d2", 13, 2, "Parallel branches: 13 x depth 2", "13 columns boundary"],
  ["p10-par-14-d2", 14, 2, "Parallel branches: 14 x depth 2", "14 columns boundary"],
  ["p11-par-15-d2", 15, 2, "Parallel branches: 15 x depth 2", "15 columns boundary"],
  ["p12-par-14-d8", 14, 8, "Matrix 14 x 8", "112-device matrix row-height stress"],
]) {
  const lines = parallelBranches(branches, depth);
  if (id === "p08-par-4-d3-plus1") {
    // Add one extra diode to make 13 devices while preserving the parallel shape.
    lines.splice(lines.length - 2, 0, "Dextra n0_2 0 dmod");
  }
  if (id === "p12-par-14-d8") {
    lines.splice(2, 0, MODELS);
  }
  add({ id, title, category: "parallel-matrix", description: note, expected: {
    domains: ["main"], rails: { top: ["VDD"], bottom: ["0"] }, noSecondShelfInWide: true,
  } }, [...new Set(lines)]);
}

// PMOS differential pair with NMOS active load and PMOS tail.
add({
  id: "p13-pmos-diffpair-active-load",
  title: "PMOS differential pair with NMOS active load",
  category: "differential-pair",
  description: "PMOS input pair, NMOS mirror load, PMOS tail from VDD, bias divider.",
  expected: {
    domains: ["main"], rails: { top: ["VDD"], bottom: ["0"] },
    structures: [
      { kind: "differential-pair", members: ["M1", "M2", "M3"], pairAxis: ["M1", "M2"], tailSide: "top" },
      { kind: "current-mirror", members: ["M4", "M5"] },
    ],
  },
}, [
  "* PMOS differential pair with NMOS active load and PMOS tail",
  MODELS,
  "V1 VDD 0 5",
  "V2 inn 0 2.4",
  "V3 inp 0 2.6",
  "V4 vbiasn 0 1.0",
  "V5 vbiasp 0 4.0",
  "M3 tail vbiasp VDD VDD pch w=80u l=1u",
  "M1 d1 inp tail VDD pch w=60u l=1u",
  "M2 d2 inn tail VDD pch w=60u l=1u",
  "M4 d1 d1 0 0 nch w=40u l=1u",
  "M5 d2 d1 0 0 nch w=40u l=1u",
  "Rload d2 0 100k",
  ".op",
  ".end",
]);

// Larger cascode mirror with multiple outputs.
add({
  id: "p14-cascode-mirror-multi-output",
  title: "Cascode current mirror with four outputs",
  category: "current-mirror",
  description: "Cascode NMOS mirror with four mirrored output branches and bias divider.",
  expected: {
    domains: ["main"], rails: { top: ["VDD"], bottom: ["0"] },
    structures: [
      { kind: "current-mirror", members: ["M1", "M5", "M10", "M11", "M12", "M13"] },
      { kind: "cascode", members: ["M2", "M5"] },
      { kind: "cascode", members: ["M6", "M10"] },
      { kind: "cascode", members: ["M7", "M11"] },
      { kind: "cascode", members: ["M8", "M12"] },
      { kind: "cascode", members: ["M9", "M13"] },
    ],
  },
}, [
  "* Cascode current mirror with four outputs",
  MODELS,
  "V1 VDD 0 5",
  "Vref iref 0 2.5",
  "Rref VDD iref 20k",
  "Vbias vbias 0 1.2",
  ...["AM1", "AM2", "AM3", "AM4"].map((n) => `R${n} VDD ${n} 10k`),
  // reference branch
  "M1 iref iref 0 0 nch w=40u l=1u",
  "M2 iref vbias n1 0 nch w=40u l=1u",
  // mirrored outputs
  "M5 n1 iref 0 0 nch w=40u l=1u",
  "M6 AM1 vbias n2 0 nch w=40u l=1u",
  "M7 AM2 vbias n3 0 nch w=40u l=1u",
  "M8 AM3 vbias n4 0 nch w=40u l=1u",
  "M9 AM4 vbias n5 0 nch w=40u l=1u",
  "M10 n2 iref 0 0 nch w=40u l=1u",
  "M11 n3 iref 0 0 nch w=40u l=1u",
  "M12 n4 iref 0 0 nch w=40u l=1u",
  "M13 n5 iref 0 0 nch w=40u l=1u",
  ".op",
  ".end",
]);

// Folded cascode OTA.
add({
  id: "p15-folded-cascode-ota",
  title: "Folded cascode OTA",
  category: "amplifier",
  description: "NMOS input pair with folded PMOS cascode branches and cascode current-mirror load.",
  expected: {
    domains: ["main"], rails: { top: ["VDD"], bottom: ["0"] },
    structures: [
      { kind: "differential-pair", members: ["M1", "M2", "M0"], pairAxis: ["M1", "M2"], tailSide: "bottom" },
      { kind: "current-mirror", members: ["M9", "M10"] },
      { kind: "shared-bias", members: ["M3", "M4"] },
    ],
  },
}, [
  "* Folded cascode OTA",
  MODELS,
  "V1 VDD 0 5",
  "V2 inp 0 2.5",
  "V3 inn 0 2.5",
  "V4 vbiasn 0 1.0",
  "V5 vbiasp 0 4.0",
  "V6 vcascp 0 3.4",
  "V7 vcascn 0 1.5",
  "M0 tail vbiasn 0 0 nch w=80u l=1u",
  "M1 f1 inp tail 0 nch w=80u l=1u",
  "M2 f2 inn tail 0 nch w=80u l=1u",
  "M3 p1 vbiasp VDD VDD pch w=60u l=1u",
  "M4 p2 vbiasp VDD VDD pch w=60u l=1u",
  "M5 f1 vcascp p1 p1 pch w=60u l=1u",
  "M6 f2 vcascp p2 p2 pch w=60u l=1u",
  "M7 c1 vcascn f1 0 nch w=60u l=1u",
  "M8 c2 vcascn f2 0 nch w=60u l=1u",
  "M9 c1 c1 0 0 nch w=60u l=1u",
  "M10 c2 c1 0 0 nch w=60u l=1u",
  "Rload c2 0 100k",
  "Cc c1 c2 1p",
  ".op",
  ".end",
]);

// Bandgap + startup.
add({
  id: "p16-bandgap-startup",
  title: "Bandgap core with startup",
  category: "reference",
  description: "BJT delta-Vbe core with PMOS mirror, startup device and bias resistors; Vref is not a supply rail.",
  expected: {
    domains: ["main"], rails: { top: ["VDD"], bottom: ["0"] },
    notRails: ["Vref", "boot"],
    structures: [{ kind: "current-mirror", members: ["M1", "M2", "M3"] }],
  },
}, [
  "* Bandgap core with startup",
  MODELS,
  "V1 VDD 0 3.3",
  "M1 p1 p1 VDD VDD pch w=40u l=2u",
  "M2 p2 p1 VDD VDD pch w=40u l=2u",
  "M3 p3 p1 VDD VDD pch w=40u l=2u",
  "Q1 n1 n1 0 npn",
  "Q2 n2 n1 0 npn",
  "R1 p2 n1 10k",
  "R2 p3 n2 10k",
  "R3 p3 Vref 20k",
  "R4 Vref 0 10k",
  "Mstart p1 start 0 0 nch w=4u l=4u",
  "Rstart VDD start 500k",
  "Ccomp p1 0 1p",
  ".op",
  ".end",
]);

// Fully differential OTA with CMFB.
add({
  id: "p17-fully-diff-ota-cmfb",
  title: "Fully differential OTA with CMFB",
  category: "amplifier",
  description: "Differential output OTA with resistive common-mode sense, CMFB error amplifier and compensation.",
  expected: {
    domains: ["main"], rails: { top: ["VDD"], bottom: ["0"] },
    structures: [
      { kind: "differential-pair", members: ["M1", "M2", "M0"], pairAxis: ["M1", "M2"], tailSide: "bottom" },
      { kind: "current-mirror", members: ["M3", "M4"] },
    ],
  },
}, [
  "* Fully differential OTA with CMFB",
  MODELS,
  "V1 VDD 0 5",
  "V2 inp 0 2.5",
  "V3 inn 0 2.5",
  "V4 vbiasn 0 1.0",
  "V5 vbiasp 0 4.0",
  "V6 vcm 0 2.5",
  "M0 tail vbiasn 0 0 nch w=80u l=1u",
  "M1 outp inp tail 0 nch w=80u l=1u",
  "M2 outn inn tail 0 nch w=80u l=1u",
  "M3 p1 vbiasp VDD VDD pch w=60u l=1u",
  "M4 p2 vbiasp VDD VDD pch w=60u l=1u",
  "M5 outp p1 0 0 nch w=80u l=1u",
  "M6 outn p2 0 0 nch w=80u l=1u",
  "R1 outp cm 100k",
  "R2 outn cm 100k",
  "R3 cm 0 200k",
  "Cc1 outp com 2p",
  "Cc2 outn com 2p",
  "M10 com vcm cm 0 nch w=40u l=1u",
  "M11 p1 com VDD VDD pch w=40u l=1u",
  "M12 p2 com VDD VDD pch w=40u l=1u",
  "M13 cm vbiasn 0 0 nch w=40u l=1u",
  ".op",
  ".end",
]);

// Long ladder 30 with taps.
add({
  id: "p18-ladder-30-taps",
  title: "Resistive ladder of 30 sections with taps",
  category: "passive",
  description: "30 series segments and eight tap loads; checks long stack and preserved taps.",
  expected: {
    domains: ["main"], rails: { top: ["VDD"], bottom: ["0"] },
    notRails: ["t3", "t6", "t9", "t12", "t15", "t18", "t21", "t24"],
  },
}, (() => {
  const lines = ["* 30-section ladder with taps", MODELS, "V1 VDD 0 30", "R0 VDD s0 1k"];
  for (let i = 1; i <= 30; i++) lines.push(`R${i} s${i - 1} ${i === 30 ? "0" : `s${i}`} 1k`);
  for (const tap of [3, 6, 9, 12, 15, 18, 21, 24]) lines.push(`Rtap${tap} s${tap} t${tap} 100k`, `Rg${tap} t${tap} 0 100k`);
  lines.push(".op", ".end");
  return lines;
})());

// Two independent supply domains, larger (AVDD/AGND and DVDD/DGND).
add({
  id: "p19-dual-domain-ota-pair",
  title: "Dual-domain OTA pair",
  category: "supply-domains",
  description: "Two separate amplifier domains with AVDD/AGND and DVDD/DGND, built around 48 active/passive devices.",
  expected: {
    domains: ["analog", "digital"],
    rails: { analog: { top: ["AVDD"], bottom: ["AGND"] }, digital: { top: ["DVDD"], bottom: ["DGND"] } },
    distinctNets: ["AVDD", "AGND", "DVDD", "DGND"],
  },
}, (() => {
  const lines = ["* Dual-domain OTA pair", MODELS];
  // Two distinct ground nets tied to SPICE reference through 0 V sources.
  lines.push("Vg1 AGND 0 0", "Vg2 DGND 0 0", "V1 AVDD AGND 3.3", "V5 DVDD DGND 3.3");
  const amp = (prefix, vdd, gnd, bias) => [
    `V${prefix}n inp${prefix} ${gnd} 1.65`,
    `V${prefix}p inn${prefix} ${gnd} 1.65`,
    `V${prefix}b vbias${prefix} ${gnd} 0.8`,
    `M${prefix}0 tail${prefix} vbias${prefix} ${gnd} ${gnd} nch w=80u l=1u`,
    `M${prefix}1 d1${prefix} inp${prefix} tail${prefix} ${gnd} nch w=80u l=1u`,
    `M${prefix}2 d2${prefix} inn${prefix} tail${prefix} ${gnd} nch w=80u l=1u`,
    `M${prefix}3 d1${prefix} d1${prefix} ${vdd} ${vdd} pch w=40u l=1u`,
    `M${prefix}4 d2${prefix} d1${prefix} ${vdd} ${vdd} pch w=40u l=1u`,
    `M${prefix}5 out${prefix} d2${prefix} ${gnd} ${gnd} nch w=80u l=1u`,
    `M${prefix}6 out${prefix} ${bias} ${vdd} ${vdd} pch w=80u l=1u`,
    `Rz${prefix} out${prefix} nz${prefix} 200`,
    `Cz${prefix} nz${prefix} d2${prefix} 1p`,
  ];
  lines.push(...amp("A", "AVDD", "AGND", "vbiasA"));
  lines.push(...amp("D", "DVDD", "DGND", "vbiasD"));
  // Additional mirror/output branches in each domain.
  for (let i = 0; i < 8; i++) {
    lines.push(`MAb${i} ma${i} vbiasA AVDD AVDD pch w=40u l=1u`, `RAb${i} ma${i} AGND 50k`);
    lines.push(`MDb${i} md${i} vbiasD DVDD DVDD pch w=40u l=1u`, `RDb${i} md${i} DGND 50k`);
  }
  lines.push(".op", ".end");
  return lines;
})());

// 0 / -5 V supply.
add({
  id: "p20-zero-minus5",
  title: "0 / -5 V supply stage",
  category: "supply",
  description: "NMOS stage between SPICE reference 0 (top) and negative rail VEE=-5; checks negative rail orientation.",
  expected: {
    domains: ["main"], rails: { top: ["0"], bottom: ["VEE"] },
  },
}, [
  "* 0 / -5 V supply stage",
  MODELS,
  "VEE VEE 0 -5",
  "Vin inp 0 -2.5",
  "Vbias vbias VEE 1.0",
  "M1 out inp VEE VEE nch w=40u l=1u",
  "Rload 0 out 10k",
  "Rref 0 biasn 20k",
  "M2 biasn biasn VEE VEE nch w=40u l=1u",
  ".op",
  ".end",
]);

// +-V with separate GND reference.
add({
  id: "p21-plusminus-reference",
  title: "Plus/minus supply with separate GND reference",
  category: "supply",
  description: "Split +/-2.5 V amplifier with GND as separate reference rail, not coalesced with VSS.",
  expected: {
    domains: ["main"], rails: { top: ["VDD"], bottom: ["VSS"], reference: ["0", "GND"] },
    distinctNets: ["VDD", "VSS", "GND"],
  },
}, [
  "* Plus/minus supply with separate GND reference",
  MODELS,
  "VDD VDD 0 2.5",
  "VSS VSS 0 -2.5",
  "Rg GND 0 1",
  "Vin inp GND 0",
  "Vbias vbias VSS 0.8",
  "M0 tail vbias VSS VSS nch w=80u l=1u",
  "M1 d1 inp tail VSS nch w=80u l=1u",
  "M2 d2 GND tail VSS nch w=80u l=1u",
  "M3 d1 d2 VDD VDD pch w=40u l=1u",
  "M4 d2 d1 VDD VDD pch w=40u l=1u",
  "Rload d2 GND 100k",
  ".op",
  ".end",
]);
// Preserve the original failing p21 deck for history: its "Vg GND 0 0"
// zero-volt source shorts VSRC in ngspice. The corrected fixture above ties
// GND to 0 through Rg while keeping VDD=+2.5 V and VSS=-2.5 V.
writeFileSync(
  path.join(fixturesDir, "p21-plusminus-reference.original-failing.sp"),
  [
    "* Original failing p21 deck (preserved for history)",
    MODELS,
    "VDD VDD 0 2.5",
    "VSS VSS 0 -2.5",
    "Vg GND 0 0",
    "Vin inp GND 0",
    "Vbias vbias VSS 0.8",
    "M0 tail vbias VSS VSS nch w=80u l=1u",
    "M1 d1 inp tail VSS nch w=80u l=1u",
    "M2 d2 GND tail VSS nch w=80u l=1u",
    "M3 d1 d2 VDD VDD pch w=40u l=1u",
    "M4 d2 d1 VDD VDD pch w=40u l=1u",
    "Rload d2 GND 100k",
    ".op",
    ".end",
  ].join("\n") + "\n",
  "utf8",
);

// Boosted node / Vref must not become supply rails.
add({
  id: "p22-boosted-node",
  title: "Boosted gate node and Vref",
  category: "supply",
  description: "8 V bootstrap/boost node and 1.2 V reference sit beyond/inside the rails and must not be classified as supplies.",
  expected: {
    domains: ["main"], rails: { top: ["VDD"], bottom: ["0"] },
    notRails: ["boot", "Vref"],
  },
}, [
  "* Boosted node and Vref",
  MODELS,
  "V1 VDD 0 5",
  "V2 boot 0 8",
  "V3 Vref 0 1.2",
  "M1 out Vref 0 0 nch w=40u l=1u",
  "M2 out boot VDD VDD pch w=40u l=1u",
  "Rload VDD out 50k",
  "Rboot boot nboot 1k",
  "Rnboot nboot VDD 10k",
  ".op",
  ".end",
]);

// Large realistic analog: multi-stage OTA + bias mirror bank >= 50 devices.
add({
  id: "p23-large-ota-bias-mirror-60",
  title: "Large three-stage OTA with 18-output bias mirror bank",
  category: "amplifier",
  description: "Three-stage OTA, bias distribution, 18 PMOS mirror outputs with loads: about 63 devices; stresses structural units and timing.",
  expected: {
    domains: ["main"], rails: { top: ["VDD"], bottom: ["0"] },
    minDevices: 50,
    structures: [
      { kind: "differential-pair", members: ["M1", "M2", "M0"], pairAxis: ["M1", "M2"], tailSide: "bottom" },
      { kind: "current-mirror", members: ["M3", "M4"] },
    ],
  },
}, (() => {
  const lines = ["* Large three-stage OTA with 18-output bias mirror bank", MODELS];
  lines.push("V1 VDD 0 5", "V2 inp 0 2.5", "V3 inn 0 2.5", "V4 vbiasn 0 1.0", "V5 vbiasp 0 4.0", "V6 vbias2 0 3.2");
  lines.push(
    "M0 tail vbiasn 0 0 nch w=80u l=1u",
    "M1 n1 inp tail 0 nch w=80u l=1u",
    "M2 n2 inn tail 0 nch w=80u l=1u",
    "M3 n1 n1 VDD VDD pch w=40u l=1u",
    "M4 n2 n1 VDD VDD pch w=40u l=1u",
    "M5 out n2 0 0 nch w=80u l=1u",
    "M6 out vbias2 VDD VDD pch w=80u l=1u",
    "Mz n2 nz 0 0 nch w=40u l=1u",
    "Rz out nz 200",
    "Cz nz n2 1p",
    "Mmir nref nref VDD VDD pch w=40u l=1u",
    "Vref iref 0 3.0",
    "Rref VDD iref 20k",
    "Mdiode iref iref 0 0 nch w=40u l=1u",
  );
  for (let i = 0; i < 18; i++) {
    lines.push(`Mb${i} b${i} vbiasp VDD VDD pch w=40u l=1u`);
    lines.push(`Rb${i} b${i} 0 25k`);
  }
  for (let i = 0; i < 8; i++) {
    lines.push(`Maux${i} aux${i} vbiasn 0 0 nch w=20u l=2u`);
    lines.push(`Raux${i} VDD aux${i} 50k`);
  }
  lines.push(".op", ".end");
  return lines;
})());

// Long stack / resistors+diode with 12 devices duplicate (existing old 18 already covers), add explicit 12-chain variant with taps.
add({
  id: "p24-chain-12-taps",
  title: "12-device resistive chain with taps",
  category: "passive",
  description: "12 series resistors and two tap loads; checks N=12 boundary and preserves taps.",
  expected: {
    domains: ["main"], rails: { top: ["VDD"], bottom: ["0"] },
    notRails: ["tap3", "tap9"],
  },
}, [
  "* 12-device resistive chain with taps",
  MODELS,
  "V1 VDD 0 5",
  ...Array.from({ length: 12 }, (_, i) => `R${i + 1} ${i === 0 ? "VDD" : `n${i}`} ${i === 11 ? "0" : `n${i + 1}`} 1k`),
  "Rtap3 n3 tap3 100k",
  "Rgtap3 tap3 0 100k",
  "Rtap9 n9 tap9 100k",
  "Rgtap9 tap9 0 100k",
  ".op",
  ".end",
]);

// Additional active analog fixtures so the open matrix contains at least six
// nontrivial 20-100 device analog circuits (including passive devices and
// excluding independent sources) with at least two 50+ device examples.

// p25: two-stage Miller OTA with a programmable 8-output bias mirror bank.
add({
  id: "p25-miller-ota-bias-bank",
  title: "Two-stage Miller OTA with 8-output bias mirror bank",
  category: "amplifier",
  description: "Miller-compensated two-stage OTA with a diode-referenced NMOS tail mirror and eight PMOS bias outputs.",
  expected: {
    domains: ["main"], rails: { top: ["VDD"], bottom: ["0"] },
    structures: [
      { kind: "differential-pair", members: ["M1", "M2", "M0"], pairAxis: ["M1", "M2"], tailSide: "bottom" },
      { kind: "current-mirror", members: ["M3", "M4"] },
    ],
  },
}, (() => {
  const lines = ["* Two-stage Miller OTA with 8-output bias mirror bank", MODELS];
  lines.push("V1 VDD 0 5", "V2 inp 0 2.5", "V3 inn 0 2.5", "V4 vbiasp 0 4.0");
  lines.push(
    "M0 tail vbiasn 0 0 nch w=80u l=1u",
    "M1 n1 inp tail 0 nch w=80u l=1u",
    "M2 n2 inn tail 0 nch w=80u l=1u",
    "M3 n1 n1 VDD VDD pch w=40u l=1u",
    "M4 n2 n1 VDD VDD pch w=40u l=1u",
    "M5 out n2 0 0 nch w=80u l=1u",
    "M6 out vbiasp VDD VDD pch w=80u l=1u",
    "Rz out nz 200",
    "Cz nz n2 1p",
    "Cc n2 out 1p",
    "Rload out 0 100k",
    "Mb vbiasn vbiasn 0 0 nch w=40u l=1u",
    "Rref VDD vbiasn 20k",
  );
  for (let i = 0; i < 8; i++) {
    lines.push(`Mpb${i} b${i} vbiasp VDD VDD pch w=40u l=1u`);
    lines.push(`Rlb${i} b${i} 0 30k`);
  }
  lines.push(".op", ".end");
  return lines;
})());

// p26: bandgap core with startup and an output buffer.
add({
  id: "p26-bandgap-buffer",
  title: "Bandgap core with startup and output buffer",
  category: "reference",
  description: "BJT bandgap-like core with PMOS mirror, startup branch, error amplifier and output buffer; Vref stays a signal.",
  expected: {
    domains: ["main"], rails: { top: ["VDD"], bottom: ["0"] },
    notRails: ["vref", "start"],
    structures: [{ kind: "current-mirror", members: ["M1", "M2", "M3"] }],
  },
}, (() => {
  const lines = ["* Bandgap core with startup and output buffer", MODELS];
  lines.push("V1 VDD 0 3.3", "V2 vbias2 0 1.0", "V3 vcas 0 1.6");
  lines.push(
    "M1 n1 n1 VDD VDD pch w=20u l=1u",
    "M2 n2 n1 VDD VDD pch w=20u l=1u",
    "M3 n3 n1 VDD VDD pch w=20u l=1u",
    "Q1 n1 n1 0 npn",
    "Q2 n3 n3 0 npn",
    "R1 n3 vref 10k",
    "R2 vref 0 40k",
    "Mstart n1 start 0 0 nch w=4u l=1u",
    "Rstart VDD start 100k",
    "M4 e1 n1 0 0 nch w=20u l=1u",
    "M5 e2 n2 0 0 nch w=20u l=1u",
    "M6 e1 e1 VDD VDD pch w=20u l=1u",
    "M7 e2 e1 VDD VDD pch w=20u l=1u",
    "M8 e2 e2 0 0 nch w=20u l=1u",
    "M9 e1 e2 0 0 nch w=20u l=1u",
    "Mbuf out vref VDD VDD pch w=40u l=1u",
    "Mcs out vbias2 0 0 nch w=20u l=1u",
    "Rload out 0 10k",
    "Maux aux vref VDD VDD pch w=20u l=1u",
    "Raux aux 0 50k",
  );
  lines.push(".op", ".end");
  return lines;
})());

// p27: four-channel matched differential input bank with shared bias.
add({
  id: "p27-four-channel-diff-bank",
  title: "Four-channel matched differential input bank",
  category: "amplifier",
  description: "Four parallel NMOS differential pairs with PMOS active loads, shared input/rails and a diode bias reference.",
  expected: {
    domains: ["main"], rails: { top: ["VDD"], bottom: ["0"] },
    structures: [
      { kind: "differential-pair", members: ["M1_1", "M1_2", "M1_0"], pairAxis: ["M1_1", "M1_2"], tailSide: "bottom" },
      { kind: "differential-pair", members: ["M2_1", "M2_2", "M2_0"], pairAxis: ["M2_1", "M2_2"], tailSide: "bottom" },
      { kind: "current-mirror", members: ["M1_3", "M1_4"] },
      { kind: "current-mirror", members: ["M2_3", "M2_4"] },
    ],
  },
}, (() => {
  const lines = ["* Four-channel matched differential input bank", MODELS];
  lines.push("V1 VDD 0 5", "V2 inp 0 2.5", "V3 inn 0 2.5", "V4 vbias 0 1.0");
  for (let ch = 1; ch <= 4; ch++) {
    lines.push(
      `M${ch}_0 tail${ch} vbias 0 0 nch w=60u l=1u`,
      `M${ch}_1 d1_${ch} inp tail${ch} 0 nch w=60u l=1u`,
      `M${ch}_2 d2_${ch} inn tail${ch} 0 nch w=60u l=1u`,
      `M${ch}_3 d1_${ch} d1_${ch} VDD VDD pch w=40u l=1u`,
      `M${ch}_4 d2_${ch} d1_${ch} VDD VDD pch w=40u l=1u`,
      `R${ch}out d2_${ch} 0 100k`,
    );
  }
  lines.push("Mb vbias vbias 0 0 nch w=40u l=1u", "Rref VDD vbias 25k");
  lines.push(".op", ".end");
  return lines;
})());

// p28: PMOS input pair with six-output cascode NMOS mirror bank.
add({
  id: "p28-cascode-mirror-bank6",
  title: "PMOS input pair with six-output cascode mirror bank",
  category: "current-mirror",
  description: "PMOS differential input stage with NMOS active load and six cascode NMOS current-mirror output branches.",
  expected: {
    domains: ["main"], rails: { top: ["VDD"], bottom: ["0"] },
    structures: [
      { kind: "differential-pair", members: ["M1", "M2", "M0"], pairAxis: ["M1", "M2"], tailSide: "top" },
      { kind: "current-mirror", members: ["M3", "M4"] },
    ],
  },
}, (() => {
  const lines = ["* PMOS input pair with six-output cascode mirror bank", MODELS];
  lines.push("V1 VDD 0 5", "V2 inp 0 3.5", "V3 inn 0 3.5", "V4 vbiasp 0 4.0", "V5 vbiasn 0 1.0", "V6 vcas 0 2.0");
  lines.push(
    "M0 tail vbiasp VDD VDD pch w=80u l=1u",
    "M1 d1 inp tail VDD pch w=80u l=1u",
    "M2 d2 inn tail VDD pch w=80u l=1u",
    "M3 d1 d1 0 0 nch w=40u l=1u",
    "M4 d2 d1 0 0 nch w=40u l=1u",
    "Mb srcb vbiasn 0 0 nch w=40u l=1u",
    "Mbc refc vcas srcb 0 nch w=40u l=1u",
    "Rref VDD refc 20k",
  );
  for (let i = 0; i < 6; i++) {
    lines.push(
      `Mca${i} src${i} vbiasn 0 0 nch w=40u l=1u`,
      `Mcb${i} o${i} vcas src${i} 0 nch w=40u l=1u`,
      `Ro${i} VDD o${i} 30k`,
    );
  }
  lines.push(".op", ".end");
  return lines;
})());

writeFileSync(path.join(here, "fixtures.json"), JSON.stringify({
  suite: "supply-layout-v2-fixtures",
  description: "Open synthetic fixtures generated deterministically; covers Gate 6 matrix including parallel growth, structural analog cases, supplies and large circuits.",
  holdout: ["p15-folded-cascode-ota", "p23-large-ota-bias-mirror-60"],
  circuits: fixtures,
}, null, 2) + "\n", "utf8");
console.log(`Wrote ${fixtures.length} fixtures to ${fixturesDir}`);
