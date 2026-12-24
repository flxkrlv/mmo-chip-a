import { expect, test, vi } from "vitest";

test("language defaults to en, persists ru, restores it and rejects unknown codes", async () => {
  const key = "mmo-chip-preferences";
  const saved = new Map<string, string>();
  const storage = {
    getItem: (name: string) => saved.get(name) ?? null,
    setItem: (name: string, value: string) => saved.set(name, value),
    removeItem: (name: string) => saved.delete(name)
  };
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("window", { localStorage: storage });
  try {
    // Legacy snapshot predating `language` hydrates as English.
    saved.set(
      key,
      JSON.stringify({
        version: 2,
        state: { savedViewports: {}, netColor: "#ffffff" }
      })
    );
    const { usePreferences } = await import("./preferences");
    expect(usePreferences.getState().language).toBe("en");

    usePreferences.getState().setLanguage("ru");
    expect(usePreferences.getState().language).toBe("ru");
    const written = JSON.parse(saved.get(key)!) as { state: { language: string } };
    expect(written.state.language).toBe("ru");

    // A persisted Russian preference survives rehydrate.
    const snapshot = saved.get(key)!;
    usePreferences.setState({ language: "en" });
    saved.set(key, snapshot);
    await usePreferences.persist.rehydrate();
    expect(usePreferences.getState().language).toBe("ru");

    usePreferences.getState().setLanguage("klingon");
    expect(usePreferences.getState().language).toBe("en");
  } finally {
    vi.unstubAllGlobals();
  }
});
