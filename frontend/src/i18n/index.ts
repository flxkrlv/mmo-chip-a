/**
 * Lightweight i18n runtime for Gate 8 (EN/RU, extensible).
 *
 * - Namespaced JSON dictionaries live under `frontend/src/i18n/<lang>/<namespace>.json`.
 * - Keys are typed from the English dictionaries (`TranslationKey`).
 * - Missing active-language keys fall back to English, then to the key itself;
 *   every miss is recorded for the missing-key check/test tooling.
 * - Interpolation: `{{name}}`.
 * - Pluralization: pass `{ count }`; runtime selects `<key>_<one|few|many|other>`
 *   with `Intl.PluralRules`, falling back to `_other` and then English.
 * - `registerLanguage` extends the registry at runtime without touching the core.
 */
import enCommon from "./en/common.json";
import enShell from "./en/shell.json";
import enLogin from "./en/login.json";
import enLibrary from "./en/library.json";
import enSettings from "./en/settings.json";
import enImages from "./en/images.json";
import enWorkspace from "./en/workspace.json";
import enDialogs from "./en/dialogs.json";
import enOperatingPoint from "./en/operatingPoint.json";
import ruCommon from "./ru/common.json";
import ruShell from "./ru/shell.json";
import ruLogin from "./ru/login.json";
import ruLibrary from "./ru/library.json";
import ruSettings from "./ru/settings.json";
import ruImages from "./ru/images.json";
import ruWorkspace from "./ru/workspace.json";
import ruDialogs from "./ru/dialogs.json";
import ruOperatingPoint from "./ru/operatingPoint.json";

export type Dictionary = { [key: string]: string | Dictionary };

export const en = {
  common: enCommon,
  shell: enShell,
  login: enLogin,
  library: enLibrary,
  settings: enSettings,
  images: enImages,
  workspace: enWorkspace,
  dialogs: enDialogs,
  operatingPoint: enOperatingPoint
} as const satisfies Record<string, Dictionary>;

export type Namespace = keyof typeof en;
export type TranslationParams = Record<string, string | number>;

type LeafPaths<T> = T extends string
  ? never
  : {
      [K in keyof T & string]: T[K] extends string ? K : `${K}.${LeafPaths<T[K]>}`;
    }[keyof T & string];

type PluralBase<K extends string> = K extends `${infer Base}_${"one" | "few" | "many" | "other"}`
  ? Base
  : never;

type RawKey = {
  [N in Namespace]: `${N}:${LeafPaths<(typeof en)[N]>}`;
}[Namespace];

/** Typed translation key: every EN leaf plus plural base keys (e.g. `..._one` → base). */
export type TranslationKey = RawKey | (RawKey extends infer K ? (K extends `${infer NS}:${infer Path}` ? (PluralBase<Path> extends infer Base ? (Base extends string ? `${NS}:${Base}` : never) : never) : never) : never);

export interface LanguageMeta {
  code: string;
  /** English display name (also used for metadata/export). */
  label: string;
  /** Name shown in the language picker in the language itself. */
  nativeLabel: string;
  dir: "ltr" | "rtl";
}

export const LANGUAGES = {
  en: { code: "en", label: "English", nativeLabel: "English", dir: "ltr" },
  ru: { code: "ru", label: "Russian", nativeLabel: "Русский", dir: "ltr" }
} as const satisfies Record<string, LanguageMeta>;

export type LanguageCode = keyof typeof LANGUAGES;

const languageRegistry = new Map<string, LanguageMeta>(
  Object.entries(LANGUAGES).map(([code, meta]) => [code, { ...meta }])
);

const resources: Record<string, Partial<Record<Namespace, Dictionary>>> = {
  en,
  ru: {
    common: ruCommon,
    shell: ruShell,
    login: ruLogin,
    library: ruLibrary,
    settings: ruSettings,
    images: ruImages,
    workspace: ruWorkspace,
    dialogs: ruDialogs,
    operatingPoint: ruOperatingPoint
  }
};

const missingKeys = new Set<string>();
const interpolationPattern = /\{\{\s*([\w.-]+)\s*\}\}/g;

export function isLanguageCode(value: unknown): value is LanguageCode {
  return typeof value === "string" && value in LANGUAGES;
}

export function isRegisteredLanguage(value: unknown): value is string {
  return typeof value === "string" && languageRegistry.has(value);
}

export function getLanguages(): LanguageMeta[] {
  return [...languageRegistry.values()].map((meta) => ({ ...meta }));
}

export function getLanguageMeta(code: string): LanguageMeta {
  return languageRegistry.get(code) ?? languageRegistry.get("en")!;
}

/** Extend the language registry at runtime (new language + partial dictionaries). */
export function registerLanguage(
  code: string,
  meta: Omit<LanguageMeta, "code">,
  dictionaries: Partial<Record<Namespace, Dictionary>>
): void {
  if (!/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(code)) {
    throw new Error(`Invalid language code: ${code}`);
  }
  languageRegistry.set(code, { code, ...meta });
  const merged: Partial<Record<Namespace, Dictionary>> = { ...(resources[code] ?? {}) };
  for (const [namespace, dictionary] of Object.entries(dictionaries) as Array<[Namespace, Dictionary]>) {
    merged[namespace] = { ...(merged[namespace] ?? {}), ...dictionary };
  }
  resources[code] = merged;
}

export function resetRegisteredLanguages(): void {
  for (const code of [...languageRegistry.keys()]) {
    if (!(code in LANGUAGES)) languageRegistry.delete(code);
    if (!(code in LANGUAGES)) delete resources[code];
  }
}

function splitKey(key: string): { namespace: Namespace; path: string[] } {
  const separator = key.indexOf(":");
  const namespace = (separator >= 0 ? key.slice(0, separator) : "common") as Namespace;
  const path = (separator >= 0 ? key.slice(separator + 1) : key).split(".");
  return { namespace, path };
}

function lookup(
  language: string,
  namespace: Namespace,
  path: string[]
): string | undefined {
  let node: unknown = resources[language]?.[namespace];
  for (const part of path) {
    if (!node || typeof node !== "object" || Array.isArray(node)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === "string" && node.length > 0 ? node : undefined;
}

function interpolate(template: string, params?: TranslationParams): string {
  if (!params) return template;
  return template.replace(interpolationPattern, (match, name: string) => {
    const value = params[name];
    return value === undefined ? match : String(value);
  });
}

function resolveTemplate(
  language: string,
  namespace: Namespace,
  path: string[],
  count?: number
): string | undefined {
  if (typeof count === "number" && Number.isFinite(count)) {
    let category: Intl.LDMLPluralRule = "other";
    try {
      category = new Intl.PluralRules(language).select(count);
    } catch {
      category = new Intl.PluralRules("en").select(count);
    }
    const candidates = [`${path[path.length - 1]}_${category}`, `${path[path.length - 1]}_other`];
    for (const suffix of candidates) {
      const found = lookup(language, namespace, [...path.slice(0, -1), suffix]);
      if (found !== undefined) return found;
    }
  }
  return lookup(language, namespace, path);
}

/**
 * Translate a key for an explicit language. Falls back to English, then to the
 * key string; misses are recorded in `getMissingKeys()`.
 */
export function translate(
  language: string,
  key: TranslationKey | string,
  params?: TranslationParams
): string {
  const { namespace, path } = splitKey(key);
  const count = params && typeof params.count === "number" ? params.count : undefined;
  const activeLang = languageRegistry.has(language) ? language : "en";
  const active = resolveTemplate(activeLang, namespace, path, count);
  if (active !== undefined) return interpolate(active, params);
  const fallback = activeLang === "en" ? undefined : resolveTemplate("en", namespace, path, count);
  if (fallback !== undefined) {
    missingKeys.add(`${activeLang}:${key}`);
    return interpolate(fallback, params);
  }
  missingKeys.add(`${language}:${key}`);
  return key;
}

export function getMissingKeys(): string[] {
  return [...missingKeys].sort();
}

export function clearMissingKeys(): void {
  missingKeys.clear();
}

function flattenDictionary(dictionary: Dictionary, prefix = ""): string[] {
  const keys: string[] = [];
  for (const [key, value] of Object.entries(dictionary)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") keys.push(path);
    else keys.push(...flattenDictionary(value, path));
  }
  return keys;
}

export function flattenResources(language: string): Record<string, string> {
  const out: Record<string, string> = {};
  const source = resources[language] ?? {};
  for (const [namespace, dictionary] of Object.entries(source) as Array<[Namespace, Dictionary | undefined]>) {
    if (!dictionary) continue;
    for (const key of flattenDictionary(dictionary)) out[`${namespace}:${key}`] = key;
  }
  return out;
}

/** Missing keys in a language compared to English, or missing in both. */
export function checkDictionaryParity(language = "ru"): {
  missingInLanguage: string[];
  extraInLanguage: string[];
  emptyValues: string[];
} {
  const enKeys = Object.keys(flattenResources("en")).sort();
  const targetKeys = Object.keys(flattenResources(language)).sort();
  const enSet = new Set(enKeys);
  const targetSet = new Set(targetKeys);
  const emptyValues: string[] = [];
  for (const namespace of Object.keys(en) as Namespace[]) {
    for (const key of flattenDictionary((resources[language]?.[namespace] ?? {}) as Dictionary)) {
      const value = lookup(language, namespace, key.split("."));
      if (value === undefined) emptyValues.push(`${namespace}:${key}`);
    }
  }
  return {
    missingInLanguage: enKeys.filter((key) => !targetSet.has(key)),
    extraInLanguage: targetKeys.filter((key) => !enSet.has(key)),
    emptyValues
  };
}

export function applyLanguageToDocument(language: string): void {
  if (typeof document === "undefined") return;
  const meta = getLanguageMeta(language);
  document.documentElement.lang = meta.code;
  document.documentElement.dir = meta.dir;
}
