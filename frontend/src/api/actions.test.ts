import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import type { DieAnnotations } from "shared";
import { annotationKeys } from "./annotations";
import { applyAndPersistAction, type AnnotationAction } from "./actions";
import {
  clearPendingAnnotationRev,
  getPendingAnnotationRev,
  scheduleAnnotationInvalidation
} from "./annotationsWebSocket";

function dieAnnotations(rev: number): DieAnnotations {
  return { version: 2, rev, nets: [], cellTypes: [], cells: [], grids: [] };
}

const rulerAction: AnnotationAction = {
  kind: "upsertRuler",
  ruler: { id: "r1" } as never,
  prevRuler: null
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  clearPendingAnnotationRev("d1", Number.MAX_SAFE_INTEGER);
  clearPendingAnnotationRev("d2", Number.MAX_SAFE_INTEGER);
});

describe("applyAndPersistAction rev reconciliation", () => {
  it("adopts the authoritative server rev on a clean own mutation without refetching", async () => {
    const qc = new QueryClient();
    const key = annotationKeys.forDie("d1");
    qc.setQueryData(key, dieAnnotations(1));
    const invalidate = vi.spyOn(qc, "invalidateQueries");

    const ok = await applyAndPersistAction(qc, "d1", rulerAction, async () => ({ ok: true, rev: 2 }));

    expect(ok).toBe(true);
    const cached = qc.getQueryData<DieAnnotations>(key);
    expect(cached?.rev).toBe(2);
    expect(cached?.rulers?.[0]?.id).toBe("r1");
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("invalidates when the server rev skipped ahead (concurrent write)", async () => {
    const qc = new QueryClient();
    const key = annotationKeys.forDie("d1");
    qc.setQueryData(key, dieAnnotations(1));
    const invalidate = vi.spyOn(qc, "invalidateQueries");

    const ok = await applyAndPersistAction(qc, "d1", rulerAction, async () => ({ ok: true, rev: 3 }));

    expect(ok).toBe(true);
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(invalidate.mock.calls[0][0]).toMatchObject({ queryKey: key });
  });

  it("invalidates when the cached object changed while the request was in flight", async () => {
    const qc = new QueryClient();
    const key = annotationKeys.forDie("d1");
    qc.setQueryData(key, dieAnnotations(1));
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    const remote = { ...dieAnnotations(2), guides: [{ id: "remote" }] } as unknown as DieAnnotations;

    const ok = await applyAndPersistAction(qc, "d1", rulerAction, async () => {
      qc.setQueryData(key, remote);
      return { ok: true, rev: 2 };
    });

    expect(ok).toBe(true);
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(qc.getQueryData(key)).toEqual(remote);
  });

  it("invalidates when a newer remote invalidation is pending", async () => {
    vi.useFakeTimers();
    const qc = new QueryClient();
    const key = annotationKeys.forDie("d1");
    qc.setQueryData(key, dieAnnotations(1));
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    scheduleAnnotationInvalidation(qc, "d1", 4);
    expect(getPendingAnnotationRev("d1")).toBe(4);

    const ok = await applyAndPersistAction(qc, "d1", rulerAction, async () => ({ ok: true, rev: 2 }));

    expect(ok).toBe(true);
    expect(invalidate).toHaveBeenCalledTimes(1);
    clearPendingAnnotationRev("d1", Number.MAX_SAFE_INTEGER);
  });

  it("rolls back and invalidates when the request fails", async () => {
    const qc = new QueryClient();
    const key = annotationKeys.forDie("d1");
    const initial = dieAnnotations(1);
    qc.setQueryData(key, initial);
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const ok = await applyAndPersistAction(qc, "d1", rulerAction, async () => {
      throw new Error("denied");
    });

    expect(ok).toBe(false);
    expect(qc.getQueryData(key)).toEqual(initial);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: key });
  });

  it("adopts each die's rev for a multi-die batch", async () => {
    const qc = new QueryClient();
    const k1 = annotationKeys.forDie("d1");
    const k2 = annotationKeys.forDie("d2");
    qc.setQueryData(k1, dieAnnotations(3));
    qc.setQueryData(k2, dieAnnotations(7));
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    const action: AnnotationAction = {
      kind: "batch",
      actions: [
        rulerAction,
        {
          kind: "onDie",
          dieId: "d2",
          action: { kind: "upsertRuler", ruler: { id: "r2" } as never, prevRuler: null }
        }
      ]
    };

    const ok = await applyAndPersistAction(qc, "d1", action, async (partDie) => ({
      ok: true,
      rev: (partDie === "d1" ? 3 : 7) + 1
    }));

    expect(ok).toBe(true);
    expect(qc.getQueryData<DieAnnotations>(k1)?.rev).toBe(4);
    expect(qc.getQueryData<DieAnnotations>(k2)?.rev).toBe(8);
    expect(qc.getQueryData<DieAnnotations>(k1)?.rulers?.[0]?.id).toBe("r1");
    expect(qc.getQueryData<DieAnnotations>(k2)?.rulers?.[0]?.id).toBe("r2");
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("rolls back both dies when one part of a batch fails", async () => {
    const qc = new QueryClient();
    const k1 = annotationKeys.forDie("d1");
    const k2 = annotationKeys.forDie("d2");
    const i1 = dieAnnotations(3);
    const i2 = dieAnnotations(7);
    qc.setQueryData(k1, i1);
    qc.setQueryData(k2, i2);
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const action: AnnotationAction = {
      kind: "batch",
      actions: [
        rulerAction,
        {
          kind: "onDie",
          dieId: "d2",
          action: { kind: "upsertRuler", ruler: { id: "r2" } as never, prevRuler: null }
        }
      ]
    };

    const ok = await applyAndPersistAction(qc, "d1", action, async (partDie) => {
      if (partDie === "d2") throw new Error("conflict");
      return { ok: true, rev: 4 };
    });

    expect(ok).toBe(false);
    expect(qc.getQueryData(k1)).toEqual(i1);
    expect(qc.getQueryData(k2)).toEqual(i2);
    expect(invalidate).toHaveBeenCalledTimes(2);
  });

  it("invalidates instead of adopting when the die was not in cache", async () => {
    const qc = new QueryClient();
    const key = annotationKeys.forDie("d1");
    const invalidate = vi.spyOn(qc, "invalidateQueries");

    const ok = await applyAndPersistAction(qc, "d1", rulerAction, async () => ({ ok: true, rev: 1 }));

    expect(ok).toBe(true);
    expect(qc.getQueryData(key)).toBeUndefined();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: key });
  });
});
