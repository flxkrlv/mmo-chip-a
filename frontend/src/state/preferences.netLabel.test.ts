import { expect, test, vi } from "vitest";

test("net label preferences default, clamp and persist", async () => {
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
    expect(initial.showTermNetIds).toBe(false);
    expect(initial.netLabelColor).toBe("#ffffff");
    expect(initial.netLabelStepPx).toBe(160);

    initial.setNetLabelColor("#fbbf24");
    initial.setNetLabelStepPx(123.6);
    expect(usePreferences.getState().netLabelColor).toBe("#fbbf24");
    expect(usePreferences.getState().netLabelStepPx).toBe(124);

    initial.setNetLabelStepPx(10);
    expect(usePreferences.getState().netLabelStepPx).toBe(40);
    initial.setNetLabelStepPx(9999);
    expect(usePreferences.getState().netLabelStepPx).toBe(800);
    initial.setNetLabelStepPx(Number.NaN);
    expect(usePreferences.getState().netLabelStepPx).toBe(160);
    initial.setNetLabelStepPx(160);

    const snapshot = saved.get(key)!;
    const state = (JSON.parse(snapshot) as { state: Record<string, unknown> }).state;
    expect(state).toMatchObject({
      showTermNetIds: false,
      netLabelColor: "#fbbf24",
      netLabelStepPx: 160
    });

    // Restore a saved snapshot into a cleared store.
    usePreferences.setState({
      netLabelColor: "#ffffff",
      netLabelStepPx: 160,
      showTermNetIds: false
    });
    saved.set(key, snapshot);
    await usePreferences.persist.rehydrate();
    expect(usePreferences.getState()).toMatchObject({
      netLabelColor: "#fbbf24",
      netLabelStepPx: 160,
      showTermNetIds: false
    });
  } finally {
    vi.unstubAllGlobals();
  }
});
