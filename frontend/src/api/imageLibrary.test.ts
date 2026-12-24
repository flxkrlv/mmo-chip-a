import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  get: [] as Array<{ path: string }>,
  post: [] as Array<{ path: string; body: unknown }>,
  patch: [] as Array<{ path: string; body: unknown }>,
  delete: [] as Array<{ path: string }>,
  upload: [] as Array<{ path: string; form: FormData }>
}));

vi.mock("./client", () => ({
  apiGet: vi.fn(async (path: string) => {
    calls.get.push({ path });
    if (path.endsWith("/collections")) return { collections: [{ id: "all", name: "All", createdAt: "" }] };
    if (path.endsWith("/usage")) return { assetId: "a".repeat(64), references: [], count: 0 };
    return { images: [], total: 0, limit: 200, offset: 0 };
  }),
  apiPost: vi.fn(async (path: string, body: unknown) => {
    calls.post.push({ path, body });
    if (path.endsWith("/collections")) return { collection: { id: "col-1", name: "Tag", createdAt: "" } };
    return { image: { id: "overlay-1", name: "x" } };
  }),
  apiPatch: vi.fn(async (path: string, body: unknown) => {
    calls.patch.push({ path, body });
    return { image: { id: "a".repeat(64), name: "Renamed" } };
  }),
  apiDelete: vi.fn(async (path: string) => {
    calls.delete.push({ path });
    return { ok: true };
  }),
  apiUpload: vi.fn(async (path: string, form: FormData) => {
    calls.upload.push({ path, form });
    return { image: { id: "b".repeat(64) }, duplicate: false };
  })
}));

import {
  createLibraryCollection,
  deleteLibraryCollection,
  deleteLibraryImage,
  fetchLibraryUsage,
  formatLibraryFormat,
  insertOverlayFromLibrary,
  libraryOriginalUrl,
  libraryPreviewUrl,
  libraryThumbnailUrl,
  listLibraryCollections,
  listLibraryImages,
  updateLibraryImage,
  uploadLibraryImage
} from "./imageLibrary";

const ASSET = "a".repeat(64);

beforeEach(() => {
  calls.get.length = 0;
  calls.post.length = 0;
  calls.patch.length = 0;
  calls.delete.length = 0;
  calls.upload.length = 0;
});

describe("imageLibrary API client", () => {
  it("targets global and project scopes with encoded ids and query strings", async () => {
    await listLibraryImages("global", { q: "wafer map", format: "png", collection: "col-1", sort: "name", order: "asc", limit: 50, offset: 10 });
    await listLibraryImages("project", { format: "qoi" }, "die/1");
    await listLibraryCollections("project", "die-9");
    await fetchLibraryUsage("global", ASSET);

    expect(calls.get.map((c) => c.path)).toEqual([
      "/api/image-library?q=wafer+map&format=png&collection=col-1&sort=name&order=asc&limit=50&offset=10",
      "/api/dies/die%2F1/image-library?format=qoi",
      "/api/dies/die-9/image-library/collections",
      `/api/image-library/${ASSET}/usage`
    ]);
  });

  it("uploads through the scope endpoint and sends optional name/collections", async () => {
    const file = new File([new Uint8Array([1, 2, 3])], "photo.png", { type: "image/png" });
    await uploadLibraryImage("project", file, { dieId: "die-1", name: "Base", collections: ["all", "col-1"] });
    await uploadLibraryImage("global", file);

    expect(calls.upload).toHaveLength(2);
    expect(calls.upload[0].path).toBe("/api/dies/die-1/image-library/upload");
    expect(calls.upload[0].form.get("file")).toBeInstanceOf(File);
    expect(calls.upload[0].form.get("name")).toBe("Base");
    expect(calls.upload[0].form.getAll("collections")).toEqual(["all", "col-1"]);
    expect(calls.upload[1].path).toBe("/api/image-library/upload");
    expect(calls.upload[1].form.get("name")).toBeNull();
  });

  it("renames, tags, deletes and manages collections per scope", async () => {
    await updateLibraryImage("project", ASSET, { name: "Renamed", collections: ["all"] }, "die-1");
    await deleteLibraryImage("global", ASSET);
    await createLibraryCollection("global", "Deadbug");
    await deleteLibraryCollection("project", "col-1", "die-1");

    expect(calls.patch).toEqual([
      { path: `/api/dies/die-1/image-library/${ASSET}`, body: { name: "Renamed", collections: ["all"] } }
    ]);
    expect(calls.delete.map((c) => c.path)).toEqual([
      `/api/image-library/${ASSET}`,
      "/api/dies/die-1/image-library/collections/col-1"
    ]);
    expect(calls.post).toEqual([{ path: "/api/image-library/collections", body: { name: "Deadbug" } }]);
  });

  it("inserts an overlay source from a library asset", async () => {
    const result = await insertOverlayFromLibrary("die-1", ASSET, "global", "Film");
    expect(calls.post).toEqual([
      {
        path: "/api/dies/die-1/overlay-images/from-library",
        body: { assetId: ASSET, scope: "global", name: "Film" }
      }
    ]);
    expect(result.image.id).toBe("overlay-1");
  });

  it("builds versioned asset URLs and human format labels", () => {
    expect(libraryThumbnailUrl("project", ASSET, "die-1", "2026-01-01")).toBe(
      `/api/dies/die-1/image-library/${ASSET}/thumbnail?v=2026-01-01`
    );
    expect(libraryPreviewUrl("global", ASSET)).toBe(`/api/image-library/${ASSET}/preview`);
    expect(libraryOriginalUrl("global", ASSET, null, "v2")).toBe(`/api/image-library/${ASSET}/original?v=v2`);
    expect(formatLibraryFormat("jpeg")).toBe("JPEG");
    expect(formatLibraryFormat("tiff")).toBe("TIFF");
    expect(formatLibraryFormat("qoi")).toBe("QOI");
  });
});
