import { readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import {
  applyWorkspaceTheme,
  DARK_WORKSPACE_THEME,
  fallbackWorkspaceTheme,
  getWorkspaceTheme,
  LIGHT_WORKSPACE_THEME,
  refreshWorkspaceTheme,
  resetWorkspaceThemeForTests,
  subscribeWorkspaceTheme,
  WORKSPACE_THEME_TOKENS
} from "./workspaceTheme";

afterEach(() => {
  resetWorkspaceThemeForTests();
  vi.unstubAllGlobals();
});

test("fallback palettes mirror the semantic tokens in tokens.css", () => {
  const css = readFileSync(new URL("../styles/tokens.css", import.meta.url), "utf8");

  function declarations(block: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const match of block.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
      out[match[1]] = match[2].trim().replace(/\s+/g, " ");
    }
    return out;
  }

  function blockAt(selector: string): string {
    const start = css.indexOf(`${selector} {`);
    if (start === -1) throw new Error(`missing CSS block ${selector}`);
    const end = css.indexOf("}", start);
    if (end === -1) throw new Error(`unterminated CSS block ${selector}`);
    return css.slice(start, end);
  }

  function resolve(value: string | undefined, vars: Record<string, string>, depth = 0): string {
    if (value === undefined || depth > 8) return "";
    const ref = /^var\((--[\w-]+)\)$/.exec(value);
    if (!ref) return value;
    return resolve(vars[ref[1]], vars, depth + 1);
  }

  const root = declarations(blockAt(":root"));
  const dark = { ...root, ...declarations(blockAt(".dark")) };

  const fields = Object.keys(DARK_WORKSPACE_THEME).filter((key) => key !== "mode").sort();
  expect(Object.keys(WORKSPACE_THEME_TOKENS).sort()).toEqual(fields);

  for (const [field, cssVar] of Object.entries(WORKSPACE_THEME_TOKENS)) {
    const key = field as keyof typeof LIGHT_WORKSPACE_THEME;
    expect(LIGHT_WORKSPACE_THEME[key], `light ${cssVar}`).toBe(resolve(root[cssVar], root));
    expect(DARK_WORKSPACE_THEME[key], `dark ${cssVar}`).toBe(resolve(dark[cssVar], dark));
  }

  expect(fallbackWorkspaceTheme("light")).toBe(LIGHT_WORKSPACE_THEME);
  expect(fallbackWorkspaceTheme("dark")).toBe(DARK_WORKSPACE_THEME);
});

test("applyWorkspaceTheme toggles html.dark, caches CSS reads, and notifies only on change", () => {
  const classes = new Set<string>();
  const toggle = vi.fn((name: string, force?: boolean) => {
    if (force === undefined) {
      if (classes.has(name)) classes.delete(name);
      else classes.add(name);
      return classes.has(name);
    }
    if (force) classes.add(name);
    else classes.delete(name);
    return force;
  });
  const css: Record<string, string> = {
    "--canvas-background": "#f4f2ec",
    "--grid-minor": "rgba(28, 28, 26, 0.055)",
    "--schematic-wire": "#224466"
  };
  const getPropertyValue = vi.fn((name: string) => css[name] ?? "");
  const getComputedStyle = vi.fn(() => ({ getPropertyValue }));

  vi.stubGlobal("document", { documentElement: { classList: { toggle } } });
  vi.stubGlobal("getComputedStyle", getComputedStyle);

  const tokenCount = Object.keys(WORKSPACE_THEME_TOKENS).length;
  expect(getWorkspaceTheme()).toBe(DARK_WORKSPACE_THEME);

  const seen: string[] = [];
  const unsubscribe = subscribeWorkspaceTheme(() => seen.push(getWorkspaceTheme().mode));

  const light = applyWorkspaceTheme("light");
  expect(light.mode).toBe("light");
  expect(light.canvasBackground).toBe("#f4f2ec");
  expect(light.gridMinor).toBe("rgba(28, 28, 26, 0.055)");
  expect(light.schematicWire).toBe("#224466");
  expect(light.gridMajor).toBe(LIGHT_WORKSPACE_THEME.gridMajor);
  expect(toggle).toHaveBeenCalledWith("dark", false);
  expect(classes.has("dark")).toBe(false);
  expect(getComputedStyle).toHaveBeenCalledTimes(1);
  expect(getPropertyValue).toHaveBeenCalledTimes(tokenCount);
  expect(seen).toEqual(["light"]);

  // Draw loops read the cached snapshot: no extra computed-style traffic.
  for (let i = 0; i < 25; i++) {
    expect(getWorkspaceTheme().canvasBackground).toBe("#f4f2ec");
  }
  expect(getComputedStyle).toHaveBeenCalledTimes(1);
  expect(getPropertyValue).toHaveBeenCalledTimes(tokenCount);

  // Re-applying the same palette does not churn subscribers.
  applyWorkspaceTheme("light");
  expect(seen).toEqual(["light"]);

  // Refreshing picks up changed tokens for the active mode.
  css["--schematic-wire"] = "#335577";
  const refreshed = refreshWorkspaceTheme();
  expect(refreshed.mode).toBe("light");
  expect(refreshed.schematicWire).toBe("#335577");
  expect(seen).toEqual(["light", "light"]);

  // Missing CSS tokens fall back to the built-in palette.
  for (const key of Object.keys(css)) delete css[key];
  const dark = applyWorkspaceTheme("dark");
  expect(dark).toEqual(DARK_WORKSPACE_THEME);
  expect(toggle).toHaveBeenCalledWith("dark", true);
  expect(classes.has("dark")).toBe(true);
  expect(seen).toEqual(["light", "light", "dark"]);

  unsubscribe();
  refreshWorkspaceTheme("light");
  expect(seen).toEqual(["light", "light", "dark"]);
  expect(classes.has("dark")).toBe(false);
});
