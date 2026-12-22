import { expect, test, vi } from "vitest";

test("remoteCursorsVisible defaults on and persists with the preferences store", async () => {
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
    expect(usePreferences.getState().remoteCursorsVisible).toBe(true);

    usePreferences.getState().setRemoteCursorsVisible(false);
    const snapshot = saved.get(key)!;
    const state = (JSON.parse(snapshot) as { state: Record<string, unknown> }).state;
    expect(state.remoteCursorsVisible).toBe(false);

    usePreferences.setState({ remoteCursorsVisible: true });
    saved.set(key, snapshot);
    await usePreferences.persist.rehydrate();
    expect(usePreferences.getState().remoteCursorsVisible).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});
