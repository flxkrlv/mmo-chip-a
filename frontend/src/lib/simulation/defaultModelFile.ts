/**
 * Default custom model text shared by Spice Sim and Analog Netlist.
 *
 * Both pages resolve the DC operating-point layout context from the same
 * model/directive state, so the default must not drift between them.
 */
export const DEFAULT_MODEL_FILE = `* ── Custom Models ──
* .MODEL myNPN NPN (BF=200 IS=1e-16 VAF=50)
`;
