import { expect, test, vi } from "vitest";

const GRID_KEYS = [
  "snapGridOn",
  "snapGridProfiles",
  "snapGridUm",
  "snapGridUnit",
  "snapGridVisible"
];

test("grid preferences default, clamp and persist with exactly five grid keys", async () => {
  const key = "mmo-chip-preferences";
  const saved = new Map([[key, JSON.stringify({ version: 2, state: {} })]]);
  const storage = {
    getItem: (name: string) => saved.get(name) ?? null,
    setItem: (name: string, value: string) => saved.set(name, value),
    removeItem: (name: string) => saved.delete(name)
  };
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("window", { localStorage: storage });
  try {
    const { usePreferences } = await import("./preferences");
    const initial = usePreferences.getState();
    expect(initial.snapGridUm).toBe(0);
    expect(initial.snapGridVisible).toBe(false);
    expect(initial.snapGridOn).toBe(true);
    expect(initial.snapGridUnit).toBe("um");
    expect(initial.snapGridProfiles).toEqual([1, 10, 100]);

    initial.setSnapGridUm(0.25);
    initial.setSnapGridVisible(true);
    initial.setSnapGridOn(false);
    initial.setSnapGridUnit("px");
    initial.addSnapGridProfile(0.5);

    const snapshot = saved.get(key)!;
    const state = (JSON.parse(snapshot) as { state: Record<string, unknown> }).state;
    const gridKeys = Object.keys(state).filter((k) =>
      k.toLowerCase().includes("grid")
    );
    expect(gridKeys.sort()).toEqual(GRID_KEYS);
    expect(state).toMatchObject({
      snapGridUm: 0.25,
      snapGridVisible: true,
      snapGridOn: false,
      snapGridUnit: "px",
      snapGridProfiles: [0.5, 1, 10, 100]
    });

    // Restore a saved snapshot into a cleared store.
    usePreferences.setState({
      snapGridUm: 0,
      snapGridVisible: false,
      snapGridOn: true,
      snapGridUnit: "um",
      snapGridProfiles: [1, 10, 100]
    });
    saved.set(key, snapshot);
    await usePreferences.persist.rehydrate();
    expect(usePreferences.getState()).toMatchObject({
      snapGridUm: 0.25,
      snapGridVisible: true,
      snapGridOn: false,
      snapGridUnit: "px",
      snapGridProfiles: [0.5, 1, 10, 100]
    });
  } finally {
    vi.unstubAllGlobals();
  }
});
