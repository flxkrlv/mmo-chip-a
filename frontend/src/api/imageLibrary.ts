import type {
  ImageLibraryAsset,
  ImageLibraryCollection,
  ImageLibraryFormat,
  ImageLibraryListQuery,
  ImageLibraryListResponse,
  ImageLibraryScope,
  ImageLibrarySort,
  ImageLibraryUsage
} from "shared/imageLibrary";
import { apiDelete, apiGet, apiPatch, apiPost, apiUpload } from "./client";

export type {
  ImageLibraryAsset,
  ImageLibraryCollection,
  ImageLibraryFormat,
  ImageLibraryListQuery,
  ImageLibraryListResponse,
  ImageLibraryScope,
  ImageLibrarySort,
  ImageLibraryUsage
};

function scopeBase(scope: ImageLibraryScope, dieId?: string | null): string {
  if (scope === "project") {
    if (!dieId) throw new Error("Project scope requires a project id");
    return `/api/dies/${encodeURIComponent(dieId)}/image-library`;
  }
  return "/api/image-library";
}

function queryString(query: ImageLibraryListQuery): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === "") continue;
    params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}

export function libraryThumbnailUrl(
  scope: ImageLibraryScope,
  assetId: string,
  dieId?: string | null,
  version?: string
): string {
  const versionPart = version ? `?v=${encodeURIComponent(version)}` : "";
  return `${scopeBase(scope, dieId)}/${encodeURIComponent(assetId)}/thumbnail${versionPart}`;
}

export function libraryPreviewUrl(
  scope: ImageLibraryScope,
  assetId: string,
  dieId?: string | null,
  version?: string
): string {
  const versionPart = version ? `?v=${encodeURIComponent(version)}` : "";
  return `${scopeBase(scope, dieId)}/${encodeURIComponent(assetId)}/preview${versionPart}`;
}

export interface ImageLibraryTileLevel {
  z: number;
  width: number;
  height: number;
  columns: number;
  rows: number;
  scale: number;
}

export interface ImageLibraryTileManifest {
  id: string;
  width: number;
  height: number;
  tileSize: number;
  tileFormat: "png";
  maxZoomLevel: number;
  levels: ImageLibraryTileLevel[];
}

function tileVersionQuery(version?: string): string {
  return version ? `?v=${encodeURIComponent(version)}` : "";
}

/** Lazy 512 px tile pyramid manifest for a library asset (Image Workspace zoom). */
export function libraryTileManifestUrl(
  scope: ImageLibraryScope,
  assetId: string,
  dieId?: string | null,
  version?: string
): string {
  return `${scopeBase(scope, dieId)}/${encodeURIComponent(assetId)}/tiles/manifest${tileVersionQuery(version)}`;
}

/** One tile of a library asset's pyramid. `priority` orders the server queue. */
export function libraryTileUrl(
  scope: ImageLibraryScope,
  assetId: string,
  z: number,
  x: number,
  y: number,
  dieId?: string | null,
  version?: string,
  priority?: number
): string {
  const params = new URLSearchParams();
  if (version) params.set("v", version);
  if (typeof priority === "number" && Number.isFinite(priority)) params.set("p", String(Math.round(priority)));
  const query = params.toString();
  return `${scopeBase(scope, dieId)}/${encodeURIComponent(assetId)}/tiles/${z}/${x}/${y}${query ? `?${query}` : ""}`;
}

export function libraryOriginalUrl(
  scope: ImageLibraryScope,
  assetId: string,
  dieId?: string | null,
  version?: string
): string {
  const versionPart = version ? `?v=${encodeURIComponent(version)}` : "";
  return `${scopeBase(scope, dieId)}/${encodeURIComponent(assetId)}/original${versionPart}`;
}

export async function listLibraryImages(
  scope: ImageLibraryScope,
  query: ImageLibraryListQuery = {},
  dieId?: string | null
): Promise<ImageLibraryListResponse> {
  return apiGet<ImageLibraryListResponse>(`${scopeBase(scope, dieId)}${queryString(query)}`);
}

export async function listLibraryCollections(
  scope: ImageLibraryScope,
  dieId?: string | null
): Promise<ImageLibraryCollection[]> {
  const response = await apiGet<{ collections: ImageLibraryCollection[] }>(
    `${scopeBase(scope, dieId)}/collections`
  );
  return response.collections;
}

export async function createLibraryCollection(
  scope: ImageLibraryScope,
  name: string,
  dieId?: string | null
): Promise<ImageLibraryCollection> {
  const response = await apiPost<{ collection: ImageLibraryCollection }>(
    `${scopeBase(scope, dieId)}/collections`,
    { name }
  );
  return response.collection;
}

export async function deleteLibraryCollection(
  scope: ImageLibraryScope,
  collectionId: string,
  dieId?: string | null
): Promise<void> {
  await apiDelete<{ ok: true }>(
    `${scopeBase(scope, dieId)}/collections/${encodeURIComponent(collectionId)}`
  );
}

export async function uploadLibraryImage(
  scope: ImageLibraryScope,
  file: File,
  options: { name?: string; collections?: string[]; dieId?: string | null } = {}
): Promise<{ image: ImageLibraryAsset; duplicate: boolean }> {
  const form = new FormData();
  form.append("file", file);
  if (options.name) form.append("name", options.name);
  for (const id of options.collections ?? []) form.append("collections", id);
  return apiUpload<{ image: ImageLibraryAsset; duplicate: boolean }>(
    `${scopeBase(scope, options.dieId)}/upload`,
    form
  );
}

export async function updateLibraryImage(
  scope: ImageLibraryScope,
  assetId: string,
  patch: { name?: string; collections?: string[] },
  dieId?: string | null
): Promise<ImageLibraryAsset> {
  const response = await apiPatch<{ image: ImageLibraryAsset }>(
    `${scopeBase(scope, dieId)}/${encodeURIComponent(assetId)}`,
    patch
  );
  return response.image;
}

export async function deleteLibraryImage(
  scope: ImageLibraryScope,
  assetId: string,
  dieId?: string | null
): Promise<void> {
  await apiDelete<{ ok: true }>(
    `${scopeBase(scope, dieId)}/${encodeURIComponent(assetId)}`
  );
}

export async function fetchLibraryUsage(
  scope: ImageLibraryScope,
  assetId: string,
  dieId?: string | null
): Promise<ImageLibraryUsage> {
  return apiGet<ImageLibraryUsage>(
    `${scopeBase(scope, dieId)}/${encodeURIComponent(assetId)}/usage`
  );
}

export interface InsertOverlayFromLibraryResult {
  image: {
    id: string;
    name: string;
    originalFilename: string;
    size: number;
    width: number;
    height: number;
    tileSize: number;
    tileFormat: "jpg" | "png" | "qoi";
    hasAlpha: boolean;
    maxZoomLevel: number;
    levels: Array<{
      z: number;
      width: number;
      height: number;
      columns: number;
      rows: number;
      scale: number;
    }>;
    ready: boolean;
    createdAt: string;
    updatedAt: string;
    libraryAssetId?: string;
  };
}

export async function insertOverlayFromLibrary(
  dieId: string,
  assetId: string,
  scope: ImageLibraryScope,
  name?: string
): Promise<InsertOverlayFromLibraryResult> {
  return apiPost<InsertOverlayFromLibraryResult>(
    `/api/dies/${encodeURIComponent(dieId)}/overlay-images/from-library`,
    { assetId, scope, name }
  );
}

export function formatLibraryFormat(format: ImageLibraryFormat): string {
  switch (format) {
    case "jpeg":
      return "JPEG";
    case "tiff":
      return "TIFF";
    default:
      return format.toUpperCase();
  }
}

export function libraryFormatAccept(): string {
  return "image/png,image/jpeg,image/webp,image/tiff,image/bmp,.png,.jpg,.jpeg,.webp,.tif,.tiff,.bmp";
}
