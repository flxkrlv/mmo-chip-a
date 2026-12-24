// ── Image Library (Gate 6) ────────────────────────────────────────

export type ImageLibraryScope = "global" | "project";
export type ImageLibraryFormat = "png" | "jpeg" | "webp" | "tiff" | "qoi";
export type ImageLibrarySort = "name" | "createdAt" | "size" | "width" | "height";

export interface ImageLibraryCollection {
  id: string;
  name: string;
  createdAt: string;
}

export interface ImageLibraryAsset {
  /** SHA-256 of the stored original bytes. Unique within one scope. */
  id: string;
  name: string;
  originalFilename: string;
  /** Decoded format, not the filename extension. */
  format: ImageLibraryFormat;
  width: number;
  height: number;
  size: number;
  createdAt: string;
  updatedAt: string;
  /** Collection ids. Always contains the built-in "all" collection. */
  collections: string[];
  /** Present on project list responses (base/overlay refs). */
  usage?: ImageLibraryUsage;
}

export interface ImageLibraryUsageRef {
  kind: "base" | "overlay" | "workspace";
  dieId?: string;
  dieName?: string;
  /** Overlay source id or legacy filename. */
  sourceId?: string;
  sessionId?: string;
  label?: string;
}

export interface ImageLibraryUsage {
  assetId: string;
  references: ImageLibraryUsageRef[];
  count: number;
}

export interface ImageLibraryListResponse {
  images: ImageLibraryAsset[];
  total: number;
  /** Present on list calls; all collections in the scope. */
  collections?: ImageLibraryCollection[];
  limit: number;
  offset: number;
}

export interface ImageLibraryListQuery {
  q?: string;
  format?: ImageLibraryFormat;
  collection?: string;
  sort?: ImageLibrarySort;
  order?: "asc" | "desc";
  limit?: number;
  offset?: number;
}

export interface ImageLibraryUpdateRequest {
  name?: string;
  collections?: string[];
  originalFilename?: string;
  width?: number;
  height?: number;
}

export const IMAGE_LIBRARY_DEFAULT_COLLECTION = "all";
