import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceAutoResult, WorkspaceSession } from "shared/imageWorkspace";
import {
  autoRegisterWorkspace,
  cancelWorkspaceStitchJob,
  deleteWorkspaceSession,
  getWorkspaceStitchJob,
  listWorkspaceSessions,
  putWorkspaceSession,
  renderWorkspaceCopy,
  startWorkspaceStitch
} from "./imageWorkspace";

const calls = vi.hoisted(() => ({
  get: [] as Array<{ path: string; signal?: AbortSignal }>,
  put: [] as Array<{ path: string; body: unknown }>,
  post: [] as Array<{ path: string; body: unknown }>,
  del: [] as string[]
}));

vi.mock("./client", () => ({
  apiGet: vi.fn(async (path: string, signal?: AbortSignal) => {
    calls.get.push({ path, signal });
    if (path.endsWith("/sessions")) return { version: 1, sessions: [{ id: "ws-1" }] };
    return { jobId: "st-1", status: "running", phase: "prepare", progress: 12, message: "..." };
  }),
  apiPut: vi.fn(async (path: string, body: unknown) => {
    calls.put.push({ path, body });
    return { session: { ...(body as { session: WorkspaceSession }).session, id: "ws-saved" } };
  }),
  apiPost: vi.fn(async (path: string, body: unknown) => {
    calls.post.push({ path, body });
    if (path.endsWith("/register")) {
      return { result: { method: "ncc", params: {}, dx: 1, dy: 2, rotationDeg: 0, scale: 1, score: 0.9 } };
    }
    if (path.endsWith("/render")) {
      return {
        ok: true,
        asset: { id: "a".repeat(64), name: "reg.png", width: 10, height: 20 },
        width: 10,
        height: 20,
        frame: "reference",
        modelKind: "affine",
        interpolation: "bilinear"
      };
    }
    return { jobId: "st-new", status: "queued" };
  }),
  apiDelete: vi.fn(async (path: string) => {
    calls.del.push(path);
    return { ok: true };
  })
}));

const session = {
  id: "",
  name: "Session",
  mode: "registration",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  sources: [],
  referenceId: null,
  moveId: null,
  transform: { dx: 0, dy: 0, rotationDeg: 0, scale: 1, pivotX: 0, pivotY: 0, flipX: false, flipY: false },
  controlPoints: [],
  method: "manual"
} satisfies WorkspaceSession;

describe("image workspace API client", () => {
  beforeEach(() => {
    calls.get.length = 0;
    calls.put.length = 0;
    calls.post.length = 0;
    calls.del.length = 0;
  });

  it("encodes the project id and returns the sessions file", async () => {
    const result = await listWorkspaceSessions("die/1");
    expect(calls.get[0]).toEqual({
      path: "/api/dies/die%2F1/image-workspace/sessions",
      signal: undefined
    });
    expect(result).toEqual({ version: 1, sessions: [{ id: "ws-1" }] });
  });

  it("puts a session wrapped in { session } and unwraps the saved session", async () => {
    const saved = await putWorkspaceSession("die-1", session);
    expect(calls.put[0]).toEqual({
      path: "/api/dies/die-1/image-workspace/sessions",
      body: { session }
    });
    expect(saved.id).toBe("ws-saved");
  });

  it("deletes sessions and stitch jobs with encoded ids", async () => {
    await deleteWorkspaceSession("die-1", "ws/9");
    await cancelWorkspaceStitchJob("die-1", "st/9");
    expect(calls.del).toEqual([
      "/api/dies/die-1/image-workspace/sessions/ws%2F9",
      "/api/dies/die-1/image-workspace/stitch/st%2F9"
    ]);
  });

  it("posts session bodies to register/render/stitch and unwraps results", async () => {
    const auto: WorkspaceAutoResult = await autoRegisterWorkspace("die-1", session);
    expect(auto.method).toBe("ncc");
    const rendered = await renderWorkspaceCopy("die-1", session);
    expect(rendered.ok).toBe(true);
    expect(rendered.width).toBe(10);
    expect(rendered.frame).toBe("reference");
    expect(rendered.modelKind).toBe("affine");
    expect(rendered.interpolation).toBe("bilinear");
    const started = await startWorkspaceStitch("die-1", session);
    expect(started).toEqual({ jobId: "st-new", status: "queued" });
    expect(calls.post.map((call) => call.path)).toEqual([
      "/api/dies/die-1/image-workspace/register",
      "/api/dies/die-1/image-workspace/render",
      "/api/dies/die-1/image-workspace/stitch"
    ]);
    expect(calls.post.every((call) => (call.body as { session: WorkspaceSession }).session === session)).toBe(true);
  });

  it("gets a stitch job view and forwards the abort signal", async () => {
    const controller = new AbortController();
    const view = await getWorkspaceStitchJob("die-1", "st 1", controller.signal);
    expect(calls.get[0]).toEqual({
      path: "/api/dies/die-1/image-workspace/stitch/st%201",
      signal: controller.signal
    });
    expect(view.status).toBe("running");
    expect(view.progress).toBe(12);
  });
});
