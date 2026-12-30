export interface ModeMetrics {
  wireLengthTotal: number;
  wireLengthSignal: number;
  railBusLength: number;
  railLeadLength: number;
  railTotalLength: number;
  crossings: number;
  bends: number;
  bboxWidth: number;
  bboxHeight: number;
  aspectRatio: number;
  rows: number;
  symbolOverlaps: number;
  wireIntrusions: number;
  foreignContacts: number;
  connectivityViolations: number;
  labelOverlaps: number;
  labelWireOverlaps: number;
  semanticGroups: number;
  semanticGroupsPreserved: number;
  explicitMosBulkLeads: number;
  deviceCount: number;
  blockCount: number;
  placementMs: number;
  routingMs: number;
  totalMs: number;
}

export interface ModeResult {
  id: string;
  label: string;
  status: "ok" | "error" | "strict-failed" | "n/a";
  error?: string;
  reason?: string;
  options: Record<string, unknown>;
  svgPath?: string;
  svgWidth?: number;
  svgHeight?: number;
  m?: ModeMetrics;
  diagnostics?: Record<string, unknown> | null;
  checks?: {
    graphViolations: string[];
    electricalEquivalenceViolations: string[];
    connectivityErrors: string[];
    sourceErrors?: string[];
  };
  backend?: string;
  placementVersion?: string;
  fingerprint?: string;
  strictFailure?: boolean;
  strictFailureKind?: string;
  strictFailureReason?: string;
  actualRows?: number;
  selectedRows?: number;
  fallbackReason?: string;
  generationMs?: number;
}

export interface DetailResult {
  shapes: Record<string, ModeResult>;
  rails: Record<string, ModeResult>;
  op: {
    status: "ok" | "n/a" | "error";
    reason: string;
    mapped?: string;
    hintsAvailable?: boolean;
    modes: Record<string, ModeResult>;
  };
  rowLimit: {
    baselineRows: number;
    boundaryLimit: number | null;
    baseline?: ModeResult;
    soft?: ModeResult;
    strict?: ModeResult;
    note: string;
  };
  sweep?: {
    targets: number[];
    rows: Array<{ target: number; soft?: ModeResult; strict?: ModeResult }>;
  };
}

export interface CellResult {
  id: string;
  name: string;
  netlistName: string;
  svgPath: string;
  svgWidth: number;
  svgHeight: number;
  m: ModeMetrics;
  backend?: string;
  placementVersion?: string;
}

export interface ItemData {
  id: string;
  kind: "demo" | "regression";
  displayName: string;
  order: number | null;
  suite?: "historical" | "fixtures" | "demo";
  category: string;
  description?: string;
  sourceLabel: string;
  sourceFile: string;
  format: string;
  sha256: string;
  components: number;
  blocks: number;
  nets: number;
  ports: number;
  provenance: string;
  license: string;
  main: Record<string, ModeResult>;
  auto?: ModeResult;
  details?: DetailResult;
  cells?: CellResult[];
}

export interface StaticReportMeta {
  title: string;
  generatedAt: string;
  mmo: { sha: string | null; branch: string | null; dirty: boolean; version: string | null };
  netlistdraw: {
    sha: string | null;
    branch: string | null;
    dirty: boolean;
    version: string | null;
    linkedPath: string;
    packageHash: string | null;
  };
  node: string;
  platform: string;
  manifestSchema: string;
  demoCount: number;
  regressionCounts: { historical: number; fixtures: number };
  generationMs: number;
  generationMode: "full" | "demo-only";
}
