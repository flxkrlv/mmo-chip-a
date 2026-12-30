import { afterEach, beforeEach, expect, test, vi } from "vitest";

const KEY = "mmo-chip-preferences";
const INTERACTIVE_KEY = "mmo-chip-interactive-schematic";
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
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("window", { localStorage: storage });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

test("local env default applies to fresh settings only and never enables OP", async () => {
  vi.stubEnv("VITE_MMO_DEFAULT_LAYOUT_SHAPE", "analog");
  vi.resetModules();
  const { usePreferences } = await import("./preferences");
  await usePreferences.persist.rehydrate();
  expect(usePreferences.getState().layoutShape).toBe("analog");
  expect(usePreferences.getState().useOperatingPoint).toBe(false);
  expect(usePreferences.getState().maxDeviceRows).toBeNull();
  expect(usePreferences.getState().lastCustomMaxDeviceRows).toBeNull();

  // Saved legacy settings are not overridden by the fresh-install env default.
  saved.set(
    KEY,
    JSON.stringify({
      version: 3,
      state: {
        netColor: "#ffffff",
        maxDeviceRows: 7,
        rowLimitMode: "strict",
      },
    }),
  );
  saved.set(
    INTERACTIVE_KEY,
    JSON.stringify({
      state: { layouts: { manual: { positions: { M1: { x: 10, y: 20 } }, locked: { M1: true } } } },
      version: 3,
    }),
  );
  const manualBefore = saved.get(INTERACTIVE_KEY);
  await usePreferences.persist.rehydrate();
  expect(usePreferences.getState()).toMatchObject({
    layoutShape: "custom",
    maxDeviceRows: 7,
    lastCustomMaxDeviceRows: 7,
    rowLimitMode: "strict",
    useOperatingPoint: false,
  });
  // Manual schematic positions are a separate store and stay untouched.
  expect(saved.get(INTERACTIVE_KEY)).toBe(manualBefore);
});

test("Custom limit is remembered separately and invalid layoutShape normalizes safely", async () => {
  vi.stubEnv("VITE_MMO_DEFAULT_LAYOUT_SHAPE", "");
  vi.resetModules();
  const { usePreferences } = await import("./preferences");
  await usePreferences.persist.rehydrate();
  expect(usePreferences.getState().layoutShape).toBe("legacy");

  usePreferences.getState().setMaxDeviceRows(5);
  expect(usePreferences.getState().layoutShape).toBe("custom");
  expect(usePreferences.getState().maxDeviceRows).toBe(5);
  expect(usePreferences.getState().lastCustomMaxDeviceRows).toBe(5);

  usePreferences.getState().setRowLimitMode("strict");
  usePreferences.getState().setLayoutShape("analog");
  expect(usePreferences.getState()).toMatchObject({
    layoutShape: "analog",
    maxDeviceRows: null,
    lastCustomMaxDeviceRows: 5,
    rowLimitMode: "strict",
  });
  usePreferences.getState().setLayoutShape("custom");
  expect(usePreferences.getState()).toMatchObject({
    layoutShape: "custom",
    maxDeviceRows: 5,
    lastCustomMaxDeviceRows: 5,
    rowLimitMode: "strict",
  });

  saved.set(
    KEY,
    JSON.stringify({
      version: 4,
      state: {
        layoutShape: "bogus",
        maxDeviceRows: "7",
        lastCustomMaxDeviceRows: 2.5,
        rowLimitMode: "loose",
        useOperatingPoint: "yes",
      },
    }),
  );
  await usePreferences.persist.rehydrate();
  expect(usePreferences.getState()).toMatchObject({
    layoutShape: "legacy",
    maxDeviceRows: null,
    lastCustomMaxDeviceRows: null,
    rowLimitMode: "soft",
    useOperatingPoint: false,
  });
});
