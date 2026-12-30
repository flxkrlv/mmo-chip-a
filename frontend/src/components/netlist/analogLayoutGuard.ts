/**
 * analogLayoutGuard.ts — MMO-side Strict failure guard and lock resolution for
 * the interactive analog schematic adapter.
 *
 * Kept free of React so it can be unit-tested in the node Vitest environment:
 * a Strict row-limit failure must never mutate the persisted store, and a
 * locked device must never lose its lock just because the store has no
 * coordinates for it yet.
 */

import { decideLayoutApplication } from "@netlistdraw/react";
import type {
  AnalogDevice,
  CircuitPort,
  HierarchyBlock,
  LayoutDiagnostics,
  SchematicScene,
} from "netlistdraw";
import { deviceKey } from "netlistdraw";
import type { DevicePos, ScopeLayout } from "../../state/interactiveSchematic";

export interface AnalogGuardStoreState {
  layouts: Record<string, ScopeLayout>;
  seedPositions?: (scopeKey: string, positions: Record<string, DevicePos>) => void;
}

export interface AnalogGuardStore {
  getState: () => AnalogGuardStoreState;
}

const finite = (p: DevicePos | undefined): p is DevicePos =>
  !!p && Number.isFinite(p.x) && Number.isFinite(p.y);

/**
 * Identity of the "same project / block / input" context. Layout settings
 * (shape, rows, rails) are intentionally excluded: a rejected Strict request
 * after a settings change must still keep the last valid scene of that input.
 */
export function analogContextKey(input: {
  scopeKey: string;
  devices: readonly AnalogDevice[];
  namedNets: ReadonlyMap<number, string>;
  ports: readonly CircuitPort[];
  blocks?: readonly HierarchyBlock[];
  vdd?: string;
  gnd?: string;
}): string {
  const devices = input.devices.map((d) => {
    const terms = d.terminals.map((t) => `${t.name}:${t.netId}`).join(",");
    return `${deviceKey(d)}[${d.kind}|${d.instanceName ?? ""}|${d.cellTypeId ?? ""}|${d.modelName ?? ""}|${JSON.stringify(d.geometry ?? null)}|${terms}]`;
  }).join(";");
  const nets = [...input.namedNets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([id, name]) => `${id}:${name}`)
    .join(",");
  const ports = input.ports.map((p) => `${p.netId}:${p.name}:${p.direction ?? ""}`).join(",");
  const blocks = (input.blocks ?? []).map((b) =>
    `${b.regionId}:${b.name}:${b.nets.map((n) => `${n.name}:${n.netId}:${n.direction ?? ""}`).join(",")}`
  ).join(";");
  return `${input.scopeKey}\u0001${input.vdd ?? ""}\u0001${input.gnd ?? ""}\u0001${devices}\u0001${nets}\u0001${ports}\u0001${blocks}`;
}

export interface LockedResolution {
  /** All visible locked keys (lock flags must never be dropped). */
  lockedKeys: string[];
  /** Locked keys with usable coordinates (stored first, then last valid scene). */
  lockedPositions: Record<string, DevicePos> | undefined;
  /** Locked keys with no coordinates anywhere yet. */
  missingCoords: string[];
  /** Coordinates recovered from the last valid scene (should be persisted on accept). */
  fallbackCoords: Record<string, DevicePos>;
}

export function resolveLockedPositions(args: {
  visibleKeys: readonly string[];
  locked: Record<string, boolean> | undefined;
  positions: Record<string, DevicePos> | undefined;
  fallbackPositions?: Record<string, DevicePos> | undefined;
}): LockedResolution {
  const lockedKeys: string[] = [];
  const coords: Record<string, DevicePos> = {};
  const missingCoords: string[] = [];
  const fallbackCoords: Record<string, DevicePos> = {};
  for (const key of args.visibleKeys) {
    if (!args.locked?.[key]) continue;
    lockedKeys.push(key);
    const stored = args.positions?.[key];
    if (finite(stored)) {
      coords[key] = { x: stored.x, y: stored.y };
      continue;
    }
    const fallback = args.fallbackPositions?.[key];
    if (finite(fallback)) {
      coords[key] = { x: fallback.x, y: fallback.y };
      fallbackCoords[key] = { x: fallback.x, y: fallback.y };
      continue;
    }
    missingCoords.push(key);
  }
  return {
    lockedKeys,
    lockedPositions: Object.keys(coords).length > 0 ? coords : undefined,
    missingCoords,
    fallbackCoords,
  };
}

/**
 * Persist coordinates for locked devices that still have none, after an
 * accepted layout. Existing stored coordinates are never overwritten and the
 * lock flags are never removed.
 */
export function commitAcceptedLockedSeeds(
  store: AnalogGuardStore,
  scopeKey: string,
  lockedKeys: readonly string[],
  resultPositions: Record<string, DevicePos>,
): string[] {
  if (lockedKeys.length === 0) return [];
  const st = store.getState();
  const scope = st.layouts[scopeKey];
  const seed: Record<string, DevicePos> = {};
  for (const key of lockedKeys) {
    if (finite(scope?.positions?.[key])) continue;
    const pos = resultPositions[key];
    if (finite(pos)) seed[key] = { x: pos.x, y: pos.y };
  }
  const keys = Object.keys(seed);
  if (keys.length > 0 && st.seedPositions) st.seedPositions(scopeKey, seed);
  return keys;
}

export interface AnalogLayoutGuardOutcome<TScene> {
  status: "stale" | "keep-last-valid" | "preview" | "apply";
  nextScene: TScene | null;
  preview: boolean;
  notice: string | null;
  diagnostics: LayoutDiagnostics | null;
  strictFailure: boolean;
  /** Locked keys whose missing coordinates were seeded into the store. */
  seededLockedKeys: string[];
}

/**
 * Evaluate an MMO layout result before any scene/store mutation.
 * - stale: dropped, nothing built or mutated;
 * - keep-last-valid: Strict failure in the same context → previous valid scene;
 * - preview: Strict failure without a prior valid scene of this context →
 *   explicitly marked non-persisted preview scene;
 * - apply: accepted → build scene and seed missing locked coordinates only.
 */
export function evaluateAnalogLayout<TScene>(args: {
  store: AnalogGuardStore;
  scopeKey: string;
  contextKey: string;
  request: { seq: number; contextKey: string };
  current: { seq: number; contextKey: string };
  validScene: { contextKey: string; scene: TScene } | null;
  layout: {
    diagnostics?: LayoutDiagnostics | null;
    positions: Record<string, DevicePos>;
  };
  lockedKeys: readonly string[];
  buildScene: () => TScene;
}): AnalogLayoutGuardOutcome<TScene> {
  const fresh = args.request.seq === args.current.seq
    && args.request.contextKey === args.current.contextKey
    && args.request.contextKey === args.contextKey;
  const sameContext = args.validScene?.contextKey === args.contextKey;
  const decision = decideLayoutApplication({
    diagnostics: args.layout.diagnostics,
    fresh,
    sameContext,
    hasLastValidScene: !!args.validScene && sameContext,
  });
  if (decision.status === "stale") {
    return {
      status: "stale",
      nextScene: null,
      preview: false,
      notice: null,
      diagnostics: null,
      strictFailure: false,
      seededLockedKeys: [],
    };
  }
  if (decision.status === "keep-last-valid") {
    return {
      status: "keep-last-valid",
      nextScene: args.validScene!.scene,
      preview: false,
      notice: decision.notice ?? null,
      diagnostics: decision.diagnostics,
      strictFailure: true,
      seededLockedKeys: [],
    };
  }
  if (decision.status === "preview") {
    return {
      status: "preview",
      nextScene: args.buildScene(),
      preview: true,
      notice: decision.notice ?? null,
      diagnostics: decision.diagnostics,
      strictFailure: true,
      seededLockedKeys: [],
    };
  }
  const nextScene = args.buildScene();
  const seeded = commitAcceptedLockedSeeds(
    args.store,
    args.scopeKey,
    args.lockedKeys,
    args.layout.positions,
  );
  return {
    status: "apply",
    nextScene,
    preview: false,
    notice: null,
    diagnostics: decision.diagnostics,
    strictFailure: false,
    seededLockedKeys: seeded,
  };
}

export type MmoScene = SchematicScene;
