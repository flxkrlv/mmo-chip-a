/**
 * userSettingsFile.ts — versioned user settings export / import.
 *
 * File format (v2):
 *   {
 *     "kind": "mca-settings",
 *     "version": 2,
 *     "exportedAt": "…",
 *     "groups": ["appearance", …],
 *     "settings": { "<key>": <value>, … }
 *   }
 *
 * Only personal tiers are exported: `user` (account preference) and
 * `userProject` (per-die personal maps). Global and project-shared keys,
 * secrets and machine-local paths are never written to the file.
 *
 * Accepted on import: v2, legacy contributor v1 `mca-user-settings`, a
 * zustand persisted `{state, version}` blob, or a raw preference object.
 * Every key lands in a preview bucket before anything is applied.
 */

import {
  SETTINGS_REGISTRY,
  getSettingMeta,
  getSettingDefault,
  exportableGroups,
  validateSettingValue,
  isExportableKey,
  type SettingGroup
} from "./settingsTiers";
import { usePreferences } from "../state/preferences";

export const SETTINGS_FILE_KIND = "mca-settings";
export const SETTINGS_FILE_VERSION = 2;

export interface SettingsFileV2 {
  kind: typeof SETTINGS_FILE_KIND;
  version: typeof SETTINGS_FILE_VERSION;
  exportedAt: string;
  groups: SettingGroup[];
  settings: Record<string, unknown>;
}

export type PreviewStatus =
  | "valid"
  | "invalid"
  | "unknown"
  | "excluded-tier"
  | "secret"
  | "machinePath"
  | "session";

export interface PreviewEntry {
  key: string;
  value: unknown;
  status: PreviewStatus;
  group?: SettingGroup;
  reason?: string;
}

export interface ParsedSettingsFile {
  name: string;
  kind: typeof SETTINGS_FILE_KIND | "mca-user-settings" | "raw";
  version: number;
  migratedFrom?: string;
  exportedAt?: string;
  entries: PreviewEntry[];
  /** Valid, applyable settings keyed by preference key. */
  settings: Record<string, unknown>;
}

function cloneJson<T>(value: T): T {
  if (value === undefined || value === null || typeof value !== "object") return value;
  return structuredClone(value);
}

function stateRecord(): Record<string, unknown> {
  return usePreferences.getState() as unknown as Record<string, unknown>;
}

/** Drop dot-path secrets from a copy of a value. */
export function stripSecretPaths(
  key: string,
  value: unknown,
  secretPaths: readonly string[] = ["llmProvider.apiKey"]
): { value: unknown; stripped: boolean } {
  const nested = secretPaths
    .filter((path) => path.startsWith(`${key}.`))
    .map((path) => path.slice(key.length + 1));
  if (nested.length === 0) return { value: cloneJson(value), stripped: false };
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { value: cloneJson(value), stripped: false };
  }
  const copy = cloneJson(value) as Record<string, unknown>;
  let stripped = false;
  for (const path of nested) {
    const parts = path.split(".");
    let cursor: Record<string, unknown> = copy;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const next = cursor[parts[i]];
      if (!next || typeof next !== "object" || Array.isArray(next)) {
        cursor = {};
        break;
      }
      cursor = next as Record<string, unknown>;
    }
    const leaf = parts[parts.length - 1];
    if (leaf in cursor) {
      delete cursor[leaf];
      stripped = true;
    }
  }
  return { value: copy, stripped };
}

/** Collect personal settings (user + userProject) into a v2 export file. */
export function collectUserSettings(options?: {
  groups?: readonly SettingGroup[];
}): SettingsFileV2 {
  const state = stateRecord();
  const allowedGroups =
    options?.groups && options.groups.length > 0
      ? new Set(options.groups)
      : new Set(exportableGroups());
  const settings: Record<string, unknown> = {};
  const includedGroups = new Set<SettingGroup>();
  for (const meta of SETTINGS_REGISTRY) {
    if (!meta.exported || !isExportableKey(meta.key)) continue;
    if (!allowedGroups.has(meta.group)) continue;
    if (!(meta.key in state)) continue;
    const { value } = stripSecretPaths(meta.key, state[meta.key]);
    if (value === undefined) continue;
    settings[meta.key] = value;
    includedGroups.add(meta.group);
  }
  return {
    kind: SETTINGS_FILE_KIND,
    version: SETTINGS_FILE_VERSION,
    exportedAt: new Date().toISOString(),
    groups: exportableGroups().filter((group) => includedGroups.has(group)),
    settings
  };
}

/** Trigger a browser download of the selected export groups. */
export function downloadUserSettings(
  filename?: string,
  options?: { groups?: readonly SettingGroup[] }
): void {
  const payload = collectUserSettings(options);
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: "application/json"
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const stamp = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = filename ?? `mca-settings-${stamp}.json`;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Parse one exported file into a preview. Throws only on malformed JSON. */
export function parseSettingsFile(name: string, text: string): ParsedSettingsFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("not valid JSON");
  }
  if (!isPlainObject(parsed)) throw new Error("settings file must contain an object");

  let kind: ParsedSettingsFile["kind"] = "raw";
  let version = 0;
  let migratedFrom: string | undefined;
  let exportedAt: string | undefined;
  let raw: Record<string, unknown>;

  if (parsed.kind === SETTINGS_FILE_KIND) {
    kind = SETTINGS_FILE_KIND;
    version = typeof parsed.version === "number" ? parsed.version : 0;
    if (!isPlainObject(parsed.settings)) throw new Error("settings object required");
    if (version > SETTINGS_FILE_VERSION) {
      throw new Error(`unsupported settings version ${version}`);
    }
    raw = parsed.settings;
    exportedAt = typeof parsed.exportedAt === "string" ? parsed.exportedAt : undefined;
    if (version < SETTINGS_FILE_VERSION) migratedFrom = `v${version}`;
  } else if (parsed.kind === "mca-user-settings") {
    kind = "mca-user-settings";
    version = typeof parsed.version === "number" ? parsed.version : 1;
    if (!isPlainObject(parsed.settings)) throw new Error("settings object required");
    raw = parsed.settings;
    exportedAt = typeof parsed.exportedAt === "string" ? parsed.exportedAt : undefined;
    migratedFrom = "mca-user-settings-v1";
  } else if (isPlainObject(parsed.state)) {
    raw = parsed.state;
    version = typeof parsed.version === "number" ? parsed.version : 0;
    migratedFrom = `preferences-v${version}`;
  } else {
    raw = parsed;
    migratedFrom = "raw-preferences";
  }

  const entries: PreviewEntry[] = [];
  const valid: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(raw)) {
    const meta = getSettingMeta(key);
    if (!meta || typeof value === "function") {
      entries.push({ key, value, status: "unknown", reason: "not a known MCA setting" });
      continue;
    }
    if (meta.secret) {
      entries.push({
        key,
        value: undefined,
        status: "secret",
        group: meta.group,
        reason: "secrets are never imported"
      });
      continue;
    }
    if (meta.machinePath) {
      entries.push({
        key,
        value,
        status: "machinePath",
        group: meta.group,
        reason: "machine-local path is not imported"
      });
      continue;
    }
    if (meta.tier === "session") {
      entries.push({
        key,
        value,
        status: "session",
        group: meta.group,
        reason: "session state is never imported"
      });
      continue;
    }
    if (!meta.exported || !isExportableKey(key)) {
      entries.push({
        key,
        value,
        status: "excluded-tier",
        group: meta.group,
        reason: `${meta.tier} settings are shared and not part of a user export`
      });
      continue;
    }
    const checked = validateSettingValue(key, value);
    if (!checked.ok) {
      entries.push({
        key,
        value,
        status: "invalid",
        group: meta.group,
        reason: checked.reason
      });
      continue;
    }
    const { value: clean } = stripSecretPaths(key, value);
    entries.push({ key, value: clean, status: "valid", group: meta.group });
    valid[key] = clean;
  }

  const result: ParsedSettingsFile = {
    name,
    kind,
    version,
    entries,
    settings: valid
  };
  if (migratedFrom) result.migratedFrom = migratedFrom;
  if (exportedAt) result.exportedAt = exportedAt;
  return result;
}

export interface ApplySelection {
  /** Restrict to these keys (partial import). */
  keys?: Iterable<string>;
  /** Restrict to these groups. */
  groups?: readonly SettingGroup[];
}

export interface ApplyResult {
  applied: string[];
  skipped: string[];
}

/** Apply valid, selected entries to the preferences store. */
export function applyParsedSettings(
  parsed: ParsedSettingsFile,
  selection?: ApplySelection
): ApplyResult {
  const keyFilter = selection?.keys ? new Set(selection.keys) : null;
  const groupFilter =
    selection?.groups && selection.groups.length > 0 ? new Set(selection.groups) : null;
  const patch: Record<string, unknown> = {};
  const applied: string[] = [];
  const skipped: string[] = [];

  for (const entry of parsed.entries) {
    if (entry.status !== "valid") {
      skipped.push(entry.key);
      continue;
    }
    if (keyFilter && !keyFilter.has(entry.key)) {
      skipped.push(entry.key);
      continue;
    }
    if (groupFilter && (!entry.group || !groupFilter.has(entry.group))) {
      skipped.push(entry.key);
      continue;
    }
    const checked = validateSettingValue(entry.key, entry.value);
    if (!checked.ok) {
      skipped.push(entry.key);
      continue;
    }
    patch[entry.key] = cloneJson(entry.value);
    applied.push(entry.key);
  }

  if (Object.keys(patch).length > 0) {
    usePreferences.setState(patch as never);
  }
  return { applied, skipped };
}

function resetKeys(keys: readonly string[]): string[] {
  const patch: Record<string, unknown> = {};
  const reset: string[] = [];
  for (const key of keys) {
    const meta = getSettingMeta(key);
    if (!meta || !meta.persisted) continue;
    const value = getSettingDefault(key);
    if (value === undefined) continue;
    patch[key] = value;
    reset.push(key);
  }
  if (Object.keys(patch).length > 0) {
    usePreferences.setState(patch as never);
  }
  return reset;
}

/** Reset every exportable user setting in one UI group to its default. */
export function resetSettingsGroup(group: SettingGroup): string[] {
  const keys: string[] = [];
  for (const meta of SETTINGS_REGISTRY) {
    if (meta.exported && meta.group === group) keys.push(meta.key);
  }
  return resetKeys(keys);
}

/** Reset every exportable user setting (user + userProject) to defaults. */
export function resetAllUserSettings(): string[] {
  const keys: string[] = [];
  for (const meta of SETTINGS_REGISTRY) {
    if (meta.exported) keys.push(meta.key);
  }
  return resetKeys(keys);
}
