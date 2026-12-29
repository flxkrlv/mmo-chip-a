/**
 * setup.ts — name-based suggestions for DC Setup terminals.
 *
 * Suggestions are hints only: they never include numeric supply/bias values
 * and are always marked `confirmed: false`. The UI must require explicit user
 * confirmation before treating an excitation as an electrical condition.
 */

import type { TerminalExcitationKind } from "./types";

export interface TerminalSuggestion {
  terminal: string;
  kind: TerminalExcitationKind;
  label: string;
  reason: string;
  /** Always false — a suggestion is never a confirmed electrical condition. */
  confirmed: false;
}

const GROUND_RE = /^(?:(?:a|d|p)?(?:gnd|vss|vee)|vgnd|agnd|dgnd|avss|dvss)(?:_?\d+)?$/i;
const POWER_RE = /^(?:(?:a|d|p)?(?:vdd|vcc|vbus)|vddio|vdda|vccd|vin_supply|vsup|vbat)(?:_?\d+)?$/i;
const BIAS_V_RE = /^v(?:bias|b|ref)(?:_?\d+)?$/i;
const BIAS_I_RE = /^i(?:bias|b)(?:_?\d+)?$/i;
const INPUT_RE = /^(?:vin|in|input|vin[np]?|inp|inn)(?:_?\d+)?$/i;
const OUTPUT_RE = /^(?:vout|out|output|outp|outn)(?:_?\d+)?$/i;
const REFERENCE_OUT_RE = /^(?:vref|ref|vbg|bgref|vbg)(?:_?\d+)?$/i;

export function suggestTerminalExcitation(terminal: string): TerminalSuggestion {
  const name = String(terminal ?? "").trim();
  const base = { terminal: name, confirmed: false as const };
  if (GROUND_RE.test(name)) {
    return {
      ...base,
      kind: "reference",
      label: "Reference / Ground",
      reason: "Name looks like a ground rail. Select explicitly to make it the SPICE reference node 0.",
    };
  }
  if (POWER_RE.test(name)) {
    return {
      ...base,
      kind: "dc_voltage",
      label: "DC voltage supply",
      reason: "Name looks like a supply rail. Enter the voltage explicitly — no value is assumed.",
    };
  }
  if (BIAS_V_RE.test(name)) {
    return {
      ...base,
      kind: "dc_voltage",
      label: "Bias voltage",
      reason: "Name looks like a bias node. Enter the bias voltage explicitly — no value is assumed.",
    };
  }
  if (BIAS_I_RE.test(name)) {
    return {
      ...base,
      kind: "dc_current",
      label: "Bias current",
      reason: "Name looks like a bias current terminal. Enter the current explicitly — no value is assumed.",
    };
  }
  if (INPUT_RE.test(name)) {
    return {
      ...base,
      kind: "external",
      label: "External signal input",
      reason: "Name looks like an input. Drive it from a custom testbench or choose an explicit DC excitation.",
    };
  }
  if (REFERENCE_OUT_RE.test(name)) {
    return {
      ...base,
      kind: "high_z",
      label: "High impedance (reference output)",
      reason: "Name looks like a reference/output node; observe it without loading it, unless the DUT requires a source.",
    };
  }
  if (OUTPUT_RE.test(name)) {
    return {
      ...base,
      kind: "high_z",
      label: "High impedance (output)",
      reason: "Name looks like an output; observe it without loading it unless the testbench adds a load.",
    };
  }
  return {
    ...base,
    kind: "high_z",
    label: "High impedance / unconnected",
    reason: "No name-based rule matched; choose the excitation explicitly.",
  };
}

export function suggestTerminalExcitations(terminals: string[]): TerminalSuggestion[] {
  return terminals.map((terminal) => suggestTerminalExcitation(terminal));
}
