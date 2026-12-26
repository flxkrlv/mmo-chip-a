import type {
  WorkspaceAutoResult,
  WorkspaceSession,
  WorkspaceSessionsFile,
  WorkspaceStitchItem,
  WorkspaceStitchConfig
} from "shared/imageWorkspace";
import { apiDelete, apiGet, apiPost, apiPut } from "./client";

export interface StitchJobView {
  jobId: string;
  status: "queued" | "running" | "done" | "error" | "cancelled";
  phase: string;
  progress: number;
  message: string;
  resultAssetId?: string;
  items?: WorkspaceStitchItem[];
  error?: string;
  width?: number;
  height?: number;
  elapsedMs?: number;
}

export interface RenderWorkspaceResult {
  ok: true;
  asset: { id: string; name: string; width: number; height: number };
  width: number;
  height: number;
  frame?: "reference" | "movingBounds";
  modelKind?: string;
  interpolation?: string;
}

function workspaceBase(dieId: string): string {
  return `/api/dies/${encodeURIComponent(dieId)}/image-workspace`;
}

export async function listWorkspaceSessions(
  dieId: string
): Promise<WorkspaceSessionsFile> {
  return apiGet<WorkspaceSessionsFile>(`${workspaceBase(dieId)}/sessions`);
}

export async function putWorkspaceSession(
  dieId: string,
  session: WorkspaceSession
): Promise<WorkspaceSession> {
  const response = await apiPut<{ session: WorkspaceSession }>(
    `${workspaceBase(dieId)}/sessions`,
    { session }
  );
  return response.session;
}

export async function deleteWorkspaceSession(
  dieId: string,
  sessionId: string
): Promise<void> {
  await apiDelete<{ ok: true }>(
    `${workspaceBase(dieId)}/sessions/${encodeURIComponent(sessionId)}`
  );
}

export async function autoRegisterWorkspace(
  dieId: string,
  session: WorkspaceSession
): Promise<WorkspaceAutoResult> {
  const response = await apiPost<{ result: WorkspaceAutoResult }>(
    `${workspaceBase(dieId)}/register`,
    { session }
  );
  return response.result;
}

export async function renderWorkspaceCopy(
  dieId: string,
  session: WorkspaceSession
): Promise<RenderWorkspaceResult> {
  return apiPost<RenderWorkspaceResult>(`${workspaceBase(dieId)}/render`, {
    session
  });
}

export async function startWorkspaceStitch(
  dieId: string,
  session: WorkspaceSession,
  action: "auto" | "refine" | "render" = "render"
): Promise<{ jobId: string; status: "queued" }> {
  return apiPost<{ jobId: string; status: "queued" }>(
    `${workspaceBase(dieId)}/stitch`,
    { session, action }
  );
}

export async function getWorkspaceStitchJob(
  dieId: string,
  jobId: string,
  signal?: AbortSignal
): Promise<StitchJobView> {
  return apiGet<StitchJobView>(
    `${workspaceBase(dieId)}/stitch/${encodeURIComponent(jobId)}`,
    signal
  );
}

export async function cancelWorkspaceStitchJob(
  dieId: string,
  jobId: string
): Promise<void> {
  await apiDelete<{ ok: true }>(
    `${workspaceBase(dieId)}/stitch/${encodeURIComponent(jobId)}`
  );
}

export type { WorkspaceStitchConfig };
