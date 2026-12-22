import { expect, test, vi } from "vitest";

test("ERC overrides persist separately per die and old preferences use defaults", async () => {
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
    const { usePreferences } = await import("../../state/preferences");
    const rule = "physical.dangling-via";
    expect(usePreferences.getState().ercByDie).toEqual({});
    usePreferences.getState().setErcRule("one", rule, { enabled: false });
    usePreferences.getState().setErcRule("two", rule, { severity: "info" });
    usePreferences.getState().setErcRule("one", rule, { thresholdPx: 19 });
    const snapshot = saved.get(key)!;
    usePreferences.setState({ ercByDie: {} });
    saved.set(key, snapshot);
    await usePreferences.persist.rehydrate();
    expect(usePreferences.getState().ercByDie).toEqual({
      one: { [rule]: { enabled: false, thresholdPx: 19 } },
      two: { [rule]: { severity: "info" } }
    });
  } finally {
    vi.unstubAllGlobals();
  }
});
