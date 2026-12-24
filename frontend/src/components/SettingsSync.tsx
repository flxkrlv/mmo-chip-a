/**
 * SettingsSync.tsx — mounts once inside the authenticated shell.
 *
 * Loads the four server settings documents and keeps them in sync:
 *   global       — account-independent (LLM data flags, SPICE, ngspice)
 *   user         — personal account preferences
 *   project      — project-shared grid + palette (for the active die)
 *   userProject  — personal per-die slice (for the active die/user)
 *
 * Server copy wins on login/reload and on WS invalidation. The first time a
 * document is still empty (rev 0), the local browser values seed it so
 * existing localStorage preferences are not lost. Writes are debounced,
 * serialized per tier, and carry the last known revision in If-Match; a 409
 * adopts the current server document.
 */

import { useEffect, useRef } from "react";
import { useAuth } from "../state/auth";
import { useSession } from "../state/session";
import { usePreferences } from "../state/preferences";
import { useSettingsSyncStore, type SyncTierKey } from "../state/settingsSync";
import { subscribeGlobal } from "../api/annotationsWebSocket";
import { ApiError } from "../api/client";
import {
  getGlobalSettings,
  getProjectSettings,
  getUserProjectSettings,
  getUserSettings,
  putGlobalSettings,
  putProjectSettings,
  putUserProjectSettings,
  putUserSettings,
  type SettingsDocument
} from "../api/settings";
import {
  applyTierState,
  applyUserProjectSlice,
  collectTierState,
  collectUserProjectSlice
} from "../lib/settingsStore";
import { registryKeysForTier, USER_PROJECT_SETTING_KEYS } from "../lib/settingsTiers";

interface TierRef {
  rev: number;
  loaded: boolean;
  lastSent: string;
  inFlight: boolean;
  pending: boolean;
  dieId: string | null;
  userId: string | null;
}

const DEBOUNCE_MS = 600;

function emptyRef(dieId: string | null = null, userId: string | null = null): TierRef {
  return {
    rev: 0,
    loaded: false,
    lastSent: "{}",
    inFlight: false,
    pending: false,
    dieId,
    userId
  };
}

function hasTierChange(
  state: Record<string, unknown>,
  previous: Record<string, unknown>,
  tier: "global" | "user" | "project"
): boolean {
  for (const key of registryKeysForTier(tier)) {
    if (state[key] !== previous[key]) return true;
  }
  return false;
}

function hasSliceChange(
  state: Record<string, unknown>,
  previous: Record<string, unknown>
): boolean {
  for (const key of USER_PROJECT_SETTING_KEYS) {
    if (state[key] !== previous[key]) return true;
  }
  return false;
}

export function SettingsSync() {
  const token = useAuth((s) => s.token);
  const userId = useAuth((s) => s.userId) ?? "dev";
  const dieId = useSession((s) => s.dieId);

  const globalRef = useRef<TierRef>(emptyRef());
  const userRef = useRef<TierRef>(emptyRef());
  const projectRef = useRef<TierRef>(emptyRef());
  const upRef = useRef<TierRef>(emptyRef());
  const applyingRef = useRef(0);
  const sessionRef = useRef<string | null>(null);

  useEffect(() => {
    if (!token) {
      sessionRef.current = null;
      globalRef.current = emptyRef();
      userRef.current = emptyRef();
      projectRef.current = emptyRef();
      upRef.current = emptyRef();
      useSettingsSyncStore.getState().reset();
      return;
    }

    let cancelled = false;
    const timers = new Map<SyncTierKey, number>();

    const setTier = (tier: SyncTierKey, patch: Parameters<ReturnType<typeof useSettingsSyncStore.getState>["setTier"]>[1]) => {
      useSettingsSyncStore.getState().setTier(tier, patch);
    };

    const withApplying = (fn: () => void) => {
      applyingRef.current += 1;
      try {
        fn();
      } finally {
        applyingRef.current -= 1;
      }
    };

    const refFor = (tier: SyncTierKey): TierRef => {
      switch (tier) {
        case "global":
          return globalRef.current;
        case "user":
          return userRef.current;
        case "project":
          return projectRef.current;
        case "userProject":
          return upRef.current;
      }
    };

    const snapshotFor = (tier: SyncTierKey): Record<string, unknown> => {
      if (tier === "userProject") return collectUserProjectSlice(dieId ?? "");
      return collectTierState(tier);
    };

    const applyRemote = (tier: SyncTierKey, doc: SettingsDocument) => {
      withApplying(() => {
        if (tier === "userProject") applyUserProjectSlice(dieId ?? "", doc.settings);
        else applyTierState(tier, doc.settings);
      });
      const ref = refFor(tier);
      ref.lastSent = JSON.stringify(snapshotFor(tier));
      ref.rev = Math.max(ref.rev, doc.rev);
    };

    const loadTier = async (tier: SyncTierKey): Promise<void> => {
      if (cancelled) return;
      const ref = refFor(tier);
      ref.loaded = false;
      if (tier === "project" || tier === "userProject") {
        if (!dieId) return;
        ref.dieId = dieId;
      }
      setTier(tier, { state: "loading", lastError: null });
      try {
        let doc: SettingsDocument;
        if (tier === "global") {
          doc = (await getGlobalSettings()).doc;
        } else if (tier === "user") {
          doc = (await getUserSettings()).doc;
        } else if (tier === "project") {
          doc = (await getProjectSettings(dieId!)).doc;
        } else {
          doc = (await getUserProjectSettings(dieId!)).doc;
        }
        if (cancelled) return;
        applyRemote(tier, doc);

        const isEmpty = doc.rev === 0 && Object.keys(doc.settings).length === 0;
        if (isEmpty) {
          const local = snapshotFor(tier);
          let saved: SettingsDocument;
          if (tier === "global") saved = await putGlobalSettings(local, 0);
          else if (tier === "user") saved = await putUserSettings(local, 0);
          else if (tier === "project") saved = await putProjectSettings(dieId!, local, 0);
          else saved = await putUserProjectSettings(dieId!, local, 0);
          if (cancelled) return;
          ref.rev = saved.rev;
          ref.lastSent = JSON.stringify(local);
          setTier(tier, {
            state: "synced",
            rev: saved.rev,
            updatedAt: saved.updatedAt,
            lastError: null
          });
        } else {
          setTier(tier, {
            state: "synced",
            rev: ref.rev,
            updatedAt: doc.updatedAt,
            lastError: null
          });
        }
        ref.loaded = true;
      } catch (error) {
        if (cancelled) return;
        setTier(tier, {
          state: "error",
          lastError: error instanceof Error ? error.message : "settings load failed"
        });
      }
    };

    const flushTier = async (tier: SyncTierKey): Promise<void> => {
      const ref = refFor(tier);
      if (!ref.loaded) return;
      if ((tier === "project" || tier === "userProject") && ref.dieId !== dieId) return;
      if (ref.inFlight) {
        ref.pending = true;
        return;
      }
      const snapshot = snapshotFor(tier);
      const json = JSON.stringify(snapshot);
      if (json === ref.lastSent) return;
      ref.inFlight = true;
      setTier(tier, { state: "saving", lastError: null });
      try {
        let saved: SettingsDocument;
        if (tier === "global") saved = await putGlobalSettings(snapshot, ref.rev);
        else if (tier === "user") saved = await putUserSettings(snapshot, ref.rev);
        else if (tier === "project") saved = await putProjectSettings(dieId!, snapshot, ref.rev);
        else saved = await putUserProjectSettings(dieId!, snapshot, ref.rev);
        ref.rev = Math.max(ref.rev, saved.rev);
        ref.lastSent = json;
        if (!cancelled) {
          setTier(tier, {
            state: "synced",
            rev: saved.rev,
            updatedAt: saved.updatedAt,
            lastError: null
          });
        }
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) {
          const current = (error.body as { current?: SettingsDocument } | null)?.current;
          if (current) {
            applyRemote(tier, current);
            if (!cancelled) {
              setTier(tier, {
                state: "synced",
                rev: ref.rev,
                updatedAt: current.updatedAt,
                lastError: null
              });
            }
          }
        } else if (!cancelled) {
          setTier(tier, {
            state: "error",
            lastError: error instanceof Error ? error.message : "settings save failed"
          });
        }
      } finally {
        ref.inFlight = false;
        if (ref.pending) {
          ref.pending = false;
          void flushTier(tier);
        }
      }
    };

    const schedule = (tier: SyncTierKey) => {
      const ref = refFor(tier);
      if (!ref.loaded) return;
      const existing = timers.get(tier);
      if (existing !== undefined) window.clearTimeout(existing);
      timers.set(
        tier,
        window.setTimeout(() => {
          timers.delete(tier);
          void flushTier(tier);
        }, DEBOUNCE_MS)
      );
    };

    // Same user/session keeps loaded global+user docs when only the die changes.
    const sessionKey = `${token}|${userId}`;
    const sameSession = sessionRef.current === sessionKey;
    if (!sameSession) {
      sessionRef.current = sessionKey;
      globalRef.current = emptyRef();
      userRef.current = emptyRef();
      setTier("global", { state: "idle", rev: null, updatedAt: null, lastError: null });
      setTier("user", { state: "idle", rev: null, updatedAt: null, lastError: null });
      void loadTier("global");
      void loadTier("user");
    }
    projectRef.current = emptyRef(dieId, userId);
    upRef.current = emptyRef(dieId, userId);
    if (dieId) {
      void loadTier("project");
      void loadTier("userProject");
    } else {
      setTier("project", { state: "idle", rev: null, updatedAt: null, lastError: null });
      setTier("userProject", { state: "idle", rev: null, updatedAt: null, lastError: null });
    }

    const unsubscribePrefs = usePreferences.subscribe((state, previous) => {
      if (applyingRef.current > 0) return;
      const s = state as unknown as Record<string, unknown>;
      const p = previous as unknown as Record<string, unknown>;
      if (hasTierChange(s, p, "global")) schedule("global");
      if (hasTierChange(s, p, "user")) schedule("user");
      if (dieId && hasTierChange(s, p, "project")) schedule("project");
      if (dieId && hasSliceChange(s, p)) schedule("userProject");
    });

    const unsubscribeWs = subscribeGlobal((msg) => {
      if (msg.type === "globalSettings" && msg.rev > globalRef.current.rev) {
        void loadTier("global");
      } else if (msg.type === "userSettings" && msg.userId === userId && msg.rev > userRef.current.rev) {
        void loadTier("user");
      } else if (
        msg.type === "projectSettings" &&
        msg.dieId === dieId &&
        msg.rev > projectRef.current.rev
      ) {
        void loadTier("project");
      } else if (
        msg.type === "userProjectSettings" &&
        msg.userId === userId &&
        msg.dieId === dieId &&
        msg.rev > upRef.current.rev
      ) {
        void loadTier("userProject");
      }
    });

    return () => {
      cancelled = true;
      unsubscribePrefs();
      unsubscribeWs();
      for (const [tier, timer] of timers) {
        window.clearTimeout(timer);
        void flushTier(tier);
      }
      timers.clear();
    };
  }, [token, userId, dieId]);

  return null;
}
