import { createStore, useStore } from "zustand";
import { persist } from "zustand/middleware";
import { useAuth } from "./auth";

export const WORKSPACE_VIEWS = ["schematic", "code", "graph"] as const;
export type WorkspaceView = (typeof WORKSPACE_VIEWS)[number];

interface WorkspacePreferences {
  split: boolean;
  leftView: WorkspaceView;
  rightView: WorkspaceView;
  collapseEquivalents: boolean;
}

const DEFAULT_WORKSPACE: WorkspacePreferences = {
  split: false,
  leftView: "code",
  rightView: "schematic",
  collapseEquivalents: false,
};

function localDefaults(): WorkspacePreferences {
  try {
    // The old single-tab setting was shared by the browser. Keep it for
    // local use, without carrying it into individual signed-in accounts.
    const rightView = localStorage.getItem("analog.rightView");
    if (rightView === "code" || rightView === "graph") {
      return { ...DEFAULT_WORKSPACE, rightView };
    }
  } catch {
    // Storage may be unavailable.
  }
  return DEFAULT_WORKSPACE;
}

function createWorkspaceStore(userKey: string) {
  return createStore<{
    workspace: WorkspacePreferences;
    updateWorkspace: (patch: Partial<WorkspacePreferences>) => void;
  }>()(
    persist(
      (set) => ({
        workspace: userKey === "local" ? localDefaults() : DEFAULT_WORKSPACE,
        updateWorkspace: (patch) => set(({ workspace }) => ({ workspace: { ...workspace, ...patch } })),
      }),
      { name: `mmo-chip-analog-netlist-workspace:${userKey}` },
    ),
  );
}

const stores = new Map<string, ReturnType<typeof createWorkspaceStore>>();

function workspaceStore(userKey: string) {
  const cached = stores.get(userKey);
  if (cached) return cached;
  const store = createWorkspaceStore(userKey);
  stores.set(userKey, store);
  return store;
}

export function useAnalogNetlistWorkspace() {
  const userId = useAuth((state) => state.userId);
  const userKey = userId && userId !== "dev" ? `account:${userId}` : "local";
  return useStore(workspaceStore(userKey));
}
