import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import {
  deviceKey,
  layoutCircuit,
  loadCircuit,
  type SchematicScene,
} from "netlistdraw";
import { useInteractiveSchematic } from "../../state/interactiveSchematic";
import {
  analogContextKey,
  evaluateAnalogLayout,
  resolveLockedPositions,
} from "./analogLayoutGuard";

const P19 = readFileSync(
  new URL("../../../../benchmarks/supply-layout-v2/fixtures/p19-dual-domain-ota-pair.sp", import.meta.url),
  "utf8",
);

const S = "die:p19:full";

const snapshot = () => JSON.stringify({
  layouts: useInteractiveSchematic.getState().layouts,
  history: useInteractiveSchematic.getState().history,
  draft: useInteractiveSchematic.getState().draft,
});

beforeEach(() => {
  useInteractiveSchematic.setState({ layouts: {}, history: {}, draft: null });
});

describe("D1 analog layout guard", () => {
  it("keeps coords/wires/locks/history and store on impossible Strict (p19), then accepts a valid request", async () => {
    const circuit = loadCircuit(P19);
    const keys = circuit.devices.map(deviceKey);
    const k1 = keys[0];
    const k2 = keys[1];
    // Base valid scene: lock k1 in place, move & lock k2 one extra row down.
    const seedLayout = await layoutCircuit(circuit, {
      engine: "semantic",
      layoutShape: "analog",
      placementVersion: "v3",
    });
    const p1 = seedLayout.positions[k1];
    const base2 = seedLayout.positions[k2];
    const p2 = { x: base2.x, y: base2.y + 600 };
    const st = useInteractiveSchematic.getState();
    st.applyPositions(S, Object.fromEntries(keys.map((k) => [k, seedLayout.positions[k]])));
    st.setLocked(S, k1, true);
    st.applyPositions(S, { [k2]: p2 });
    st.setLocked(S, k2, true);
    st.setOrientation(S, k1, { rot: 90, flip: "h" });
    st.applyPositions(S, { [keys[2]]: { x: seedLayout.positions[keys[2]].x + 2, y: seedLayout.positions[keys[2]].y } }); // extra undo entry

    const scope = useInteractiveSchematic.getState().layouts[S];
    const locked = resolveLockedPositions({
      visibleKeys: keys,
      locked: scope.locked,
      positions: scope.positions,
    });
    expect(locked.lockedKeys).toEqual([k1, k2]);
    expect(locked.lockedPositions?.[k1]).toEqual(p1);
    expect(locked.lockedPositions?.[k2]).toEqual(p2);

    // Impossible Strict request: two locked devices at different Y, maxRows 1.
    const strictLayout = await layoutCircuit(circuit, {
      engine: "semantic",
      layoutShape: "analog",
      verticalPlacement: { maxRows: 1, mode: "strict" },
      lockedPositions: locked.lockedPositions,
    });
    expect(strictLayout.diagnostics?.strictFailure).toBe(true);
    expect(strictLayout.diagnostics?.rowLimitSatisfied).toBe(false);
    expect(strictLayout.diagnostics?.search?.strictFailureKind).toBe("proven-conflict");

    const before = snapshot();
    const layoutsBefore = useInteractiveSchematic.getState().layouts;
    const historyBefore = useInteractiveSchematic.getState().history;
    const contextKey = "p19-context-A";
    const validScene = { id: "valid-scene" } as unknown as SchematicScene;
    const previewScene = { id: "preview-scene" } as unknown as SchematicScene;

    // Same-context Strict failure → keep last valid scene, no store mutation.
    const rejected = evaluateAnalogLayout<SchematicScene>({
      store: useInteractiveSchematic,
      scopeKey: S,
      contextKey,
      request: { seq: 7, contextKey },
      current: { seq: 7, contextKey },
      validScene: { contextKey, scene: validScene },
      layout: strictLayout,
      lockedKeys: locked.lockedKeys,
      buildScene: () => previewScene,
    });
    expect(rejected.status).toBe("keep-last-valid");
    expect(rejected.preview).toBe(false);
    expect(rejected.strictFailure).toBe(true);
    expect(rejected.nextScene).toBe(validScene);
    expect(rejected.notice).toMatch(/last valid scene/i);
    expect(rejected.seededLockedKeys).toEqual([]);
    expect(useInteractiveSchematic.getState().layouts).toBe(layoutsBefore);
    expect(useInteractiveSchematic.getState().history).toBe(historyBefore);
    expect(snapshot()).toBe(before);

    // Race: older request returns after a newer one started → dropped, no scene built.
    let built = 0;
    const stale = evaluateAnalogLayout<SchematicScene>({
      store: useInteractiveSchematic,
      scopeKey: S,
      contextKey,
      request: { seq: 6, contextKey },
      current: { seq: 7, contextKey },
      validScene: { contextKey, scene: validScene },
      layout: strictLayout,
      lockedKeys: locked.lockedKeys,
      buildScene: () => { built++; return previewScene; },
    });
    expect(stale.status).toBe("stale");
    expect(stale.nextScene).toBeNull();
    expect(built).toBe(0);
    expect(snapshot()).toBe(before);

    // DUT/context switch: old valid scene is NOT shown; explicit preview only.
    const switched = evaluateAnalogLayout<SchematicScene>({
      store: useInteractiveSchematic,
      scopeKey: S,
      contextKey: "p19-context-B",
      request: { seq: 8, contextKey: "p19-context-B" },
      current: { seq: 8, contextKey: "p19-context-B" },
      validScene: { contextKey, scene: validScene },
      layout: strictLayout,
      lockedKeys: locked.lockedKeys,
      buildScene: () => previewScene,
    });
    expect(switched.status).toBe("preview");
    expect(switched.preview).toBe(true);
    expect(switched.nextScene).toBe(previewScene);
    expect(switched.nextScene).not.toBe(validScene);
    expect(switched.notice).toMatch(/preview only/i);
    expect(useInteractiveSchematic.getState().layouts).toBe(layoutsBefore);
    expect(snapshot()).toBe(before);

    // Reload analogy: persisted layouts are still the pre-failure snapshot.
    const persisted = JSON.parse(JSON.stringify(useInteractiveSchematic.getState().layouts));
    expect(persisted[S].positions[k1]).toEqual(p1);
    expect(persisted[S].locked[k1]).toBe(true);

    // Valid request (Strict limit satisfied) applies; locks/orientation survive.
    const validLayout = await layoutCircuit(circuit, {
      engine: "semantic",
      layoutShape: "analog",
      verticalPlacement: { maxRows: 32, mode: "strict" },
      lockedPositions: locked.lockedPositions,
    });
    expect(validLayout.diagnostics?.strictFailure).toBeUndefined();
    expect(validLayout.diagnostics?.rowLimitSatisfied).toBe(true);
    const appliedScene = { id: "applied-scene" } as unknown as SchematicScene;
    const applied = evaluateAnalogLayout<SchematicScene>({
      store: useInteractiveSchematic,
      scopeKey: S,
      contextKey,
      request: { seq: 9, contextKey },
      current: { seq: 9, contextKey },
      validScene: { contextKey, scene: validScene },
      layout: validLayout,
      lockedKeys: locked.lockedKeys,
      buildScene: () => appliedScene,
    });
    expect(applied.status).toBe("apply");
    expect(applied.nextScene).toBe(appliedScene);
    expect(applied.diagnostics?.strictFailure).toBeUndefined();
    const afterScope = useInteractiveSchematic.getState().layouts[S];
    expect(afterScope.locked[k1]).toBe(true);
    expect(afterScope.locked[k2]).toBe(true);
    expect(afterScope.positions[k1]).toEqual(p1);
    expect(afterScope.positions[k2]).toEqual(p2);
    expect(afterScope.orientation[k1]).toEqual({ rot: 90, flip: "h" });
  }, 60_000);

  it("two locked devices at the same Y occupy one row; different Y conflict", async () => {
    const text = "R1 VDD 0 1k\nR2 VDD 0 2k";
    const circuit = loadCircuit(text);
    const keys = circuit.devices.map(deviceKey);
    const same = await layoutCircuit(circuit, {
      engine: "semantic",
      layoutShape: "analog",
      placementVersion: "v3",
      lockedPositions: { [keys[0]]: { x: 120, y: 90 }, [keys[1]]: { x: 320, y: 90 } },
      verticalPlacement: { maxRows: 1, mode: "strict" },
    });
    expect(same.diagnostics?.strictFailure).toBeUndefined();
    expect(same.diagnostics?.actualRows).toBe(1);
    expect(same.diagnostics?.rowLimitSatisfied).toBe(true);

    const diff = await layoutCircuit(circuit, {
      engine: "semantic",
      layoutShape: "analog",
      placementVersion: "v3",
      lockedPositions: { [keys[0]]: { x: 120, y: 90 }, [keys[1]]: { x: 320, y: 290 } },
      verticalPlacement: { maxRows: 1, mode: "strict" },
    });
    expect(diff.diagnostics?.strictFailure).toBe(true);
    expect(diff.diagnostics?.actualRows).toBeGreaterThan(1);
    expect(diff.diagnostics?.search?.strictFailureKind).toBe("proven-conflict");
  });

  it("never drops a lock when the store has no stored coordinates yet", async () => {
    const key = "M_1";
    const st = useInteractiveSchematic.getState();
    st.setLocked(S, key, true);

    const fromFallback = resolveLockedPositions({
      visibleKeys: [key],
      locked: useInteractiveSchematic.getState().layouts[S].locked,
      positions: useInteractiveSchematic.getState().layouts[S].positions,
      fallbackPositions: { [key]: { x: 11, y: 22 } },
    });
    expect(fromFallback.lockedKeys).toEqual([key]);
    expect(fromFallback.lockedPositions?.[key]).toEqual({ x: 11, y: 22 });
    expect(fromFallback.fallbackCoords[key]).toEqual({ x: 11, y: 22 });
    expect(fromFallback.missingCoords).toEqual([]);

    const noCoords = resolveLockedPositions({
      visibleKeys: [key],
      locked: useInteractiveSchematic.getState().layouts[S].locked,
      positions: useInteractiveSchematic.getState().layouts[S].positions,
    });
    expect(noCoords.lockedKeys).toEqual([key]);
    expect(noCoords.lockedPositions).toBeUndefined();
    expect(noCoords.missingCoords).toEqual([key]);

    const scene = { id: "s" } as unknown as SchematicScene;
    const applied = evaluateAnalogLayout<SchematicScene>({
      store: useInteractiveSchematic,
      scopeKey: S,
      contextKey: "ctx-lock",
      request: { seq: 1, contextKey: "ctx-lock" },
      current: { seq: 1, contextKey: "ctx-lock" },
      validScene: null,
      layout: {
        diagnostics: undefined,
        positions: { [key]: { x: 77, y: 88 } },
      },
      lockedKeys: [key],
      buildScene: () => scene,
    });
    expect(applied.status).toBe("apply");
    expect(applied.seededLockedKeys).toEqual([key]);
    const scope = useInteractiveSchematic.getState().layouts[S];
    expect(scope.locked[key]).toBe(true);
    expect(scope.positions[key]).toEqual({ x: 77, y: 88 });
  });

  it("context key changes on DUT/scope/input switch and is stable for same input", () => {
    const circuit = loadCircuit("R1 VDD 0 1k\nR2 VDD 0 2k");
    const base = {
      scopeKey: S,
      devices: circuit.devices,
      namedNets: circuit.namedNets,
      ports: [],
      blocks: undefined,
      vdd: "VDD",
      gnd: "GND",
    };
    const a = analogContextKey(base);
    expect(analogContextKey({ ...base })).toBe(a);
    expect(analogContextKey({ ...base, scopeKey: "die:other:full" })).not.toBe(a);
    const other = loadCircuit("R1 VDD 0 1k\nR2 VDD 0 3k");
    expect(analogContextKey({ ...base, devices: other.devices })).not.toBe(a);
  });
});
