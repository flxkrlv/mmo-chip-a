import { afterEach, beforeEach, expect, test, vi } from "vitest";

const KEY = "mmo-chip-preferences";
const saved = new Map<string, string>();
const storage = {
  getItem: (name: string) => saved.get(name) ?? null,
  setItem: (name: string, value: string) => {
    saved.set(name, value);
  },
  removeItem: (name: string) => {
    saved.delete(name);
  },
};

beforeEach(() => {
  saved.clear();
  // Test the public defaults even in a checkout with local demo overrides.
  vi.stubEnv("VITE_MMO_DEFAULT_LAYOUT_SHAPE", "");
  vi.stubEnv("VITE_MMO_DEFAULT_EXPERIMENTAL_V4", "");
  vi.stubEnv("VITE_MMO_DEFAULT_SEPARATE_INDEPENDENT_GROUPS", "");
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("window", { localStorage: storage });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("operating-point layout preferences default off and persist validated values", async () => {
  const { usePreferences } = await import("./preferences");
  await usePreferences.persist.rehydrate();
  const initial = usePreferences.getInitialState();
  expect(initial.useOperatingPoint).toBe(false);
  expect(initial.voltageInfluence).toBe("balanced");
  expect(initial.showNodeVoltages).toBe(false);
  expect(initial.maxDeviceRows).toBeNull();
  expect(initial.lastCustomMaxDeviceRows).toBeNull();
  expect(initial.rowLimitMode).toBe("soft");
  expect(initial.layoutShape).toBe("legacy");

  usePreferences.getState().setUseOperatingPoint(true);
  usePreferences.getState().setVoltageInfluence("high");
  usePreferences.getState().setShowNodeVoltages(true);
  usePreferences.getState().setMaxDeviceRows(6);
  usePreferences.getState().setRowLimitMode("strict");

  expect(usePreferences.getState()).toMatchObject({
    useOperatingPoint: true,
    voltageInfluence: "high",
    showNodeVoltages: true,
    maxDeviceRows: 6,
    rowLimitMode: "strict",
  });

  const written = JSON.parse(saved.get(KEY)!) as { version: number; state: Record<string, unknown> };
  expect(written.version).toBe(5);
  expect(written.state).toMatchObject({
    useOperatingPoint: true,
    voltageInfluence: "high",
    showNodeVoltages: true,
    maxDeviceRows: 6,
    lastCustomMaxDeviceRows: 6,
    layoutShape: "custom",
    rowLimitMode: "strict",
  });
  // Electrical data is never stored in global preferences.
  const serialized = saved.get(KEY)!;
  expect(serialized).not.toContain("nodeVoltages");
  expect(serialized).not.toContain("mmo-chip-op:");
  expect(serialized).not.toContain("dcSetupConfig");

  // Invalid enum/row values are rejected by setters.
  usePreferences.getState().setVoltageInfluence("extreme" as never);
  expect(usePreferences.getState().voltageInfluence).toBe("balanced");
  usePreferences.getState().setRowLimitMode("loose" as never);
  expect(usePreferences.getState().rowLimitMode).toBe("soft");
  for (const bad of [0, -1, 2.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    usePreferences.getState().setMaxDeviceRows(bad);
    expect(usePreferences.getState().maxDeviceRows).toBeNull();
  }
  usePreferences.getState().setMaxDeviceRows(4);
  expect(usePreferences.getState().maxDeviceRows).toBe(4);

  // Restore a valid snapshot.
  usePreferences.getState().setMaxDeviceRows(9);
  usePreferences.getState().setRowLimitMode("strict");
  const snapshot = saved.get(KEY)!;
  usePreferences.setState({
    useOperatingPoint: false,
    voltageInfluence: "balanced",
    showNodeVoltages: false,
    maxDeviceRows: null,
    rowLimitMode: "soft",
  });
  saved.set(KEY, snapshot);
  await usePreferences.persist.rehydrate();
  expect(usePreferences.getState()).toMatchObject({
    maxDeviceRows: 9,
    rowLimitMode: "strict",
  });
});

test("legacy preferences without OP keys migrate to safe defaults", async () => {
  saved.set(
    KEY,
    JSON.stringify({
      version: 2,
      state: { netColor: "#ffffff", netLabelStepPx: 160 },
    }),
  );
  const { usePreferences } = await import("./preferences");
  await usePreferences.persist.rehydrate();
  expect(usePreferences.getState()).toMatchObject({
    useOperatingPoint: false,
    voltageInfluence: "balanced",
    showNodeVoltages: false,
    maxDeviceRows: null,
    lastCustomMaxDeviceRows: null,
    layoutShape: "legacy",
    rowLimitMode: "soft",
  });
});

test("v2 migration preserves valid OP values and sanitizes invalid ones", async () => {
  saved.set(
    KEY,
    JSON.stringify({
      version: 2,
      state: {
        useOperatingPoint: true,
        voltageInfluence: "low",
        showNodeVoltages: true,
        maxDeviceRows: 5,
        rowLimitMode: "strict",
      },
    }),
  );
  const { usePreferences } = await import("./preferences");
  await usePreferences.persist.rehydrate();
  expect(usePreferences.getState()).toMatchObject({
    useOperatingPoint: true,
    voltageInfluence: "low",
    showNodeVoltages: true,
    maxDeviceRows: 5,
    lastCustomMaxDeviceRows: 5,
    layoutShape: "custom",
    rowLimitMode: "strict",
  });

  saved.set(
    KEY,
    JSON.stringify({
      version: 2,
      state: {
        useOperatingPoint: "yes",
        voltageInfluence: "extreme",
        showNodeVoltages: 1,
        maxDeviceRows: 2.5,
        rowLimitMode: "loose",
      },
    }),
  );
  await usePreferences.persist.rehydrate();
  expect(usePreferences.getState()).toMatchObject({
    useOperatingPoint: false,
    voltageInfluence: "balanced",
    showNodeVoltages: false,
    maxDeviceRows: null,
    lastCustomMaxDeviceRows: null,
    layoutShape: "legacy",
    rowLimitMode: "soft",
  });
});

test("current-schema hydration also sanitizes malformed OP preference values", async () => {
  saved.set(
    KEY,
    JSON.stringify({
      version: 3,
      state: {
        useOperatingPoint: "true",
        voltageInfluence: "invalid",
        showNodeVoltages: "true",
        maxDeviceRows: -3,
        rowLimitMode: "strictly",
      },
    }),
  );
  const { usePreferences } = await import("./preferences");
  await usePreferences.persist.rehydrate();
  expect(usePreferences.getState()).toMatchObject({
    useOperatingPoint: false,
    voltageInfluence: "balanced",
    showNodeVoltages: false,
    maxDeviceRows: null,
    lastCustomMaxDeviceRows: null,
    layoutShape: "legacy",
    rowLimitMode: "soft",
  });

  saved.set(
    KEY,
    JSON.stringify({
      version: 3,
      state: {
        useOperatingPoint: true,
        voltageInfluence: "high",
        showNodeVoltages: true,
        maxDeviceRows: 12,
        rowLimitMode: "strict",
      },
    }),
  );
  await usePreferences.persist.rehydrate();
  expect(usePreferences.getState()).toMatchObject({
    useOperatingPoint: true,
    voltageInfluence: "high",
    showNodeVoltages: true,
    maxDeviceRows: 12,
    lastCustomMaxDeviceRows: 12,
    layoutShape: "custom",
    rowLimitMode: "strict",
  });
});
