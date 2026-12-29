/**
 * dcSetupState.ts — pure state updates for the DC Setup GUI.
 *
 * The DC Setup GUI never writes into the SPICE testbench text editor and the
 * editor never writes back into DC Setup. All helpers return new config
 * objects (no mutation) and keep mode switches lossless.
 */

import type {
  DcSetupConfig,
  DcSetupMode,
  TerminalExcitation,
  TerminalExcitationKind,
} from "./types";

export const EXCITATION_KINDS: TerminalExcitationKind[] = [
  "reference",
  "dc_voltage",
  "dc_current",
  "high_z",
  "external",
];

function terminalKey(terminal: string): string {
  return String(terminal ?? "").trim().toLowerCase();
}

export function findTerminalExcitation(
  config: DcSetupConfig,
  terminal: string,
): TerminalExcitation | undefined {
  const key = terminalKey(terminal);
  if (!key) return undefined;
  return (config.excitations ?? []).find((e) => terminalKey(e.terminal) === key);
}

function replaceExcitation(
  config: DcSetupConfig,
  terminal: string,
  next: TerminalExcitation | null,
): DcSetupConfig {
  const key = terminalKey(terminal);
  const rest = (config.excitations ?? []).filter((e) => terminalKey(e.terminal) !== key);
  const excitations = next ? [...rest, { ...next, terminal: String(terminal).trim() }] : rest;
  return { ...config, excitations };
}

function hasValue(kind: TerminalExcitationKind): boolean {
  return kind === "dc_voltage" || kind === "dc_current";
}

/**
 * Change a terminal's excitation kind. Changing the kind clears a stale value
 * when the new kind has no value; selecting a reference demotes any previous
 * reference to high impedance so the deck never gets conflicting reference
 * sources. Applying a suggestion uses this with the suggested kind only and
 * never fills a voltage/current.
 */
export function setTerminalKind(
  config: DcSetupConfig,
  terminal: string,
  kind: TerminalExcitationKind,
): DcSetupConfig {
  const name = String(terminal ?? "").trim();
  if (!name) return config;
  const key = terminalKey(name);
  const previous = findTerminalExcitation(config, name);

  let nextConfig: DcSetupConfig = config;
  if (kind === "reference") {
    const demoted: TerminalExcitation[] = (config.excitations ?? []).map((e) => {
      if (terminalKey(e.terminal) === key) return e;
      if (e.kind !== "reference") return e;
      return { terminal: e.terminal, kind: "high_z" as const };
    });
    nextConfig = { ...config, excitations: demoted };
  }

  const updated: TerminalExcitation = { terminal: name, kind };
  if (hasValue(kind)) {
    if (previous && previous.kind === kind && previous.value !== undefined) updated.value = previous.value;
    if (previous?.referenceNode) updated.referenceNode = previous.referenceNode;
  }
  return replaceExcitation(nextConfig, name, updated);
}

/** Set or clear a finite numeric voltage/current value. */
export function setTerminalValue(
  config: DcSetupConfig,
  terminal: string,
  value: number | undefined,
): DcSetupConfig {
  const name = String(terminal ?? "").trim();
  if (!name) return config;
  const previous = findTerminalExcitation(config, name);
  const kind = previous?.kind ?? "dc_voltage";
  if (!hasValue(kind)) return config;
  const updated: TerminalExcitation = { terminal: name, kind };
  if (value !== undefined && Number.isFinite(value)) updated.value = value;
  if (previous?.referenceNode) updated.referenceNode = previous.referenceNode;
  return replaceExcitation(config, name, updated);
}

/** Set or clear the optional second source node (defaults to reference / 0). */
export function setTerminalReferenceNode(
  config: DcSetupConfig,
  terminal: string,
  referenceNode: string | undefined,
): DcSetupConfig {
  const name = String(terminal ?? "").trim();
  if (!name) return config;
  const previous = findTerminalExcitation(config, name);
  if (!previous) return config;
  const trimmed = String(referenceNode ?? "").trim();
  const updated: TerminalExcitation = { ...previous };
  if (trimmed) updated.referenceNode = trimmed;
  else delete updated.referenceNode;
  return replaceExcitation(config, name, updated);
}

/** Remove a terminal's excitation entirely (shown as "Not configured"). */
export function clearTerminalExcitation(config: DcSetupConfig, terminal: string): DcSetupConfig {
  return replaceExcitation(config, terminal, null);
}

/** Apply a name-based suggestion as an unconfirmed kind only (never a value). */
export function applyTerminalSuggestion(
  config: DcSetupConfig,
  terminal: string,
  kind: TerminalExcitationKind,
): DcSetupConfig {
  return setTerminalKind(config, terminal, kind);
}

export function setSimulationTemperature(
  config: DcSetupConfig,
  temperature: number | undefined,
): DcSetupConfig {
  const next: DcSetupConfig = { ...config };
  if (temperature !== undefined && Number.isFinite(temperature)) next.temperature = temperature;
  else delete next.temperature;
  return next;
}

/**
 * Switch between DC Setup and Custom testbench without touching excitations,
 * temperature, custom reference or the editor text.
 */
export function switchDcSetupMode(config: DcSetupConfig, mode: DcSetupMode): DcSetupConfig {
  if (config.mode === mode) return config;
  return { ...config, mode };
}

/** Set (or clear) the optional custom testbench reference terminal. */
export function setCustomReferenceTerminal(
  config: DcSetupConfig,
  terminal: string | undefined,
): DcSetupConfig {
  const next: DcSetupConfig = { ...config };
  const trimmed = String(terminal ?? "").trim();
  if (trimmed) next.customReferenceTerminal = trimmed;
  else delete next.customReferenceTerminal;
  return next;
}

/** One-line DC excitation summary for layout settings / diagnostics. */
export function summarizeDcExcitation(config: DcSetupConfig): string {
  const parts: string[] = [];
  for (const e of config.excitations ?? []) {
    const t = String(e.terminal ?? "").trim();
    if (!t) continue;
    if (e.kind === "dc_voltage" && e.value !== undefined) parts.push(`${t} = ${formatCompactNumber(e.value)} V`);
    else if (e.kind === "dc_current" && e.value !== undefined) parts.push(`${t} = ${formatCompactNumber(e.value)} A`);
    else if (e.kind === "reference") parts.push(`${t} = 0 V (ref)`);
  }
  return parts.join(", ");
}

function formatCompactNumber(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  if (value === 0) return "0";
  return Number(value.toPrecision(5)).toString();
}

/** Validate the row budget custom input: positive integer only. */
export function parsePositiveInteger(text: string): number | null {
  const trimmed = String(text ?? "").trim();
  if (!/^[0-9]+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  if (!Number.isSafeInteger(n) || n < 1) return null;
  return n;
}
