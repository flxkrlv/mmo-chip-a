/**
 * deck.ts — derived simulation deck for DC operating point acquisition.
 *
 * The source extracted netlist and the user's testbench are never mutated.
 * A separate derived deck is composed for `.op`:
 *   - generated DC sources for DC Setup mode, or the composed custom testbench;
 *   - conflicting analyses, `.save`/`.print`/`.plot`/`.measure`/`.step` and
 *     `.control` blocks are stripped from the derived copy only;
 *   - the selected reference terminal is rewired to SPICE node `0` in the
 *     derived copy when needed;
 *   - exactly one `.op` is inserted before `.end`.
 */

import {
  optionById,
  optionForCard,
  modelNameOfCard,
  extractModelCards,
  mergeModelCards,
  composeSimulationNetlist,
  type SpiceModelSelection,
} from "shared/spiceModels";
import { DEFAULT_MODEL_CARDS } from "shared/spiceNetlist";
import type {
  ControlBlockDiagnostics,
  DcSetupConfig,
  DeckDiagnostics,
  DiagnosticMessage,
  ModelCardDiagnostic,
  ModelValidationResult,
  OperatingPointScope,
  TerminalExcitation,
} from "./types";
import { canonicalNetKey, sanitizeSpiceNetName } from "./nodeMapping";

export interface DcSetupValidationResult {
  errors: DiagnosticMessage[];
  warnings: DiagnosticMessage[];
  notes: DiagnosticMessage[];
  referenceTerminal?: string;
  terminals: string[];
}

const SOURCE_KEYWORD_RE = /^(dc|ac|pulse|sin|exp|pwl|sffm|am|laplace|table|noise)$/i;
const NUMBERISH_RE = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?[a-zA-Z]*$/;

function makeMessage(
  code: string,
  severity: DiagnosticMessage["severity"],
  message: string,
  extra: Partial<Pick<DiagnosticMessage, "heuristic" | "detail">> = {},
): DiagnosticMessage {
  return { code, severity, message, ...extra };
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function formatNumber(v: number): string {
  if (Object.is(v, -0) || v === 0) return "0";
  return String(v);
}

function canonicalTerminal(name: string): string {
  return canonicalNetKey(name);
}

function hasWhitespace(token: string): boolean {
  return /\s/.test(token);
}

/** Validate DC Setup excitations and temperature against DUT terminals. */
export function validateDcSetup(config: DcSetupConfig, terminals: string[]): DcSetupValidationResult {
  const errors: DiagnosticMessage[] = [];
  const warnings: DiagnosticMessage[] = [];
  const notes: DiagnosticMessage[] = [];

  const cleanTerminals = terminals
    .map((t) => String(t ?? "").trim())
    .filter((t) => t.length > 0);
  const terminalKeys = new Set(cleanTerminals.map((t) => canonicalTerminal(t)));

  if (config.temperature !== undefined) {
    if (!isFiniteNumber(config.temperature)) {
      errors.push(makeMessage("invalid_temperature", "error", "Simulation temperature must be a finite number."));
    } else if (config.temperature <= -273.15) {
      errors.push(makeMessage("invalid_temperature", "error", "Simulation temperature must be above absolute zero (-273.15 °C)."));
    }
  }

  const excitations = config.excitations ?? [];
  if (config.mode === "dcSetup") {
    if (cleanTerminals.length === 0) {
      errors.push(makeMessage("no_terminals", "error", "No DUT terminals are available to configure DC excitation."));
    }
  }

  const seenTerminals = new Map<string, TerminalExcitation>();
  let referenceCount = 0;
  let referenceTerminal: string | undefined;

  for (const excitation of excitations) {
    const terminal = String(excitation?.terminal ?? "").trim();
    if (!terminal) {
      errors.push(makeMessage("invalid_terminal", "error", "Terminal excitation is missing a terminal name."));
      continue;
    }
    if (hasWhitespace(terminal)) {
      errors.push(makeMessage("invalid_terminal", "error", `Terminal "${terminal}" contains whitespace and is not a valid SPICE node name.`));
    }
    const key = canonicalTerminal(terminal);
    if (seenTerminals.has(key)) {
      errors.push(makeMessage("duplicate_terminal", "error", `Terminal "${terminal}" is configured more than once.`));
    } else {
      seenTerminals.set(key, excitation);
    }
    if (config.mode === "dcSetup" && cleanTerminals.length > 0 && !terminalKeys.has(key)) {
      errors.push(makeMessage("unknown_terminal", "error", `Terminal "${terminal}" is not a terminal of the selected DUT.`));
    }

    switch (excitation.kind) {
      case "reference":
        referenceCount += 1;
        if (referenceCount === 1) referenceTerminal = terminal;
        break;
      case "dc_voltage":
      case "dc_current": {
        if (!isFiniteNumber(excitation.value)) {
          errors.push(makeMessage(
            "invalid_excitation_value",
            "error",
            `${excitation.kind === "dc_voltage" ? "DC voltage" : "DC current"} for terminal "${terminal}" must be a finite number.`,
          ));
        }
        if (excitation.referenceNode !== undefined) {
          const refNode = String(excitation.referenceNode).trim();
          if (!refNode || hasWhitespace(refNode)) {
            errors.push(makeMessage("invalid_reference_node", "error", `Second source node for "${terminal}" is not a valid SPICE node name.`));
          } else if (canonicalTerminal(refNode) === key) {
            errors.push(makeMessage("source_short", "error", `Source for "${terminal}" cannot connect a terminal to itself.`));
          }
        }
        break;
      }
      case "high_z":
        notes.push(makeMessage("high_z_terminal", "info", `Terminal "${terminal}" is high impedance (no generated source).`));
        break;
      case "external":
        (config.mode === "customTestbench" ? notes : warnings).push(makeMessage(
          "external_terminal",
          config.mode === "customTestbench" ? "info" : "warning",
          `Terminal "${terminal}" is external: DC Setup does not generate a source for it. Use a custom testbench if it must be driven externally.`,
        ));
        break;
      default:
        errors.push(makeMessage("invalid_excitation_kind", "error", `Unknown excitation kind "${String((excitation as TerminalExcitation).kind)}" for terminal "${terminal}".`));
        break;
    }
  }

  if (config.mode === "dcSetup") {
    if (referenceCount === 0) {
      errors.push(makeMessage("reference_required", "error", "DC excitation required: select exactly one reference (ground) terminal."));
    } else if (referenceCount > 1) {
      errors.push(makeMessage("multiple_references", "error", "Only one reference (ground) terminal can be selected."));
    }
    for (const terminal of cleanTerminals) {
      if (!seenTerminals.has(canonicalTerminal(terminal))) {
        warnings.push(makeMessage(
          "unconfigured_terminal",
          "warning",
          `Terminal "${terminal}" has no excitation and stays high impedance.`,
        ));
      }
    }
  } else if (referenceCount > 1) {
    warnings.push(makeMessage("multiple_references", "warning", "Multiple reference terminals were configured; the first one is used for the derived deck."));
  }

  return {
    errors,
    warnings,
    notes,
    ...(referenceTerminal ? { referenceTerminal } : {}),
    terminals: cleanTerminals,
  };
}

function existingInstanceNames(text: string): Set<string> {
  const names = new Set<string>();
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("*") || line.startsWith(".") || line.startsWith("+")) continue;
    const m = /^([A-Za-z][^\s=()]*)/.exec(line);
    if (m) names.add(m[1].toLowerCase());
  }
  return names;
}

function uniqueSourceName(prefix: string, terminal: string, used: Set<string>): string {
  const base = `${prefix}_op_${sanitizeSpiceNetName(terminal)}`;
  let candidate = base;
  let i = 2;
  while (used.has(candidate.toLowerCase())) {
    candidate = `${base}_${i}`;
    i += 1;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

/**
 * Generated SPICE sources for a DC Setup configuration (preview / deck).
 * `referenceTerminal` is rewired to node `0`; every other source defaults its
 * second node to `0` unless the user chose another reference node.
 */
export function generateDcSources(
  config: DcSetupConfig,
  terminals: string[] = [],
  existingNames: Iterable<string> = [],
): {
  sources: string[];
  errors: DiagnosticMessage[];
  warnings: DiagnosticMessage[];
  notes: DiagnosticMessage[];
  referenceTerminal?: string;
} {
  const validation = validateDcSetup(config, terminals);
  const used = new Set<string>();
  for (const name of existingNames) used.add(String(name).toLowerCase());
  const refKey = validation.referenceTerminal ? canonicalTerminal(validation.referenceTerminal) : undefined;
  const sources: string[] = [];
  const seenTerminals = new Set<string>();

  for (const excitation of config.excitations ?? []) {
    if (excitation.kind !== "dc_voltage" && excitation.kind !== "dc_current") continue;
    const terminal = String(excitation.terminal ?? "").trim();
    if (!terminal || !isFiniteNumber(excitation.value)) continue;
    if (hasWhitespace(terminal)) continue;
    const terminalKey = canonicalTerminal(terminal);
    if (seenTerminals.has(terminalKey)) continue;
    seenTerminals.add(terminalKey);
    const second = excitation.referenceNode !== undefined && String(excitation.referenceNode).trim()
      ? (refKey && canonicalTerminal(String(excitation.referenceNode)) === refKey
        ? "0"
        : String(excitation.referenceNode).trim())
      : "0";
    if (canonicalTerminal(second) === canonicalTerminal(terminal)) continue;
    const prefix = excitation.kind === "dc_voltage" ? "V" : "I";
    const name = uniqueSourceName(prefix, terminal, used);
    sources.push(`${name} ${terminal} ${second} DC ${formatNumber(excitation.value)}`);
  }

  return {
    sources,
    errors: validation.errors,
    warnings: validation.warnings,
    notes: validation.notes,
    ...(validation.referenceTerminal ? { referenceTerminal: validation.referenceTerminal } : {}),
  };
}

/** Extract terminal names from a DUT netlist (subcircuit ports or flat nets). */
export interface DutTerminalDiscovery {
  terminals: string[];
  subcircuitName?: string;
  source: "subcircuit" | "flat";
}

export function discoverDutTerminals(
  dutNetlist: string,
  scope?: Pick<OperatingPointScope, "kind" | "name">,
): DutTerminalDiscovery {
  const text = String(dutNetlist ?? "");
  const lines = text.split(/\r?\n/);
  const subckts: Array<{ name: string; ports: string[] }> = [];
  for (const raw of lines) {
    const trimmed = raw.trim();
    const m = /^\.subckt\s+(\S+)\s*(.*)$/i.exec(trimmed);
    if (!m) continue;
    const portText = String(m[2] ?? "").replace(/[()]/g, " ");
    const ports: string[] = [];
    for (const token of portText.split(/\s+/)) {
      if (!token) continue;
      // `.subckt name ports params: a=1 b=2` — everything after `params:`
      // is parameters, not terminals.
      if (/^params:?$/i.test(token)) break;
      if (token.includes("=")) continue;
      ports.push(token.trim());
    }
    subckts.push({ name: m[1], ports });
  }
  if (subckts.length > 0) {
    const wanted = scope?.name ? scope.name.trim().toLowerCase() : "";
    const match = (wanted ? subckts.find((s) => s.name.toLowerCase() === wanted) : undefined)
      ?? subckts[0];
    const seen = new Set<string>();
    const ports: string[] = [];
    for (const port of match.ports) {
      const key = canonicalTerminal(port);
      if (!key || key === "0" || seen.has(key)) continue;
      seen.add(key);
      ports.push(port);
    }
    return { terminals: ports, subcircuitName: match.name, source: "subcircuit" };
  }

  // Flat DUT: collect net tokens from device lines in first-appearance order.
  const terminals: string[] = [];
  const seen = new Set<string>();
  const add = (token: string) => {
    const t = token.trim();
    if (!t || t.includes("=") || t.startsWith("(") || SOURCE_KEYWORD_RE.test(t) || NUMBERISH_RE.test(t)) return;
    const key = canonicalTerminal(t);
    if (!key || key === "0" || seen.has(key)) return;
    seen.add(key);
    terminals.push(t);
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("*") || line.startsWith(".") || line.startsWith("+")) continue;
    const tokens = line.split(/\s+/);
    const letter = tokens[0].charAt(0).toLowerCase();
    if (letter === "v" || letter === "i") {
      add(tokens[1] ?? "");
      add(tokens[2] ?? "");
      continue;
    }
    const limited = tokens.slice(1);
    const firstParam = limited.findIndex((t) => t.includes("=") || t.startsWith("(") || SOURCE_KEYWORD_RE.test(t) || NUMBERISH_RE.test(t));
    const stop = firstParam === -1 ? limited.length : firstParam;
    const nodeTokens = limited.slice(0, stop);
    let nodeCount = nodeTokens.length;
    if (letter === "x") nodeCount = Math.max(0, nodeTokens.length - 1);
    else if (letter === "r" || letter === "c" || letter === "l" || letter === "d") nodeCount = Math.min(2, nodeTokens.length);
    else if (letter === "q" || letter === "m") nodeCount = Math.max(0, nodeTokens.length - 1);
    else if (letter === "j") nodeCount = Math.min(3, nodeTokens.length);
    for (const token of nodeTokens.slice(0, nodeCount)) add(token);
  }
  return { terminals, source: "flat" };
}

// ── control blocks & post processing ─────────────────────────────

const SAFE_CONTROL_COMMAND_RE = /^(run|op|print|plot|save|write|wrdata|meas|measure|quit|exit|destroy|echo|display|show|status|version|help|set)\b/i;
const UNSAFE_SET_RE = /^set\s+(temp|temperature|tnom)\b/i;

function isUnsafeControlCommand(command: string): boolean {
  const trimmed = command.trim();
  if (!trimmed) return false;
  if (UNSAFE_SET_RE.test(trimmed)) return true;
  return !SAFE_CONTROL_COMMAND_RE.test(trimmed);
}

const STRIP_DIRECTIVE_RE = /^\.(dc|tran|ac|op|noise|tf|pz|sens|four|disto|step|save|print|plot|probe|meas|measure)\b/i;

interface RewireResult {
  lines: string[];
  messages: DiagnosticMessage[];
  strippedDirectives: string[];
}

function rewriteTopLevelTokens(
  tokens: string[],
  indices: number[],
  refKey: string,
): { tokens: string[]; changed: boolean } {
  let changed = false;
  const out = [...tokens];
  for (const idx of indices) {
    if (idx <= 0 || idx >= out.length) continue;
    const token = out[idx];
    if (!token) continue;
    if (canonicalNetKey(token) === refKey) {
      out[idx] = "0";
      changed = true;
    }
  }
  return { tokens: out, changed };
}

function nodeIndicesForLine(tokens: string[]): number[] {
  const letter = tokens[0]?.charAt(0).toLowerCase() ?? "";
  if (!letter) return [];
  if (letter === "v" || letter === "i" || letter === "r" || letter === "c" || letter === "l" || letter === "d") {
    return [1, 2].filter((i) => i < tokens.length);
  }
  if (letter === "q" || letter === "m" || letter === "j") {
    const firstParam = tokens.findIndex((t, i) => i > 0 && t.includes("="));
    const end = firstParam === -1 ? tokens.length : firstParam;
    const modelIdx = end - 1;
    const indices: number[] = [];
    for (let i = 1; i < modelIdx; i += 1) indices.push(i);
    return indices;
  }
  if (letter === "x") {
    const firstParam = tokens.findIndex((t, i) => i > 0 && t.includes("="));
    const end = firstParam === -1 ? tokens.length : firstParam;
    const subcktIdx = end - 1;
    const indices: number[] = [];
    for (let i = 1; i < subcktIdx; i += 1) indices.push(i);
    return indices;
  }
  // Generic device: leading connection tokens until a parameter/value.
  const indices: number[] = [];
  for (let i = 1; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (!t || t.includes("=") || t.startsWith("(") || SOURCE_KEYWORD_RE.test(t) || NUMBERISH_RE.test(t)) break;
    indices.push(i);
  }
  return indices;
}

function rewireReferenceToZero(lines: string[], referenceTerminal: string | undefined): RewireResult {
  const messages: DiagnosticMessage[] = [];
  const stripped: string[] = [];
  const refKey = referenceTerminal ? canonicalNetKey(referenceTerminal) : "";
  if (!refKey || refKey === "0") return { lines, messages, strippedDirectives: stripped };

  const out: string[] = [];
  let inSubckt = false;
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) { out.push(raw); continue; }
    if (trimmed.startsWith("*")) { out.push(raw); continue; }

    if (/^\.global\b/i.test(trimmed)) {
      const tokens = trimmed.split(/\s+/);
      const kept = tokens.slice(1).filter((t) => canonicalNetKey(t) !== refKey);
      stripped.push(trimmed);
      if (kept.length === 0) {
        messages.push(makeMessage(
          "global_reference_removed",
          "info",
          `Removed reference node "${referenceTerminal}" from .global in the derived deck.`,
        ));
      } else {
        out.push(`.global ${kept.join(" ")}`);
        messages.push(makeMessage(
          "global_reference_removed",
          "info",
          `Removed reference node "${referenceTerminal}" from .global in the derived deck.`,
        ));
      }
      continue;
    }
    if (/^\.subckt\b/i.test(trimmed)) {
      inSubckt = true;
      out.push(raw);
      continue;
    }
    if (/^\.ends\b/i.test(trimmed)) {
      inSubckt = false;
      out.push(raw);
      continue;
    }
    if (inSubckt) { out.push(raw); continue; }
    if (trimmed.startsWith(".")) { out.push(raw); continue; }

    const tokens = trimmed.split(/\s+/);
    const indices = nodeIndicesForLine(tokens);
    const { tokens: rewritten, changed } = rewriteTopLevelTokens(tokens, indices, refKey);
    if (!changed) { out.push(raw); continue; }

    const first = rewritten[0]?.charAt(0).toLowerCase() ?? "";
    const a = rewritten[1];
    const b = rewritten[2];
    if (["v", "i", "r", "c", "l", "d"].includes(first) && a === "0" && b === "0") {
      const reason = first === "v" || first === "i"
        ? `Removed conflicting source ${rewritten[0]} that would connect reference net "${referenceTerminal}" to node 0.`
        : `Removed shorted device ${rewritten[0]} connected between reference net "${referenceTerminal}" and node 0.`;
      stripped.push(trimmed);
      messages.push(makeMessage("redundant_reference_connection", "warning", reason));
      continue;
    }
    out.push(rewritten.join(" "));
  }
  return { lines: out, messages, strippedDirectives: stripped };
}

interface PostProcessOptions {
  referenceTerminal?: string;
  temperature?: number;
}

interface PostProcessResult {
  deck: string;
  strippedDirectives: string[];
  controlBlocks: ControlBlockDiagnostics;
  insertedOp: boolean;
  generatedTemp?: string;
  messages: DiagnosticMessage[];
}

export function postProcessDerivedDeck(netlist: string, options: PostProcessOptions = {}): PostProcessResult {
  const lines = String(netlist ?? "").split(/\r?\n/);
  const messages: DiagnosticMessage[] = [];
  const strippedDirectives: string[] = [];
  const controlCommands: string[] = [];
  const controlWarnings: string[] = [];
  let controlCount = 0;
  let controlComplex = false;
  let inControl = false;
  let inSubckt = false;
  let skipContinuation = false;
  const generatedTemp = options.temperature !== undefined
    ? `.temp ${formatNumber(options.temperature)}`
    : undefined;
  const out: string[] = [];

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (skipContinuation) {
      if (trimmed.startsWith("+")) continue;
      skipContinuation = false;
    }

    if (!inControl && /^\.control\b/i.test(trimmed)) {
      inControl = true;
      controlCount += 1;
      continue;
    }
    if (inControl) {
      if (/^\.endc\b/i.test(trimmed)) { inControl = false; continue; }
      if (trimmed && !trimmed.startsWith("*")) {
        controlCommands.push(trimmed);
        if (isUnsafeControlCommand(trimmed)) controlComplex = true;
      }
      continue;
    }

    if (/^\.subckt\b/i.test(trimmed)) { inSubckt = true; out.push(raw); continue; }
    if (/^\.ends\b/i.test(trimmed)) { inSubckt = false; out.push(raw); continue; }

    if (STRIP_DIRECTIVE_RE.test(trimmed)) {
      strippedDirectives.push(trimmed);
      skipContinuation = true;
      continue;
    }
    if (generatedTemp !== undefined && /^\.temp\b/i.test(trimmed)) {
      strippedDirectives.push(trimmed);
      skipContinuation = true;
      continue;
    }
    if (/^\s*\.end\s*$/i.test(trimmed)) {
      // Re-emitted once at the very end, after the inserted `.op`.
      skipContinuation = true;
      continue;
    }
    out.push(raw);
  }

  if (inControl) {
    controlComplex = true;
    controlWarnings.push("Unterminated .control block was removed from the derived deck.");
  }

  const rewired = rewireReferenceToZero(out, options.referenceTerminal);
  strippedDirectives.push(...rewired.strippedDirectives);
  messages.push(...rewired.messages);

  // Ensure a comment title line: SPICE treats the first line as the title.
  const finalLines = [...rewired.lines];
  const firstNonEmpty = finalLines.find((l) => l.trim().length > 0);
  if (firstNonEmpty && !firstNonEmpty.trim().startsWith("*")) {
    finalLines.unshift("* DC operating point derived deck");
  }
  // Trim trailing blank lines before appending generated directives.
  while (finalLines.length > 0 && finalLines[finalLines.length - 1].trim() === "") finalLines.pop();
  if (generatedTemp !== undefined) finalLines.push(generatedTemp);
  finalLines.push(".op");
  finalLines.push(".end");
  finalLines.push("");

  if (controlCount > 0) {
    messages.push(makeMessage(
      "control_blocks_removed",
      "warning",
      `Removed ${controlCount} .control block(s) from the derived .op deck.`,
      { detail: controlCommands.slice(0, 20).join("\n") || undefined },
    ));
  }
  if (controlComplex) {
    const text = "The testbench contains control logic that cannot be safely converted to a separate .op deck. Configure DC conditions explicitly with DC Setup.";
    controlWarnings.push(text);
    messages.push(makeMessage("complex_control_block", "error", text));
  }
  if (strippedDirectives.length > 0) {
    messages.push(makeMessage(
      "directives_stripped",
      "info",
      `Removed ${strippedDirectives.length} conflicting directive(s) from the derived .op deck.`,
      { detail: strippedDirectives.slice(0, 20).join("\n") || undefined },
    ));
  }

  return {
    deck: finalLines.join("\n"),
    strippedDirectives,
    controlBlocks: {
      count: controlCount,
      complex: controlComplex,
      commands: controlCommands,
      warnings: controlWarnings,
    },
    insertedOp: true,
    ...(generatedTemp ? { generatedTemp } : {}),
    messages,
  };
}

// ── models ───────────────────────────────────────────────────────

function isGenericModelCard(_name: string, card: string): boolean {
  const normalized = card.trim().replace(/\s+/g, " ").toLowerCase();
  const defaultCards = Object.values(DEFAULT_MODEL_CARDS).map((c) => c.trim().replace(/\s+/g, " ").toLowerCase());
  if (defaultCards.includes(normalized)) return true;
  if (optionForCard(card)) return true;
  return false;
}

function malformedModelParameters(card: string): string[] {
  // Drop the `.model <name> <type>` header, then inspect `key=value` pairs.
  const body = card.trim().replace(/^\.model\s+\S+\s+\S+\s*/i, "").replace(/^\((.*)\)\s*$/s, "$1");
  const malformed: string[] = [];
  const re = /([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([^\s()]+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(body)) !== null) {
    const key = match[1];
    const value = match[2];
    if (!value) continue;
    // Quoted strings, brace expressions and parenthesised expressions are
    // deliberately left to the simulator; plain values must be numeric.
    if (/^[{"']/.test(value) || value.includes("{")) continue;
    if (NUMBERISH_RE.test(value)) continue;
    malformed.push(`${key}=${value}`);
  }
  return malformed;
}

function referencedModelsInText(text: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("*") || line.startsWith(".") || line.startsWith("+")) continue;
    const tokens = line.split(/\s+/);
    const letter = tokens[0]?.charAt(0).toLowerCase() ?? "";
    if (!["m", "q", "d", "j"].includes(letter)) continue;
    let modelIdx = -1;
    if (letter === "d") modelIdx = 3;
    else if (letter === "j") modelIdx = 4;
    else if (letter === "m") modelIdx = 5;
    else if (letter === "q") {
      const firstParam = tokens.findIndex((t, i) => i > 0 && t.includes("="));
      const end = firstParam === -1 ? tokens.length : firstParam;
      modelIdx = end - 1;
    }
    if (modelIdx < 3 || modelIdx >= tokens.length) continue;
    const rawModel = tokens[modelIdx];
    if (!rawModel || rawModel.includes("=") || NUMBERISH_RE.test(rawModel)) continue;
    const key = rawModel.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      found.push(rawModel);
    }
  }
  return found;
}

export interface ModelValidationInput {
  /** DUT netlist (subcircuit/flat), used to classify extracted cards. */
  dutNetlist?: string;
  /** Text whose device lines reference models (usually the derived or composed deck). */
  deviceText?: string;
  /** Additional text containing `.model` cards (e.g. the derived deck). */
  modelText?: string;
  selection?: SpiceModelSelection;
  customModels?: string;
}

export function validateModels(input: ModelValidationInput = {}): ModelValidationResult {
  const dutNetlist = input.dutNetlist ?? "";
  const customModels = input.customModels ?? "";
  const selection = input.selection ?? {};
  const ownCards = extractModelCards(dutNetlist);
  const customCards = extractModelCards(customModels);
  const selectedCards: Record<string, string> = {};
  for (const optionId of Object.values(selection)) {
    if (!optionId) continue;
    const option = optionById(optionId);
    if (!option) continue;
    const name = modelNameOfCard(option.card);
    if (name) selectedCards[name] = option.card;
  }
  const deckCards = extractModelCards(input.modelText ?? "");
  const allCards = mergeModelCards(
    mergeModelCards(ownCards, selectedCards),
    mergeModelCards(customCards, deckCards),
  );

  const models: ModelCardDiagnostic[] = [];
  const modelErrors: string[] = [];
  for (const name of Object.keys(allCards).sort()) {
    const card = allCards[name];
    let source: ModelCardDiagnostic["source"] = "unknown";
    if (customCards[name]) source = "custom";
    else if (selectedCards[name] || optionForCard(card)) source = "library";
    else if (ownCards[name]) source = "extracted";
    const generic = isGenericModelCard(name, card);
    const diagnostic: ModelCardDiagnostic = { name, card, source, generic };
    if (generic) {
      diagnostic.warning = "Generic model — the simulated operating point may differ substantially from the real device.";
    }
    const malformed = malformedModelParameters(card);
    if (malformed.length > 0) {
      diagnostic.warning = `Malformed model parameter value(s): ${malformed.join(", ")}.`;
      modelErrors.push(`Model card "${name}" has malformed parameter value(s): ${malformed.join(", ")}.`);
    }
    models.push(diagnostic);
  }

  const required = referencedModelsInText(
    `${dutNetlist}\n${input.deviceText ?? ""}`,
  );
  const defined = new Set(Object.keys(allCards).map((k) => k.toLowerCase()));
  const missingModels = required.filter((m) => !defined.has(m.toLowerCase()));
  const warnings: string[] = [];
  const errors: string[] = [];
  const genericNames = models.filter((m) => m.generic).map((m) => m.name);
  if (genericNames.length > 0) {
    warnings.push(
      `Generic model card(s) used (${genericNames.join(", ")}). Simulated operating point may differ substantially from the real device.`,
    );
  }
  if (missingModels.length > 0) {
    errors.push(`Model(s) referenced by devices but not defined: ${missingModels.join(", ")}.`);
  }
  errors.push(...modelErrors);

  return {
    models,
    missingModels,
    requiredModels: required,
    hasGenericModels: genericNames.length > 0,
    warnings,
    errors,
  };
}

// ── public deck build ────────────────────────────────────────────

export interface DeckBuildInput {
  scope: OperatingPointScope;
  /** DUT netlist in ngspice syntax (subcircuit block or flat device list). */
  dutNetlist: string;
  dutName?: string;
  dutLabel?: string;
  /** Terminal names exposed by the DUT (needed for DC Setup mode). */
  terminals: string[];
  config: DcSetupConfig;
  /** Required for customTestbench mode: already composed simulation netlist. */
  composedNetlist?: string;
  selection?: SpiceModelSelection;
  customModels?: string;
}

export interface DeckBuildResult {
  deck: string;
  valid: boolean;
  diagnostics: DeckDiagnostics;
  messages: DiagnosticMessage[];
  errors: DiagnosticMessage[];
  warnings: DiagnosticMessage[];
  generatedSources: string[];
  referenceTerminal?: string;
}

/**
 * Build a derived `.op` deck. Never modifies the source DUT or custom
 * testbench strings. Returns diagnostics and validation errors even when the
 * deck is invalid so the UI can preview what was attempted.
 */
export function buildDerivedOpDeck(input: DeckBuildInput): DeckBuildResult {
  const config = input.config;
  const messages: DiagnosticMessage[] = [];
  const errors: DiagnosticMessage[] = [];
  const warnings: DiagnosticMessage[] = [];
  let generatedSources: string[] = [];
  let referenceTerminal: string | undefined;
  let deckSource = "";
  let strippedDirectives: string[] = [];
  let controlBlocks: ControlBlockDiagnostics = { count: 0, complex: false, commands: [], warnings: [] };
  let generatedTemp: string | undefined;

  if (config.mode === "dcSetup") {
    const existing = existingInstanceNames(`${input.dutNetlist}\n${input.customModels ?? ""}`);
    const sourceResult = generateDcSources(config, input.terminals, existing);
    generatedSources = sourceResult.sources;
    referenceTerminal = sourceResult.referenceTerminal;
    errors.push(...sourceResult.errors);
    warnings.push(...sourceResult.warnings);
    messages.push(...sourceResult.notes);

    const tempPrint = input.terminals.length > 0
      ? `.print op ${input.terminals.map((t) => `v(${t})`).join(" ")}`
      : "";
    const directives = [...generatedSources, ...(tempPrint ? [tempPrint] : [])].join("\n");
    deckSource = composeSimulationNetlist({
      dutNetlist: input.dutNetlist,
      directives,
      selection: input.selection,
      customModels: input.customModels,
      dutLabel: input.dutLabel,
      dutName: input.dutName ?? (input.scope.kind === "subcircuit" ? input.scope.name : "chip"),
    });
  } else {
    const composed = String(input.composedNetlist ?? "").trim();
    if (!composed) {
      errors.push(makeMessage("custom_testbench_missing", "error", "Custom testbench is empty; nothing can be simulated."));
    }
    if (config.temperature !== undefined && (!isFiniteNumber(config.temperature) || config.temperature <= -273.15)) {
      errors.push(makeMessage("invalid_temperature", "error", "Simulation temperature must be a finite number above absolute zero."));
    }
    const customRef = String(config.customReferenceTerminal ?? "").trim();
    const refs = (config.excitations ?? []).filter((e) => e.kind === "reference" && String(e.terminal ?? "").trim());
    if (customRef) referenceTerminal = customRef;
    else if (refs.length > 0) referenceTerminal = String(refs[0].terminal).trim();
    if (refs.length > 1) {
      warnings.push(makeMessage("multiple_references", "warning", "Multiple reference terminals configured; the first one is used for the derived deck."));
    }
    if ((config.excitations ?? []).length > 0) {
      messages.push(makeMessage(
        "custom_testbench_excitations_ignored",
        "info",
        "Custom testbench mode uses the testbench text; DC Setup terminal excitations are not injected.",
      ));
    }

    if (composed) {
      const wrapped = wrapUserComposedForReference(composed);
      deckSource = wrapped;
    } else {
      deckSource = "* DC operating point derived deck\n.op\n.end\n";
    }
  }

  const processed = postProcessDerivedDeck(deckSource, {
    referenceTerminal,
    temperature: config.temperature,
  });
  strippedDirectives = processed.strippedDirectives;
  controlBlocks = processed.controlBlocks;
  generatedTemp = processed.generatedTemp;
  messages.push(...processed.messages);
  for (const message of processed.messages) {
    if (message.severity === "error") errors.push(message);
    else if (message.severity === "warning") warnings.push(message);
  }

  const modelValidation = validateModels({
    dutNetlist: input.dutNetlist,
    deviceText: processed.deck,
    modelText: processed.deck,
    selection: input.selection,
    customModels: input.customModels,
  });
  for (const error of modelValidation.errors) {
    errors.push(makeMessage("model_validation", "error", error));
  }
  for (const warning of modelValidation.warnings) {
    warnings.push(makeMessage("generic_models", "warning", warning));
  }

  const diagnostics: DeckDiagnostics = {
    mode: config.mode,
    generatedSources,
    ...(referenceTerminal ? { referenceTerminal } : {}),
    strippedDirectives,
    controlBlocks,
    modelValidation,
    insertedOp: processed.insertedOp,
    ...(generatedTemp ? { generatedTemp } : {}),
  };

  const valid = !errors.some((e) => e.severity === "error");
  return {
    deck: processed.deck,
    valid,
    diagnostics,
    messages,
    errors,
    warnings,
    generatedSources,
    ...(referenceTerminal ? { referenceTerminal } : {}),
  };
}

/**
 * Keep the caller's composed netlist text untouched: the returned string is
 * the derived copy. Currently a no-op beyond trailing newline normalization so
 * the post-processor sees a clean document.
 */
function wrapUserComposedForReference(composed: string): string {
  return composed.endsWith("\n") ? composed : `${composed}\n`;
}
