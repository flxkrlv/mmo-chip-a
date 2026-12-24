/**
 * settingsStore.ts — tier snapshots for server sync.
 *
 * `collectTierState` reads the keys owned by one tier from the preferences
 * store; `applyTierState` validates and writes server values back, keeping
 * secret sub-paths local. UserProject is a per-die slice of the personal
 * maps: `collectUserProjectSlice(dieId)` / `applyUserProjectSlice(dieId, …)`.
 */

import {
  registryKeysForTier,
  validateSettingValue,
  USER_PROJECT_SETTING_KEYS,
  type SettingsTier
} from "./settingsTiers";
import { stripSecretPaths } from "./userSettingsFile";
import { usePreferences } from "../state/preferences";

type PersistedTier = Exclude<SettingsTier, "session">;

function stateRecord(): Record<string, unknown> {
  return usePreferences.getState() as unknown as Record<string, unknown>;
}

function clone<T>(value: T): T {
  if (value === undefined || value === null || typeof value !== "object") return value;
  return structuredClone(value);
}

function stripSecrets(key: string, value: unknown): unknown {
  return stripSecretPaths(key, value).value;
}

/** Snapshot the keys of a tier from current preferences (secrets stripped). */
export function collectTierState(tier: Exclude<PersistedTier, "userProject">): Record<string, unknown> {
  const state = stateRecord();
  const out: Record<string, unknown> = {};
  for (const key of registryKeysForTier(tier)) {
    if (!(key in state)) continue;
    const value = stripSecrets(key, state[key]);
    if (value !== undefined) out[key] = clone(value);
  }
  return out;
}

/**
 * Apply server values for a tier. Returns the keys actually applied.
 * Invalid values and keys outside the tier are ignored (server wins only
 * for values this client understands).
 */
export function applyTierState(
  tier: Exclude<PersistedTier, "userProject">,
  values: Record<string, unknown>
): string[] {
  const allowed = new Set(registryKeysForTier(tier));
  const current = stateRecord();
  const patch: Record<string, unknown> = {};
  const applied: string[] = [];

  for (const [key, raw] of Object.entries(values)) {
    if (!allowed.has(key)) continue;
    const value = stripSecrets(key, raw);
    const check = validateSettingValue(key, value);
    if (!check.ok) continue;
    // Never overwrite a locally-held secret with a stripped server copy.
    if (key === "llmProvider" && value && typeof value === "object") {
      const local = current.llmProvider;
      if (local && typeof local === "object" && !Array.isArray(local)) {
        const localKey = (local as Record<string, unknown>).apiKey;
        if (typeof localKey === "string" && localKey.length > 0) {
          (value as Record<string, unknown>).apiKey = localKey;
        }
      }
    }
    patch[key] = clone(value);
    applied.push(key);
  }

  if (applied.length > 0) usePreferences.setState(patch as never);
  return applied;
}

/** Snapshot the personal per-project slice for one die. */
export function collectUserProjectSlice(dieId: string): Record<string, unknown> {
  const state = stateRecord();
  const out: Record<string, unknown> = {};
  for (const key of USER_PROJECT_SETTING_KEYS) {
    const map = state[key];
    if (!map || typeof map !== "object" || Array.isArray(map)) continue;
    const value = (map as Record<string, unknown>)[dieId];
    if (value === undefined) continue;
    out[key] = clone(value);
  }
  return out;
}

/**
 * Apply a personal per-project slice for one die. Keys absent from the slice
 * are removed from that die's map so the server document is authoritative.
 */
export function applyUserProjectSlice(
  dieId: string,
  values: Record<string, unknown>
): string[] {
  const current = stateRecord();
  const patch: Record<string, unknown> = {};
  const applied: string[] = [];

  for (const key of USER_PROJECT_SETTING_KEYS) {
    const existing = current[key];
    const base =
      existing && typeof existing === "object" && !Array.isArray(existing)
        ? (existing as Record<string, unknown>)
        : {};
    const next = { ...base };
    const raw = values[key];
    if (raw === undefined) {
      if (!(dieId in next)) continue;
      delete next[dieId];
      patch[key] = next;
      applied.push(key);
      continue;
    }
    // The registry describes the whole per-die map; validate the per-die
    // slot instead (netWidthByDie slots are numbers, the rest are objects).
    if (key === "netWidthByDie") {
      if (typeof raw !== "number" || !Number.isFinite(raw)) continue;
    } else if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      continue;
    }
    next[dieId] = clone(raw);
    patch[key] = next;
    applied.push(key);
  }

  if (applied.length > 0) usePreferences.setState(patch as never);
  return applied;
}

export function tierSnapshotJson(tier: Exclude<PersistedTier, "userProject">): string {
  return JSON.stringify(collectTierState(tier));
}

export function userProjectSnapshotJson(dieId: string): string {
  return JSON.stringify(collectUserProjectSlice(dieId));
}
