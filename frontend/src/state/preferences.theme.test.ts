import { expect, test, vi } from "vitest";

test("site theme defaults to dark, persists light, and restores legacy prefs", async () => {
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
    // Legacy v2 snapshot predating siteTheme must hydrate as Dark.
    saved.set(
      key,
      JSON.stringify({
        version: 2,
        state: { savedViewports: {}, netColor: "#ffffff" }
      })
    );
    const { usePreferences } = await import("./preferences");
    expect(usePreferences.getState().siteTheme).toBe("dark");

    usePreferences.getState().setSiteTheme("light");
    expect(usePreferences.getState().siteTheme).toBe("light");
    const written = JSON.parse(saved.get(key)!) as {
      state: { siteTheme: string };
    };
    expect(written.state.siteTheme).toBe("light");

    // A saved Light preference survives a cleared store + rehydrate.
    const snapshot = saved.get(key)!;
    usePreferences.setState({ siteTheme: "dark" });
    saved.set(key, snapshot);
    await usePreferences.persist.rehydrate();
    expect(usePreferences.getState().siteTheme).toBe("light");

    // Anything other than the exact "light" value falls back to Dark.
    usePreferences.getState().setSiteTheme("bogus" as "dark" | "light");
    expect(usePreferences.getState().siteTheme).toBe("dark");
  } finally {
    vi.unstubAllGlobals();
  }
});
