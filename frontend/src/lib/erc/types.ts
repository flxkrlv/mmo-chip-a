import type { AnalogDevice } from "shared";
import type { Point } from "../geometry";

export type ErcSeverity = "error" | "warning" | "info";
export type ErcCategory = "Connectivity" | "Physical" | "Device Parameters" | "Project Integrity" | "Analog" | "Digital";
export type ErcTarget =
  | { kind: "cell"; id: string }
  | { kind: "net"; id: string }
  | ({ kind: "point" } & Point);

export interface ErcFinding {
  label: string;
  detail: string;
  target?: ErcTarget;
}

export interface ErcReportedFinding extends ErcFinding {
  ruleId: string;
}

export interface ErcDiagnostic extends ErcReportedFinding {
  severity: ErcSeverity;
}

export interface ErcRuleSettings {
  enabled?: boolean;
  severity?: ErcSeverity;
  thresholdPx?: number;
}

export type ErcSettings = Record<string, ErcRuleSettings>;

/** Entry recorded where extraction generates a legacy netlist warning. */
export interface ExtractionWarning {
  ruleId: string;
  text: string;
  instanceName?: string;
  device?: AnalogDevice;
}
