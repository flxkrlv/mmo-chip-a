import {
  normalizeTransform,
  type WorkspaceTransform
} from "shared/imageWorkspace";

export const WORKSPACE_HISTORY_LIMIT = 100;

export interface WorkspaceHistory {
  past: WorkspaceTransform[];
  future: WorkspaceTransform[];
}

export function createWorkspaceHistory(): WorkspaceHistory {
  return { past: [], future: [] };
}

/**
 * Push the previous transform onto the undo stack. `next` becomes current;
 * the redo stack is cleared because the branch changed. Both stacks are
 * bounded to WORKSPACE_HISTORY_LIMIT entries.
 */
export function pushWorkspaceHistory(
  history: WorkspaceHistory,
  previous: WorkspaceTransform,
  next: WorkspaceTransform
): WorkspaceHistory {
  if (sameTransform(previous, next)) return history;
  const past = [...history.past, normalizeTransform(previous)].slice(-WORKSPACE_HISTORY_LIMIT);
  return { past, future: [] };
}

export function undoWorkspaceHistory(
  history: WorkspaceHistory,
  current: WorkspaceTransform
): { history: WorkspaceHistory; transform: WorkspaceTransform } | null {
  const previous = history.past[history.past.length - 1];
  if (!previous) return null;
  return {
    history: {
      past: history.past.slice(0, -1),
      future: [normalizeTransform(current), ...history.future].slice(0, WORKSPACE_HISTORY_LIMIT)
    },
    transform: previous
  };
}

export function redoWorkspaceHistory(
  history: WorkspaceHistory,
  current: WorkspaceTransform
): { history: WorkspaceHistory; transform: WorkspaceTransform } | null {
  const next = history.future[0];
  if (!next) return null;
  return {
    history: {
      past: [...history.past, normalizeTransform(current)].slice(-WORKSPACE_HISTORY_LIMIT),
      future: history.future.slice(1)
    },
    transform: next
  };
}

export function nudgeTransform(
  transform: WorkspaceTransform,
  dx: number,
  dy: number
): WorkspaceTransform {
  return normalizeTransform({ ...transform, dx: transform.dx + dx, dy: transform.dy + dy });
}

function sameTransform(a: WorkspaceTransform, b: WorkspaceTransform): boolean {
  const alpha = normalizeTransform(a);
  const beta = normalizeTransform(b);
  return (
    alpha.dx === beta.dx &&
    alpha.dy === beta.dy &&
    alpha.rotationDeg === beta.rotationDeg &&
    alpha.scale === beta.scale &&
    alpha.pivotX === beta.pivotX &&
    alpha.pivotY === beta.pivotY &&
    alpha.flipX === beta.flipX &&
    alpha.flipY === beta.flipY
  );
}
