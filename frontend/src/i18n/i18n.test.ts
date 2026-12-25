import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  LANGUAGES,
  applyLanguageToDocument,
  checkDictionaryParity,
  clearMissingKeys,
  flattenResources,
  getLanguageMeta,
  getLanguages,
  getMissingKeys,
  isLanguageCode,
  isRegisteredLanguage,
  registerLanguage,
  resetRegisteredLanguages,
  translate
} from "./index";
import { usePreferences } from "../state/preferences";
import {
  applyParsedSettings,
  collectUserSettings,
  parseSettingsFile
} from "../lib/userSettingsFile";
import { LanguageSelect } from "../components/LanguageSelect";

const initialPreferences = usePreferences.getInitialState();

beforeEach(() => {
  clearMissingKeys();
  resetRegisteredLanguages();
  usePreferences.setState(initialPreferences, true);
});

afterEach(() => {
  clearMissingKeys();
  resetRegisteredLanguages();
  usePreferences.setState(initialPreferences, true);
});

describe("Gate 8 i18n runtime", () => {
  it("EN/RU dictionaries have exact leaf parity and no empty values", () => {
    expect(checkDictionaryParity("ru")).toEqual({
      missingInLanguage: [],
      extraInLanguage: [],
      emptyValues: []
    });
    const en = flattenResources("en");
    const ru = flattenResources("ru");
    expect(Object.keys(en).length).toBeGreaterThan(400);
    expect(Object.keys(ru)).toEqual(Object.keys(en));
  });

  it("translates namespaces, interpolates parameters and keeps technical identifiers", () => {
    expect(translate("en", "settings:title")).toBe("Settings");
    expect(translate("ru", "settings:title")).toBe("Настройки");
    expect(translate("en", "images:showing", { shown: 3, total: 9 })).toBe("showing 3 of 9");
    expect(translate("ru", "images:showing", { shown: 3, total: 9 })).toBe("показано 3 из 9");
    expect(translate("ru", "workspace:registration.formula")).toContain("T(p) = pivot + scale");
    expect(translate("ru", "settings:appearance.step")).toBe("шаг");
    expect(translate("en", "images:formats")).toContain("PNG");
    expect(translate("ru", "workspace:stitch.fullResolution")).toBe("Исходное разрешение");
    expect(
      translate("ru", "settings:importExport.applied", { applied: 2, skipped: 1 })
    ).toBe("Применено настроек: 2, пропущено: 1.");
  });

  it("pluralizes via Intl.PluralRules for EN and RU and interpolates count", () => {
    expect(translate("en", "images:status.images", { count: 1 })).toBe("1 image");
    expect(translate("en", "images:status.images", { count: 5 })).toBe("5 images");
    expect(translate("ru", "images:status.images", { count: 1 })).toBe("1 изображение");
    expect(translate("ru", "images:status.images", { count: 3 })).toBe("3 изображения");
    expect(translate("ru", "images:status.images", { count: 5 })).toBe("5 изображений");
    expect(translate("ru", "library:status.chips", { count: 11 })).toBe("11 чипов");
    expect(getMissingKeys()).toEqual([]);
  });

  it("missing active-language keys fall back to English and are recorded", () => {
    registerLanguage(
      "de",
      { label: "German", nativeLabel: "Deutsch", dir: "ltr" },
      { common: { actions: { cancel: "Abbrechen" } } }
    );
    clearMissingKeys();
    expect(translate("de", "common:actions.cancel")).toBe("Abbrechen");
    expect(translate("de", "settings:title")).toBe("Settings");
    expect(getMissingKeys()).toContain("de:settings:title");
    expect(translate("de", "settings:missing.entirely")).toBe("settings:missing.entirely");
    expect(getMissingKeys()).toContain("de:settings:missing.entirely");
    expect(isRegisteredLanguage("de")).toBe(true);
    expect(translate("xx", "common:actions.ok")).toBe("OK");
  });

  it("registers and resets extra languages and exposes metadata", () => {
    expect(getLanguages().map((meta) => meta.code)).toEqual(
      expect.arrayContaining(["en", "ru"])
    );
    expect(isLanguageCode("ru")).toBe(true);
    expect(isLanguageCode("de")).toBe(false);
    registerLanguage("pt-BR", { label: "Portuguese (Brazil)", nativeLabel: "Português", dir: "ltr" }, {});
    expect(getLanguages().some((meta) => meta.code === "pt-BR" && meta.nativeLabel === "Português")).toBe(true);
    expect(() => registerLanguage("BAD CODE", { label: "x", nativeLabel: "x", dir: "ltr" }, {})).toThrow();
    expect(getLanguageMeta("missing").code).toBe("en");
    resetRegisteredLanguages();
    expect(isRegisteredLanguage("pt-BR")).toBe(false);
    expect(getLanguages().map((meta) => meta.code)).toEqual(Object.keys(LANGUAGES));
  });

  it("applies language metadata to the document safely", () => {
    const previous = globalThis.document;
    const attrs = { lang: "", dir: "" };
    (globalThis as unknown as { document?: unknown }).document = {
      documentElement: attrs
    };
    try {
      applyLanguageToDocument("ru");
      expect(attrs).toEqual({ lang: "ru", dir: "ltr" });
      applyLanguageToDocument("unknown");
      expect(attrs.lang).toBe("en");
    } finally {
      (globalThis as unknown as { document?: unknown }).document = previous;
    }
  });
});

describe("Gate 8 persisted language preference", () => {
  it("falls back to English for invalid language codes in preferences", () => {
    expect(usePreferences.getState().language).toBe("en");
    usePreferences.getState().setLanguage("ru");
    expect(usePreferences.getState().language).toBe("ru");
    usePreferences.getState().setLanguage("not-a-language");
    expect(usePreferences.getState().language).toBe("en");
  });

  it("exports and imports the language setting through the v2 settings file", () => {
    usePreferences.getState().setLanguage("ru");
    const file = collectUserSettings({ groups: ["appearance"] });
    expect(file.settings.language).toBe("ru");
    usePreferences.getState().setLanguage("en");

    const parsed = parseSettingsFile("settings.json", JSON.stringify(file));
    expect(parsed.entries.find((entry) => entry.key === "language")).toMatchObject({
      status: "valid",
      group: "appearance",
      value: "ru"
    });
    const result = applyParsedSettings(parsed, { keys: new Set(["language"]) });
    expect(result.applied).toContain("language");
    expect(usePreferences.getState().language).toBe("ru");
  });

  it("renders language options from the registry in the language picker", () => {
    const html = renderToStaticMarkup(createElement(LanguageSelect));
    expect(html).toContain("Language");
    expect(html).toContain("Русский");
    expect(html).toContain("English");
    registerLanguage(
      "de",
      { label: "German", nativeLabel: "Deutsch", dir: "ltr" },
      {}
    );
    const withGerman = renderToStaticMarkup(createElement(LanguageSelect));
    expect(withGerman).toContain("Deutsch");
  });
});
