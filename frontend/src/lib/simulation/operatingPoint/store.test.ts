import { describe, expect, test } from "vitest";
import {
  DcOperatingPointStore,
  MemoryStorage,
  createDcSetupConfig,
  dcSetupStorageKey,
  operatingPointStore,
  snapshotStorageKey,
} from "./store";
import type {
  DcOperatingPointSnapshot,
  DcSetupConfig,
  OperatingPointScope,
  OperatingPointStoreKey,
} from "./types";

const scope: OperatingPointScope = { kind: "subcircuit", name: "amp" };
const key: OperatingPointStoreKey = { projectId: "die-1", dieId: "die-1", scope };

function makeSnapshot(overrides: Partial<DcOperatingPointSnapshot> = {}): DcOperatingPointSnapshot {
  return {
    id: "op-1",
    projectId: "die-1",
    dieId: "die-1",
    scope,
    backend: "wasm",
    netlistFingerprint: "n1",
    modelsFingerprint: "m1",
    excitationFingerprint: "e1",
    createdAt: "2026-01-01T00:00:00.000Z",
    status: "valid",
    nodeVoltages: { "v(vdd)": 5 },
    diagnostics: { messages: [] },
    ...overrides,
  };
}

describe("storage keys", () => {
  test("keys are per project/die/scope and not global preferences", () => {
    const a = snapshotStorageKey(key);
    const b = dcSetupStorageKey(key);
    expect(a).toContain("mmo-chip-op:snapshot:");
    expect(b).toContain("mmo-chip-dc-setup:");
    expect(a).toContain("die-1");
    expect(a).toContain("subcircuit:amp");
    expect(snapshotStorageKey({ ...key, scope: { kind: "full", name: "chip" } })).not.toBe(a);
    expect(snapshotStorageKey({ ...key, dieId: "die-2" })).not.toBe(a);
    expect(snapshotStorageKey({ ...key, projectId: "p-2" })).not.toBe(a);
    expect(snapshotStorageKey({ ...key, scope: { ...scope, instancePath: "x1" } })).not.toBe(a);
    expect(snapshotStorageKey({ ...key, projectId: "p-2" })).not.toContain("user-preferences");
  });
});

describe("DcOperatingPointStore snapshots", () => {
  test("persists snapshots per die/scope in injected storage across store instances", () => {
    const storage = new MemoryStorage();
    const store = new DcOperatingPointStore({
      storage,
      now: () => "2026-01-02T00:00:00.000Z",
      createId: () => "op-fixed",
    });
    expect(store.currentTimestamp()).toBe("2026-01-02T00:00:00.000Z");
    expect(store.createSnapshotId()).toBe("op-fixed");

    const snapshot = makeSnapshot();
    store.setSnapshot(snapshot);
    expect(store.getSnapshot(key)).toEqual(snapshot);

    const otherDieSnapshot = makeSnapshot({ id: "op-2", projectId: "die-2", dieId: "die-2" });
    const otherScopeSnapshot = makeSnapshot({
      id: "op-3",
      scope: { kind: "subcircuit", name: "other" },
    });
    store.setSnapshot(otherDieSnapshot);
    store.setSnapshot(otherScopeSnapshot);

    // Fresh instance reads from storage.
    const reopened = new DcOperatingPointStore({ storage });
    expect(reopened.getSnapshot(key)).toEqual(snapshot);
    expect(reopened.getSnapshot({ ...key, projectId: "die-2", dieId: "die-2" })).toEqual(otherDieSnapshot);
    expect(reopened.getSnapshot({ ...key, scope: { kind: "subcircuit", name: "other" } })).toEqual(otherScopeSnapshot);
    expect(reopened.getSnapshot({ ...key, scope: { kind: "full", name: "chip" } })).toBeUndefined();
  });

  test("existing default localStorage is used lazily when memory-only is not requested", () => {
    const storage = new MemoryStorage();
    const previous = (globalThis as { localStorage?: unknown }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = storage;
    try {
      const store = new DcOperatingPointStore();
      store.setSnapshot(makeSnapshot());
      const reopened = new DcOperatingPointStore();
      expect(reopened.getSnapshot(key)?.id).toBe("op-1");
    } finally {
      if (previous === undefined) delete (globalThis as { localStorage?: unknown }).localStorage;
      else (globalThis as { localStorage?: unknown }).localStorage = previous;
    }
  });

  test("works without any storage", () => {
    const store = new DcOperatingPointStore({ storage: null });
    store.setSnapshot(makeSnapshot());
    expect(store.getSnapshot(key)?.id).toBe("op-1");
    expect(store.getDcSetupConfig(key)).toBeUndefined();
  });

  test("ignores corrupt or malformed persisted snapshots", () => {
    const storage = new MemoryStorage();
    storage.setItem(snapshotStorageKey(key), "{not json");
    expect(new DcOperatingPointStore({ storage }).getSnapshot(key)).toBeUndefined();
    storage.setItem(snapshotStorageKey(key), JSON.stringify({ id: "x", status: "weird" }));
    expect(new DcOperatingPointStore({ storage }).getSnapshot(key)).toBeUndefined();
  });

  test("returns stale snapshots with explicit reasons without mutating persisted data", () => {
    const storage = new MemoryStorage();
    const store = new DcOperatingPointStore({ storage });
    const snapshot = makeSnapshot();
    store.setSnapshot(snapshot);
    const rawBefore = storage.getItem(snapshotStorageKey(key));

    const current = { netlist: "n2", models: "m1", excitation: "e1" };
    const lookup = store.getSnapshotForCurrent(key, current);
    expect(lookup.fresh).toBe(false);
    expect(lookup.staleReasons).toEqual(["netlist changed"]);
    expect(lookup.snapshot?.status).toBe("stale");
    expect(lookup.snapshot?.nodeVoltages).toEqual(snapshot.nodeVoltages);
    expect(lookup.snapshot?.diagnostics.messages.at(-1)).toMatchObject({
      code: "stale_snapshot",
      severity: "warning",
    });
    // Original snapshot and stored record stay untouched.
    expect(store.getSnapshot(key)?.status).toBe("valid");
    expect(storage.getItem(snapshotStorageKey(key))).toBe(rawBefore);

    const fresh = store.getSnapshotForCurrent(key, { netlist: "n1", models: "m1", excitation: "e1" });
    expect(fresh.fresh).toBe(true);
    expect(fresh.snapshot?.status).toBe("valid");
    expect(fresh.staleReasons).toEqual([]);
    expect(store.getSnapshotForCurrent({ ...key, dieId: "other" }, current)).toEqual({
      fresh: false,
      staleReasons: [],
    });
  });

  test("removes snapshots and notifies subscribers", () => {
    const storage = new MemoryStorage();
    const store = new DcOperatingPointStore({ storage });
    let calls = 0;
    const unsubscribe = store.subscribe(() => { calls += 1; });
    const startVersion = store.getVersion();
    store.setSnapshot(makeSnapshot());
    expect(calls).toBe(1);
    expect(store.getVersion()).toBe(startVersion + 1);
    store.removeSnapshot(key);
    expect(store.getSnapshot(key)).toBeUndefined();
    expect(storage.getItem(snapshotStorageKey(key))).toBeNull();
    expect(calls).toBe(2);
    unsubscribe();
    store.setSnapshot(makeSnapshot());
    expect(calls).toBe(2);
  });
});

describe("DcOperatingPointStore DC Setup config", () => {
  test("persists and isolates DC Setup config per scope/die", () => {
    const storage = new MemoryStorage();
    const store = new DcOperatingPointStore({ storage });
    const config: DcSetupConfig = {
      mode: "dcSetup",
      excitations: [
        { terminal: "GND", kind: "reference" },
        { terminal: "VDD", kind: "dc_voltage", value: 5 },
      ],
      temperature: 27,
    };
    store.setDcSetupConfig(key, config);
    expect(store.getDcSetupConfig(key)).toEqual(config);
    const reopened = new DcOperatingPointStore({ storage });
    expect(reopened.getDcSetupConfig(key)).toEqual(config);
    expect(reopened.getDcSetupConfig({ ...key, dieId: "die-2" })).toBeUndefined();
    expect(reopened.getDcSetupConfig({ ...key, scope: { kind: "full", name: "chip" } })).toBeUndefined();
  });

  test("clears config and snapshot for one scope only", () => {
    const storage = new MemoryStorage();
    const store = new DcOperatingPointStore({ storage });
    store.setSnapshot(makeSnapshot());
    store.setDcSetupConfig(key, createDcSetupConfig());
    const other = { ...key, scope: { kind: "subcircuit" as const, name: "other" } };
    store.setSnapshot(makeSnapshot({ scope: other.scope }));
    store.setDcSetupConfig(other, createDcSetupConfig("customTestbench"));

    store.clearScope(key);
    expect(store.getSnapshot(key)).toBeUndefined();
    expect(store.getDcSetupConfig(key)).toBeUndefined();
    expect(store.getSnapshot(other)?.id).toBe("op-1");
    expect(store.getDcSetupConfig(other)?.mode).toBe("customTestbench");
  });

  test("ignores malformed persisted config", () => {
    const storage = new MemoryStorage();
    storage.setItem(dcSetupStorageKey(key), JSON.stringify({ mode: "bogus", excitations: [] }));
    expect(new DcOperatingPointStore({ storage }).getDcSetupConfig(key)).toBeUndefined();
  });

  test("createDcSetupConfig defaults to dcSetup with no excitations", () => {
    expect(createDcSetupConfig()).toEqual({ mode: "dcSetup", excitations: [] });
    expect(createDcSetupConfig("customTestbench")).toEqual({ mode: "customTestbench", excitations: [] });
  });
});

describe("module singleton", () => {
  test("operatingPointStore survives unrelated component lifecycle", () => {
    expect(operatingPointStore).toBeInstanceOf(DcOperatingPointStore);
  });
});
