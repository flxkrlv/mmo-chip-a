import { expect, test } from "vitest";
import { DARK_THEME, EXPORT_THEME, LIGHT_THEME, resolveTheme } from "./theme";

test("waveform display themes follow workspace mode while export stays white", () => {
  expect(resolveTheme("dark")).toBe(DARK_THEME);
  expect(resolveTheme("light")).toBe(LIGHT_THEME);
  expect(resolveTheme(undefined)).toBe(DARK_THEME);

  expect(EXPORT_THEME.background).toBe("#ffffff");
  expect(EXPORT_THEME.surface).toBe("#ffffff");
  expect(EXPORT_THEME.text).toBe("#1a1a1a");
  expect(EXPORT_THEME.background).not.toBe(DARK_THEME.background);
  expect(EXPORT_THEME.background).not.toBe(LIGHT_THEME.background);
  expect(EXPORT_THEME).not.toBe(DARK_THEME);
  expect(EXPORT_THEME).not.toBe(LIGHT_THEME);

  // Resolving a display theme never mutates the shared palette objects.
  const darkBefore = { ...DARK_THEME };
  const lightBefore = { ...LIGHT_THEME };
  resolveTheme("light");
  resolveTheme("dark");
  expect(DARK_THEME).toEqual(darkBefore);
  expect(LIGHT_THEME).toEqual(lightBefore);
});
