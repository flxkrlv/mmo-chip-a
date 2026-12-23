import { expect, test, vi } from "vitest";

test("ruler color defaults to amber, validates, and persists", async () => {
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
    expect(initial.rulerColor).toBe("#ffd966");

    initial.setRulerColor("#ABCDEF");
    expect(usePreferences.getState().rulerColor).toBe("#abcdef");

    initial.setRulerColor("not-a-color");
    expect(usePreferences.getState().rulerColor).toBe("#abcdef");
    initial.setRulerColor("#fff");
    expect(usePreferences.getState().rulerColor).toBe("#abcdef");

    const snapshot = saved.get(key)!;
    const state = (JSON.parse(snapshot) as { state: Record<string, unknown> }).state;
    expect(state.rulerColor).toBe("#abcdef");

    // Old persisted prefs without rulerColor get the amber default.
    usePreferences.setState({ rulerColor: "#ffd966" });
    saved.set(key, JSON.stringify({ version: 2, state: { netLabelColor: "#ffffff" } }));
    await usePreferences.persist.rehydrate();
    expect(usePreferences.getState().rulerColor).toBe("#ffd966");
  } finally {
    vi.unstubAllGlobals();
  }
});
