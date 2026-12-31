import type { DeviceOperatingPoint } from "netlistdraw";
import type { OperatingPointLayoutResolution } from "./layoutState";

export type RegionNoticeAction = "runOp" | "refreshOp" | "configure" | null;

export interface RegionNotice {
  kind: "running" | "configure" | "stale" | "failed" | "runOp" | "refreshOp" | "noPoints";
  messageKey: string;
  /** Action id shown next to the reason, if any. */
  action: RegionNoticeAction;
  actionKey?: string;
  actionEnabled: boolean;
  /** True when the shown reason is only a non-blocking informational notice. */
  info?: boolean;
}

export interface ResolveRegionNoticeInput {
  /** True when either Show operating region or Color by operating region is on. */
  enabled: boolean;
  resolution: Pick<
    OperatingPointLayoutResolution,
    "status" | "configured" | "config" | "snapshot" | "snapshotFresh" | "running"
    | "deckResult" | "regionPoints" | "staleReasons" | "primitiveBindings" | "bindingDiagnostics"
  >;
  /** Exact scope string stored on the region points. */
  scope?: string;
}

const ACTION_KEYS: Record<Exclude<RegionNoticeAction, null>, string> = {
  runOp: "operatingPoint:region.runOp",
  refreshOp: "operatingPoint:region.refreshOp",
  configure: "operatingPoint:region.configure",
};

function notice(
  kind: RegionNotice["kind"],
  messageKey: string,
  action: RegionNoticeAction,
  actionEnabled: boolean,
  info = false,
): RegionNotice {
  return {
    kind,
    messageKey,
    action,
    ...(action ? { actionKey: ACTION_KEYS[action] } : {}),
    actionEnabled,
    ...(info ? { info } : {}),
  };
}

/**
 * Resolve the short reason and next action shown in the operating-region
 * legend/host bar. Pure read-only; never triggers simulation.
 *
 * `regionPoints` are already fresh-scoped by the resolver. If any point
 * matches the current scope, no blocking notice is shown.
 */
export function resolveRegionNotice(input: ResolveRegionNoticeInput): RegionNotice | null {
  if (!input.enabled) return null;
  const { resolution, scope } = input;
  const points: readonly DeviceOperatingPoint[] = resolution.regionPoints ?? [];
  const matched = scope === undefined
    ? points
    : points.filter((point) => point.scope === scope);
  if (matched.length > 0) return null;

  const deckValid = !!resolution.deckResult?.valid;
  const canRun = !!resolution.config && deckValid && !resolution.running;
  if (resolution.running) {
    return notice("running", "operatingPoint:region.reasonRunning", null, false);
  }
  if (!resolution.config || !resolution.configured) {
    return notice("configure", "operatingPoint:region.reasonConfigure", "configure", true);
  }
  if (!deckValid) {
    return notice("configure", "operatingPoint:region.reasonConfigure", "configure", true);
  }
  if (resolution.snapshot && !resolution.snapshotFresh) {
    return notice("stale", "operatingPoint:region.reasonOutdated", "refreshOp", canRun);
  }
  if (resolution.status === "failed" || resolution.snapshot?.status === "failed" || resolution.snapshot?.status === "invalid") {
    return notice("failed", "operatingPoint:region.reasonFailed", "refreshOp", canRun);
  }
  if (resolution.snapshot) {
    if (resolution.primitiveBindings?.length) {
      return notice("refreshOp", "operatingPoint:region.reasonRefreshBindings", "refreshOp", canRun);
    }
    if (resolution.primitiveBindings) {
      return notice("noPoints", resolution.bindingDiagnostics?.length
        ? "operatingPoint:region.reasonBindingMismatch"
        : "operatingPoint:region.reasonNoPrimitives", "configure", true);
    }
    return notice("noPoints", "operatingPoint:region.reasonNoPoints", "refreshOp", canRun);
  }
  if (resolution.status === "readyToRun" || resolution.configured) {
    return notice("runOp", "operatingPoint:region.reasonRunOp", canRun ? "runOp" : "configure", canRun);
  }
  return notice("configure", "operatingPoint:region.reasonConfigure", "configure", true);
}
