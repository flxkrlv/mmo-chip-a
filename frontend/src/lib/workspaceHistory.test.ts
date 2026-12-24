import { describe, expect, it } from "vitest";
import { identityTransform, normalizeTransform, type WorkspaceTransform } from "shared/imageWorkspace";
import {
  WORKSPACE_HISTORY_LIMIT,
  createWorkspaceHistory,
  nudgeTransform,
  pushWorkspaceHistory,
  redoWorkspaceHistory,
  undoWorkspaceHistory
} from "./workspaceHistory";

describe("workspace transform history", () => {
  const at = (dx: number, dy = 0): WorkspaceTransform => normalizeTransform({ dx, dy });

  it("pushes previous transforms, clears redo on a new branch, and ignores equal states", () => {
    let history = createWorkspaceHistory();
    history = pushWorkspaceHistory(history, at(0), at(0));
    expect(history.past).toHaveLength(0);

    history = pushWorkspaceHistory(history, at(0), at(5));
    expect(history.past).toEqual([at(0)]);
    const undone = undoWorkspaceHistory(history, at(5));
    expect(undone).not.toBeNull();
    expect(undone!.transform).toEqual(at(0));
    expect(undone!.history.future).toEqual([at(5)]);

    const branched = pushWorkspaceHistory(undone!.history, at(0), at(9));
    expect(branched.past).toEqual([at(0)]);
    expect(branched.future).toEqual([]);
    expect(undoWorkspaceHistory(branched, at(9))!.transform).toEqual(at(0));
  });

  it("undo and redo round-trip and return null on empty stacks", () => {
    let history = createWorkspaceHistory();
    expect(undoWorkspaceHistory(history, at(0))).toBeNull();
    expect(redoWorkspaceHistory(history, at(0))).toBeNull();

    history = pushWorkspaceHistory(history, at(1), at(2));
    history = pushWorkspaceHistory(history, at(2), at(3));

    const firstUndo = undoWorkspaceHistory(history, at(3))!;
    expect(firstUndo.transform).toEqual(at(2));
    const secondUndo = undoWorkspaceHistory(firstUndo.history, at(2))!;
    expect(secondUndo.transform).toEqual(at(1));
    expect(secondUndo.history.past).toEqual([]);

    const firstRedo = redoWorkspaceHistory(secondUndo.history, at(1))!;
    expect(firstRedo.transform).toEqual(at(2));
    expect(firstRedo.history.past).toEqual([at(1)]);
    const secondRedo = redoWorkspaceHistory(firstRedo.history, at(2))!;
    expect(secondRedo.transform).toEqual(at(3));
    expect(secondRedo.history.future).toEqual([]);
  });

  it("bounds both undo and redo stacks to WORKSPACE_HISTORY_LIMIT entries", () => {
    let history = createWorkspaceHistory();
    let current = at(0);
    for (let index = 1; index <= WORKSPACE_HISTORY_LIMIT + 25; index += 1) {
      const next = at(index);
      history = pushWorkspaceHistory(history, current, next);
      current = next;
    }
    expect(history.past).toHaveLength(WORKSPACE_HISTORY_LIMIT);
    expect(history.past[0]).toEqual(at(25));
    expect(history.past[WORKSPACE_HISTORY_LIMIT - 1]).toEqual(at(WORKSPACE_HISTORY_LIMIT + 24));

    for (let index = 0; index < WORKSPACE_HISTORY_LIMIT; index += 1) {
      const step = undoWorkspaceHistory(history, current)!;
      history = step.history;
      current = step.transform;
    }
    expect(current).toEqual(at(25));
    expect(history.future).toHaveLength(WORKSPACE_HISTORY_LIMIT);
    expect(undoWorkspaceHistory(history, current)).toBeNull();
  });

  it("nudges dx/dy while preserving rotation, scale, pivot and flips", () => {
    const base: WorkspaceTransform = {
      dx: 10,
      dy: -4,
      rotationDeg: 30,
      scale: 1.5,
      pivotX: 20,
      pivotY: 15,
      flipX: true,
      flipY: false
    };
    expect(nudgeTransform(base, 1, -1)).toEqual({
      ...base,
      dx: 11,
      dy: -5
    });
    expect(nudgeTransform(identityTransform({ x: 3, y: 4 }), 10, 0)).toEqual({
      ...identityTransform({ x: 3, y: 4 }),
      dx: 10
    });
  });
});
