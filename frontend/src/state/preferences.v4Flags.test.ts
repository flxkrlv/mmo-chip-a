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
  // Keep public-default assertions independent of a developer's local .env.local.
  vi.stubEnv("VITE_MMO_DEFAULT_SEPARATE_INDEPENDENT_GROUPS", "");
  vi.stubEnv("VITE_MMO_DEFAULT_EXPERIMENTAL_V4", "");
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("window", { localStorage: storage });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

test("v4 overlay and grouping flags default off, are independent and persist", async () => {
  const { usePreferences } = await import("./preferences");
  await usePreferences.persist.rehydrate();
  const initial = usePreferences.getState();
  expect(initial).toMatchObject({
    showOperatingRegions: false,
    colorByOperatingRegion: false,
    separateIndependentGroups: false,
    experimentalV4: false,
  });

  initial.setShowOperatingRegions(true);
  expect(usePreferences.getState()).toMatchObject({
    showOperatingRegions: true,
    colorByOperatingRegion: false,
    showNodeVoltages: false,
    useOperatingPoint: false,
  });
  usePreferences.getState().setColorByOperatingRegion(true);
  usePreferences.getState().setShowNodeVoltages(true);
  usePreferences.getState().setUseOperatingPoint(true);
  expect(usePreferences.getState()).toMatchObject({
    showOperatingRegions: true,
    colorByOperatingRegion: true,
    showNodeVoltages: true,
    useOperatingPoint: true,
  });
  usePreferences.getState().setShowNodeVoltages(false);
  usePreferences.getState().setUseOperatingPoint(false);
  expect(usePreferences.getState()).toMatchObject({
    showOperatingRegions: true,
    colorByOperatingRegion: true,
  });
  usePreferences.getState().setSeparateIndependentGroups(true);
  usePreferences.getState().setExperimentalV4(true);

  const written = JSON.parse(saved.get(KEY)!) as {
    version: number;
    state: Record<string, unknown>;
  };
  expect(written.version).toBe(5);
  expect(written.state).toMatchObject({
    showOperatingRegions: true,
    colorByOperatingRegion: true,
    separateIndependentGroups: true,
    experimentalV4: true,
  });

  // Non-boolean values passed to setters resolve to false.
  usePreferences.getState().setShowOperatingRegions("true" as never);
  usePreferences.getState().setColorByOperatingRegion(1 as never);
  usePreferences.getState().setSeparateIndependentGroups("yes" as never);
  usePreferences.getState().setExperimentalV4(1 as never);
  expect(usePreferences.getState()).toMatchObject({
    showOperatingRegions: false,
    colorByOperatingRegion: false,
    separateIndependentGroups: false,
    experimentalV4: false,
  });
});

test("v4 schema migration and malformed stored values sanitize flags safely", async () => {
  saved.set(
    KEY,
    JSON.stringify({
      version: 4,
      state: { showOperatingRegions: "yes", colorByOperatingRegion: 1 },
    }),
  );
  const { usePreferences } = await import("./preferences");
  await usePreferences.persist.rehydrate();
  expect(usePreferences.getState()).toMatchObject({
    showOperatingRegions: false,
    colorByOperatingRegion: false,
    separateIndependentGroups: false,
    experimentalV4: false,
  });

  saved.set(
    KEY,
    JSON.stringify({
      version: 5,
      state: {
        showOperatingRegions: true,
        colorByOperatingRegion: false,
        separateIndependentGroups: true,
        experimentalV4: false,
      },
    }),
  );
  await usePreferences.persist.rehydrate();
  expect(usePreferences.getState()).toMatchObject({
    showOperatingRegions: true,
    colorByOperatingRegion: false,
    separateIndependentGroups: true,
    experimentalV4: false,
  });
  // OP data never belongs to preferences.
  expect(saved.get(KEY)).not.toContain("nodeVoltages");
  expect(saved.get(KEY)).not.toContain("operatingRegion");
});

test("local env enables v4 flags for fresh installs only", async () => {
  vi.stubEnv("VITE_MMO_DEFAULT_SEPARATE_INDEPENDENT_GROUPS", "1");
  vi.stubEnv("VITE_MMO_DEFAULT_EXPERIMENTAL_V4", "true");
  vi.resetModules();
  const { usePreferences } = await import("./preferences");
  await usePreferences.persist.rehydrate();
  expect(usePreferences.getState()).toMatchObject({
    separateIndependentGroups: true,
    experimentalV4: true,
    showOperatingRegions: false,
    colorByOperatingRegion: false,
    useOperatingPoint: false,
  });

  // Saved old settings are not overridden by fresh-install env defaults.
  saved.set(
    KEY,
    JSON.stringify({ version: 4, state: { netColor: "#ffffff" } }),
  );
  await usePreferences.persist.rehydrate();
  expect(usePreferences.getState()).toMatchObject({
    separateIndependentGroups: false,
    experimentalV4: false,
  });

  vi.stubEnv("VITE_MMO_DEFAULT_SEPARATE_INDEPENDENT_GROUPS", "");
  vi.stubEnv("VITE_MMO_DEFAULT_EXPERIMENTAL_V4", "off");
  saved.clear();
  vi.resetModules();
  const fresh = await import("./preferences");
  await fresh.usePreferences.persist.rehydrate();
  expect(fresh.usePreferences.getState()).toMatchObject({
    separateIndependentGroups: false,
    experimentalV4: false,
  });
});
