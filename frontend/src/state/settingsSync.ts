import { create } from "zustand";

export type SyncTierKey = "global" | "user" | "project" | "userProject";
export type SyncState = "idle" | "loading" | "synced" | "saving" | "error";

export interface TierSyncStatus {
  state: SyncState;
  rev: number | null;
  updatedAt: string | null;
  lastError: string | null;
}

interface SettingsSyncStore {
  tiers: Record<SyncTierKey, TierSyncStatus>;
  setTier: (tier: SyncTierKey, patch: Partial<TierSyncStatus>) => void;
  reset: () => void;
}

function emptyTier(): TierSyncStatus {
  return { state: "idle", rev: null, updatedAt: null, lastError: null };
}

function emptyTiers(): Record<SyncTierKey, TierSyncStatus> {
  return {
    global: emptyTier(),
    user: emptyTier(),
    project: emptyTier(),
    userProject: emptyTier()
  };
}

export const useSettingsSyncStore = create<SettingsSyncStore>()((set) => ({
  tiers: emptyTiers(),
  setTier: (tier, patch) =>
    set((state) => ({
      tiers: { ...state.tiers, [tier]: { ...state.tiers[tier], ...patch } }
    })),
  reset: () => set({ tiers: emptyTiers() })
}));
