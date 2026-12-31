/**
 * types.ts — shared data model for DC operating-point acquisition and storage.
 *
 * Framework-independent (no React imports): the lifecycle of an operating
 * point must not depend on whether the Spice Sim page is mounted. Everything
 * here is JSON-serializable so snapshots and DC Setup configurations can be
 * persisted per die/scope and reused after a tab switch or reload.
 */

export type OperatingPointBackend = "wasm" | "server";

export type OperatingPointScopeKind = "full" | "subcircuit";

export interface OperatingPointScope {
  kind: OperatingPointScopeKind;
  /** Subcircuit name for `kind: "subcircuit"`; module/chip name for `"full"`. */
  name: string;
  /** Optional hierarchical instance path, e.g. `x1` or `x1.x2`. */
  instancePath?: string;
}

export type OperatingPointStatus =
  | "valid"
  | "partial"
  | "invalid"
  | "stale"
  | "failed";

export type TerminalExcitationKind =
  | "reference"
  | "dc_voltage"
  | "dc_current"
  | "high_z"
  | "external";

export interface TerminalExcitation {
  /** DUT terminal / exported net name. Matched case-insensitively. */
  terminal: string;
  kind: TerminalExcitationKind;
  /** Voltage in V for `dc_voltage`, current in A for `dc_current`. */
  value?: number;
  /**
   * Optional second source node. Defaults to the selected reference terminal
   * (which is rewired to SPICE node `0` in the derived deck).
   */
  referenceNode?: string;
}

export type DcSetupMode = "dcSetup" | "customTestbench";

export interface DcSetupConfig {
  mode: DcSetupMode;
  excitations: TerminalExcitation[];
  /** Optional simulation temperature in °C (emits `.temp` in derived deck). */
  temperature?: number;
  /**
   * Optional reference terminal for `customTestbench` mode. Kept separate from
   * DC Setup excitations so switching modes never rewrites DC Setup settings.
   */
  customReferenceTerminal?: string;
}

export interface DiagnosticMessage {
  code: string;
  severity: "info" | "warning" | "error";
  message: string;
  /** True when the message is a heuristic interpretation, not a hard fact. */
  heuristic?: boolean;
  detail?: string;
}

export type ModelSourceKind = "library" | "custom" | "extracted" | "unknown";

export interface ModelCardDiagnostic {
  name: string;
  card: string;
  source: ModelSourceKind;
  /** True when the card is a generic placeholder, not a device/foundry model. */
  generic: boolean;
  warning?: string;
}

export interface ModelValidationResult {
  models: ModelCardDiagnostic[];
  /** Model names referenced by devices but not defined by any `.model` card. */
  missingModels: string[];
  /** Model names required by the DUT's devices (before validation). */
  requiredModels: string[];
  hasGenericModels: boolean;
  warnings: string[];
  errors: string[];
}

export interface ControlBlockDiagnostics {
  /** Number of `.control ... .endc` blocks that were stripped. */
  count: number;
  /** True when a block contains state-changing logic that cannot be safely derived. */
  complex: boolean;
  /** Commands found in stripped control blocks (diagnostic only). */
  commands: string[];
  /** Human-readable warnings/proposals attached to control blocks. */
  warnings: string[];
}

export interface DeckDiagnostics {
  mode: DcSetupMode;
  generatedSources: string[];
  referenceTerminal?: string;
  strippedDirectives: string[];
  controlBlocks: ControlBlockDiagnostics;
  modelValidation: ModelValidationResult;
  insertedOp: boolean;
  generatedTemp?: string;
}

export type MappedNetStatus =
  | "mapped"
  | "reference"
  | "ambiguous"
  | "missing"
  | "invalid"
  | "conflicting"
  | "unmapped";

/** Per-net diagnostics for the MMO net ID → simulator vector chain. */
export interface MappedNetEntry {
  /** MMO net id (string form so the entry stays JSON-friendly). */
  mmoNetId: string;
  /** Numeric MMO net id when known. */
  netId?: number;
  /** MMO net name (the key NetlistDraw knows the circuit net by). */
  mmoNetName: string;
  /** Name used when the DUT netlist was exported. */
  exportedName?: string;
  /** Canonical (case-folded, unescaped, vector-stripped) node key. */
  canonicalKey?: string;
  /** Raw simulation vector name (e.g. `v(VDD)` or `v(x1.net5)`). */
  vectorName?: string;
  voltage?: number;
  confidence?: number;
  status: MappedNetStatus;
  reason?: string;
  warnings: string[];
}

export interface ElectricalNodeHint {
  voltage: number;
  confidence: number;
  warnings?: string[];
}

/**
 * Result of mapping a simulated operating point onto MMO circuit nets.
 * `hints` is keyed by MMO net name so it can be handed to NetlistDraw as-is.
 */
export interface NodeMappingResult {
  hints: Record<string, ElectricalNodeHint>;
  deviceCurrents: Record<string, number>;
  entries: MappedNetEntry[];
  mappedCount: number;
  totalCount: number;
  warnings: string[];
  ignored: Array<{ name: string; reason: string }>;
  /** Simulated reference node voltage when identified. */
  referenceVoltage?: number;
  /** Highest simulated supply-ish node voltage (diagnostic only). */
  supplyVoltage?: number;
}

export interface OperatingPointDiagnostics {
  messages: DiagnosticMessage[];
  deck?: DeckDiagnostics;
  models?: ModelValidationResult;
  nodeMapping?: NodeMappingResult;
  backend?: OperatingPointBackend;
  durationMs?: number;
  error?: string;
  cancelled?: boolean;
  timedOut?: boolean;
  nonFiniteVectors?: string[];
  ngspiceErrors?: string[];
  zeroVoltageSpanSuspected?: boolean;
  /** Warns that a message is heuristic rather than a hard circuit fact. */
  heuristicWarnings?: string[];
  /** Structured heuristic reliability report (Gate 7.1/7.2). */
  reliability?: import("./reliability").OperatingPointReliability;
}

export interface DcOperatingPointSnapshot {
  regions?: { version: 1; fingerprint: string; points: import("netlistdraw").DeviceOperatingPoint[] };
  id: string;

  projectId: string;
  dieId: string;

  scope: OperatingPointScope;

  backend: OperatingPointBackend;

  netlistFingerprint: string;
  modelsFingerprint: string;
  excitationFingerprint: string;
  /** Optional fingerprint of the explicit net/alias mapping. */
  mappingFingerprint?: string;

  createdAt: string;

  status: OperatingPointStatus;

  /** Raw voltage vectors keyed by simulator vector name. */
  nodeVoltages: Record<string, number>;

  /** Raw current vectors keyed by simulator vector name. */
  deviceCurrents?: Record<string, number>;

  diagnostics: OperatingPointDiagnostics;
}

export interface OperatingPointFingerprints {
  netlist: string;
  models: string;
  excitation: string;
  mapping?: string;
}

export interface OperatingPointStoreKey {
  projectId: string;
  dieId: string;
  scope: OperatingPointScope;
}
