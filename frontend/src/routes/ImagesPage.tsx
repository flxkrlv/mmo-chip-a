import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import type {
  ImageLibraryAsset,
  ImageLibraryCollection,
  ImageLibraryFormat,
  ImageLibraryListResponse,
  ImageLibraryScope,
  ImageLibrarySort,
  ImageLibraryUsage
} from "../api/imageLibrary";
import {
  createLibraryCollection,
  deleteLibraryCollection,
  deleteLibraryImage,
  fetchLibraryUsage,
  formatLibraryFormat,
  libraryFormatAccept,
  libraryOriginalUrl,
  libraryPreviewUrl,
  libraryThumbnailUrl,
  listLibraryImages,
  updateLibraryImage,
  uploadLibraryImage
} from "../api/imageLibrary";
import { useDies } from "../api/dies";
import { AppShell } from "../components/shell/AppShell";
import { StatusBar } from "../components/shell/StatusBar";
import { Ic } from "../icons";
import { usePageStatus } from "../lib/useUserStatus";
import { useSession } from "../state/session";
import { useToast } from "../components/Toast";
import { useDialog } from "../components/Dialog";
import { formatBytes, formatPixels } from "../lib/format";
import { ApiError } from "../api/client";

const SORT_OPTIONS: Array<{ value: ImageLibrarySort; label: string }> = [
  { value: "createdAt", label: "Added" },
  { value: "name", label: "Name" },
  { value: "size", label: "Size" },
  { value: "width", label: "Width" },
  { value: "height", label: "Height" }
];

const FORMAT_OPTIONS: ImageLibraryFormat[] = ["png", "jpeg", "webp", "tiff", "qoi"];

export function ImagesPage() {
  const [searchParams] = useSearchParams();
  const sessionDieId = useSession((s) => s.dieId);
  const dies = useDies();
  const dieId = searchParams.get("die") ?? sessionDieId ?? null;
  const dieName = useMemo(
    () => dies.data?.find((die) => die.id === dieId)?.name ?? null,
    [dies.data, dieId]
  );

  const [scope, setScope] = useState<ImageLibraryScope>("project");
  const effectiveScope: ImageLibraryScope = scope === "project" && !dieId ? "global" : scope;
  usePageStatus(effectiveScope === "project" ? dieId : null);

  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [format, setFormat] = useState<"" | ImageLibraryFormat>("");
  const [collection, setCollection] = useState("all");
  const [sort, setSort] = useState<ImageLibrarySort>("createdAt");
  const [order, setOrder] = useState<"asc" | "desc">("desc");
  const [limit, setLimit] = useState(120);
  const [refreshKey, setRefreshKey] = useState(0);

  const [data, setData] = useState<ImageLibraryListResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const toast = useToast();
  const dialog = useDialog();

  useEffect(() => {
    const handle = setTimeout(() => setDebouncedQuery(query.trim()), 200);
    return () => clearTimeout(handle);
  }, [query]);

  const refresh = useCallback(() => setRefreshKey((key) => key + 1), []);

  useEffect(() => {
    if (!dieId) {
      setScope((current) => (current === "project" ? "global" : current));
    }
  }, [dieId]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    listLibraryImages(
      effectiveScope,
      {
        q: debouncedQuery || undefined,
        format: format || undefined,
        collection: collection === "all" ? undefined : collection,
        sort,
        order,
        limit,
        offset: 0
      },
      dieId
    )
      .then((response) => {
        if (cancelled) return;
        setData(response);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError((err as Error).message);
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [effectiveScope, dieId, debouncedQuery, format, collection, sort, order, limit, refreshKey]);

  const collections: ImageLibraryCollection[] = data?.collections ?? [];
  const images = data?.images ?? [];
  const total = data?.total ?? 0;

  // A deleted collection falls back to "all".
  useEffect(() => {
    if (collection !== "all" && collections.length > 0 && !collections.some((c) => c.id === collection)) {
      setCollection("all");
    }
  }, [collection, collections]);

  const selected = useMemo(
    () => images.find((asset) => asset.id === selectedId) ?? null,
    [images, selectedId]
  );

  const handleUpload = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;
      setUploading(true);
      let uploaded = 0;
      let duplicates = 0;
      const failures: string[] = [];
      for (const file of files) {
        try {
          const result = await uploadLibraryImage(effectiveScope, file, {
            dieId: effectiveScope === "project" ? dieId : null,
            collections: collection === "all" ? undefined : [collection]
          });
          if (result.duplicate) duplicates += 1;
          else uploaded += 1;
        } catch (err) {
          failures.push(`${file.name}: ${(err as Error).message}`);
        }
      }
      setUploading(false);
      if (uploaded > 0 || duplicates > 0) {
        toast.success(
          "Library updated",
          `${uploaded} added${duplicates ? `, ${duplicates} already present` : ""}`
        );
      }
      for (const failure of failures) toast.error("Upload failed", failure);
      refresh();
    },
    [collection, dieId, effectiveScope, refresh, toast]
  );

  const handleFileInput = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(event.target.files ?? []);
      event.target.value = "";
      void handleUpload(files);
    },
    [handleUpload]
  );

  const handleDrop = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      setDragActive(false);
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (files.length > 0) void handleUpload(files);
    },
    [handleUpload]
  );

  const handleCreateCollection = useCallback(async () => {
    const name = await dialog.prompt("New collection name:");
    if (!name || !name.trim()) return;
    try {
      const created = await createLibraryCollection(
        effectiveScope,
        name.trim(),
        effectiveScope === "project" ? dieId : null
      );
      toast.success("Collection created", created.name);
      refresh();
    } catch (err) {
      toast.error("Could not create collection", (err as Error).message);
    }
  }, [dialog, dieId, effectiveScope, refresh, toast]);

  const handleDeleteCollection = useCallback(async () => {
    if (collection === "all") return;
    const current = collections.find((c) => c.id === collection);
    const ok = await dialog.confirm(
      `Delete collection "${current?.name ?? collection}"? Images stay in the library.`
    );
    if (!ok) return;
    try {
      await deleteLibraryCollection(
        effectiveScope,
        collection,
        effectiveScope === "project" ? dieId : null
      );
      setCollection("all");
      refresh();
    } catch (err) {
      toast.error("Could not delete collection", (err as Error).message);
    }
  }, [collection, collections, dialog, dieId, effectiveScope, refresh, toast]);

  const statusItems: React.ReactNode[] = [
    `${total} image${total === 1 ? "" : "s"}`,
    effectiveScope === "project" ? `project: ${dieName ?? dieId}` : "global library",
    loading ? "loading…" : "idle"
  ];
  if (uploading) statusItems.push("uploading…");

  return (
    <AppShell breadcrumb="Image Library" meta={effectiveScope === "project" ? dieName ?? dieId ?? undefined : "global"}>
      <div
        onDragOver={(event) => {
          event.preventDefault();
          if (!dragActive) setDragActive(true);
        }}
        onDragLeave={(event) => {
          if (event.currentTarget === event.target) setDragActive(false);
        }}
        onDrop={handleDrop}
        style={{ position: "relative", display: "flex", flexDirection: "column", flex: "1 1 auto", minHeight: 0 }}
      >
        <div
          style={{
            padding: "12px 24px 0",
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: 8
          }}
        >
          <div className="row" style={{ gap: 0 }}>
            <button
              className={"btn" + (effectiveScope === "global" ? " on" : "")}
              onClick={() => setScope("global")}
            >
              Global
            </button>
            <button
              className={"btn" + (effectiveScope === "project" ? " on" : "")}
              onClick={() => setScope("project")}
              disabled={!dieId}
              title={dieId ? undefined : "Open a project to browse its image library"}
            >
              {dieName ? `Project · ${dieName}` : "Project"}
            </button>
          </div>

          <label className="input m" style={{ width: 220 }}>
            <span style={{ color: "var(--ink3)", display: "inline-flex" }}>{Ic.search}</span>
            <input
              placeholder="search name, format, tag…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>

          <select
            className="input m"
            aria-label="Format filter"
            value={format}
            onChange={(event) => setFormat(event.target.value as "" | ImageLibraryFormat)}
            style={{ height: 24, color: "var(--ink2)" }}
          >
            <option value="">All formats</option>
            {FORMAT_OPTIONS.map((item) => (
              <option key={item} value={item}>
                {formatLibraryFormat(item)}
              </option>
            ))}
          </select>

          <select
            className="input m"
            aria-label="Collection filter"
            value={collection}
            onChange={(event) => setCollection(event.target.value)}
            style={{ height: 24, color: "var(--ink2)" }}
          >
            <option value="all">All collections</option>
            {collections
              .filter((item) => item.id !== "all")
              .map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
          </select>

          <button className="btn" onClick={handleCreateCollection}>
            {Ic.plus} Collection
          </button>
          {collection !== "all" && (
            <button className="btn" onClick={handleDeleteCollection}>
              {Ic.trash} Delete collection
            </button>
          )}

          <select
            className="input m"
            aria-label="Sort by"
            value={sort}
            onChange={(event) => setSort(event.target.value as ImageLibrarySort)}
            style={{ height: 24, color: "var(--ink2)" }}
          >
            {SORT_OPTIONS.map((item) => (
              <option key={item.value} value={item.value}>
                Sort: {item.label}
              </option>
            ))}
          </select>
          <button
            className="btn"
            title={order === "asc" ? "Ascending" : "Descending"}
            onClick={() => setOrder((current) => (current === "asc" ? "desc" : "asc"))}
          >
            {order === "asc" ? "↑ asc" : "↓ desc"}
          </button>

          <div style={{ flex: 1 }} />

          <button
            className="btn accent"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
          >
            {Ic.upload} {uploading ? "uploading…" : "Upload"}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept={libraryFormatAccept()}
            multiple
            style={{ display: "none" }}
            onChange={handleFileInput}
          />
        </div>

        <div
          className="m"
          style={{
            padding: "8px 24px 0",
            fontSize: 10.5,
            color: "var(--ink3)",
            display: "flex",
            gap: 10,
            flexWrap: "wrap"
          }}
        >
          <span>
            {effectiveScope === "project"
              ? "Project library travels with project ZIPs."
              : "Global library is local to this data root."}
          </span>
          <span>PNG · JPEG · WebP · TIFF · QOI · BMP (normalised to PNG)</span>
          {data && (data.limit < total || data.offset > 0) && (
            <span>
              showing {images.length} of {total}
            </span>
          )}
        </div>

        <div style={{ flex: "1 1 auto", overflow: "auto", padding: "14px 24px 24px" }}>
          {error && (
            <div
              style={{
                border: "1px solid var(--l2)",
                background: "var(--errBg)",
                color: "var(--err)",
                padding: "12px 14px",
                borderRadius: 3,
                display: "flex",
                alignItems: "center",
                gap: 10
              }}
            >
              <span className="m" style={{ fontSize: 11 }}>
                failed to load image library: {error}
              </span>
              <div style={{ flex: 1 }} />
              <button className="btn" onClick={refresh}>
                retry
              </button>
            </div>
          )}

          {!error && loading && images.length === 0 && (
            <div className="m" style={{ color: "var(--ink3)", fontSize: 11, padding: "40px 0", textAlign: "center" }}>
              loading…
            </div>
          )}

          {!error && !loading && images.length === 0 && (
            <div
              className="m"
              style={{ color: "var(--ink3)", fontSize: 11, padding: "40px 0", textAlign: "center", letterSpacing: 0.4 }}
            >
              no images in this view — drop files here or press Upload
            </div>
          )}

          {!error && images.length > 0 && (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))",
                gap: 14,
                alignContent: "start"
              }}
            >
              {images.map((asset) => (
                <LibraryCard
                  key={asset.id}
                  asset={asset}
                  scope={effectiveScope}
                  dieId={dieId}
                  onOpen={() => setSelectedId(asset.id)}
                />
              ))}
            </div>
          )}

          {!error && data && images.length < total && (
            <div style={{ display: "flex", justifyContent: "center", marginTop: 16 }}>
              <button className="btn" onClick={() => setLimit((current) => current + 120)}>
                Load more ({total - images.length} remaining)
              </button>
            </div>
          )}
        </div>

        {dragActive && (
          <div
            style={{
              position: "absolute",
              inset: 0,
              background: "rgba(0,0,0,0.45)",
              border: "2px dashed var(--accent)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              color: "#fff",
              fontSize: 14,
              pointerEvents: "none",
              zIndex: 5
            }}
          >
            Drop images to upload into {effectiveScope === "project" ? "project" : "global"} library
          </div>
        )}
      </div>

      <StatusBar items={statusItems} />

      {selected && (
        <AssetDetailModal
          asset={selected}
          scope={effectiveScope}
          dieId={dieId}
          collections={collections}
          onClose={() => setSelectedId(null)}
          onChanged={() => {
            refresh();
          }}
          onDeleted={() => {
            setSelectedId(null);
            refresh();
          }}
        />
      )}
    </AppShell>
  );
}

function LibraryCard({
  asset,
  scope,
  dieId,
  onOpen
}: {
  asset: ImageLibraryAsset;
  scope: ImageLibraryScope;
  dieId: string | null;
  onOpen: () => void;
}) {
  const [failed, setFailed] = useState(false);
  const usageCount = asset.usage?.count ?? 0;
  return (
    <article
      className="thumb-card"
      onClick={onOpen}
      role="button"
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen();
        }
      }}
      style={{ position: "relative", cursor: "pointer" }}
    >
      <div
        style={{
          height: 140,
          position: "relative",
          overflow: "hidden",
          background: "#1c1c1c",
          backgroundImage:
            "repeating-linear-gradient(135deg, #2c2c2c 0 1px, transparent 1px 6px), repeating-linear-gradient(45deg, #181818 0 1px, transparent 1px 9px)"
        }}
      >
        {!failed && (
          <img
            src={libraryThumbnailUrl(scope, asset.id, dieId, asset.updatedAt)}
            alt=""
            loading="lazy"
            onError={() => setFailed(true)}
            style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "contain" }}
          />
        )}
        <span className="chip" style={{ position: "absolute", top: 6, left: 6 }}>
          {formatLibraryFormat(asset.format)}
        </span>
        {usageCount > 0 && (
          <span className="chip on" style={{ position: "absolute", top: 6, right: 6 }} title="Referenced by project data">
            used ×{usageCount}
          </span>
        )}
      </div>
      <div style={{ padding: "8px 10px" }}>
        <div
          style={{
            fontSize: 12,
            fontWeight: 500,
            color: "var(--ink)",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap"
          }}
          title={asset.name}
        >
          {asset.name}
        </div>
        <div className="m" style={{ fontSize: 10.5, color: "var(--ink3)", marginTop: 3 }}>
          {formatPixels(asset.width, asset.height)} · {formatBytes(asset.size)}
        </div>
        <div
          className="m"
          style={{
            fontSize: 10,
            color: "var(--ink3)",
            marginTop: 2,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap"
          }}
          title={asset.originalFilename}
        >
          {asset.originalFilename}
        </div>
      </div>
    </article>
  );
}

function AssetDetailModal({
  asset,
  scope,
  dieId,
  collections,
  onClose,
  onChanged,
  onDeleted
}: {
  asset: ImageLibraryAsset;
  scope: ImageLibraryScope;
  dieId: string | null;
  collections: ImageLibraryCollection[];
  onClose: () => void;
  onChanged: () => void;
  onDeleted: () => void;
}) {
  const toast = useToast();
  const dialog = useDialog();
  const [busy, setBusy] = useState(false);
  const [usage, setUsage] = useState<ImageLibraryUsage | null>(asset.usage ?? null);
  const [usageError, setUsageError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchLibraryUsage(scope, asset.id, dieId)
      .then((result) => {
        if (!cancelled) setUsage(result);
      })
      .catch(() => {
        // Usage details are informational; the list payload may already carry them.
      });
    return () => {
      cancelled = true;
    };
  }, [asset.id, scope, dieId]);

  async function toggleCollection(collectionId: string, checked: boolean) {
    const current = new Set(asset.collections);
    if (checked) current.add(collectionId);
    else current.delete(collectionId);
    if (collectionId !== "all") {
      if (checked) current.add("all");
    } else if (!checked) {
      return; // every asset belongs to "all"
    }
    setBusy(true);
    try {
      await updateLibraryImage(scope, asset.id, { collections: Array.from(current) }, dieId);
      onChanged();
    } catch (err) {
      toast.error("Could not update collections", (err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function rename() {
    const next = await dialog.prompt(`Rename "${asset.name}" to:`, asset.name);
    if (!next || !next.trim() || next.trim() === asset.name) return;
    setBusy(true);
    try {
      await updateLibraryImage(scope, asset.id, { name: next.trim() }, dieId);
      onChanged();
    } catch (err) {
      toast.error("Rename failed", (err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    const ok = await dialog.confirm(
      `Delete "${asset.name}" from the ${scope} image library?\n\nThe stored original is removed from this scope only.`
    );
    if (!ok) return;
    setBusy(true);
    setUsageError(null);
    try {
      await deleteLibraryImage(scope, asset.id, dieId);
      toast.success("Image deleted", asset.name);
      onDeleted();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const body = err.body as { usage?: ImageLibraryUsage; message?: string } | null;
        if (body?.usage) setUsage(body.usage);
        setUsageError("Image is still referenced and cannot be deleted.");
      } else {
        toast.error("Delete failed", (err as Error).message);
      }
    } finally {
      setBusy(false);
    }
  }

  const customCollections = collections.filter((c) => c.id !== "all");

  return (
    <div
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1000,
        background: "rgba(0,0,0,0.52)",
        display: "grid",
        placeItems: "center",
        padding: 20
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label={`Image details for ${asset.name}`}
        onClick={(event) => event.stopPropagation()}
        style={{
          width: "min(860px, 100%)",
          maxHeight: "min(86vh, 760px)",
          overflow: "auto",
          background: "var(--card)",
          color: "var(--ink)",
          border: "1px solid var(--l2)",
          borderRadius: 8,
          boxShadow: "0 18px 60px rgba(0,0,0,.45)",
          padding: 16
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 12 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="m" style={{ fontSize: 10.5, letterSpacing: 0.7, color: "var(--ink3)" }}>
              {scope === "project" ? "PROJECT IMAGE LIBRARY" : "GLOBAL IMAGE LIBRARY"} · {formatLibraryFormat(asset.format)}
            </div>
            <strong style={{ fontSize: 14 }}>{asset.name}</strong>
          </div>
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "#141416",
            border: "1px solid var(--l2)",
            borderRadius: 4,
            minHeight: 200,
            maxHeight: 340,
            overflow: "hidden",
            marginBottom: 12
          }}
        >
          <img
            src={libraryPreviewUrl(scope, asset.id, dieId, asset.updatedAt)}
            alt={asset.name}
            style={{ maxWidth: "100%", maxHeight: 340, objectFit: "contain" }}
          />
        </div>

        <div className="m" style={{ fontSize: 11, color: "var(--ink2)", marginBottom: 10 }}>
          {formatPixels(asset.width, asset.height)} · {formatBytes(asset.size)} · {asset.originalFilename}
        </div>
        <div className="m" style={{ fontSize: 10, color: "var(--ink3)", marginBottom: 12, wordBreak: "break-all" }}>
          sha256 {asset.id} · added {new Date(asset.createdAt).toLocaleString()} · updated{" "}
          {new Date(asset.updatedAt).toLocaleString()}
        </div>

        <div className="row" style={{ flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
          <a
            className="btn"
            href={libraryOriginalUrl(scope, asset.id, dieId, asset.updatedAt)}
            download={asset.originalFilename}
          >
            {Ic.download} Download original
          </a>
          <button className="btn" onClick={rename} disabled={busy}>
            Rename
          </button>
          <button className="btn" onClick={remove} disabled={busy} style={{ color: "var(--bad)" }}>
            {Ic.trash} Delete
          </button>
        </div>

        {usageError && (
          <div
            className="m"
            style={{
              fontSize: 11,
              color: "var(--bad)",
              background: "var(--errBg)",
              border: "1px solid var(--l2)",
              borderRadius: 3,
              padding: "8px 10px",
              marginBottom: 12
            }}
          >
            {usageError}
          </div>
        )}

        <div className="m" style={{ fontSize: 10.5, letterSpacing: 0.7, color: "var(--ink3)", marginBottom: 6 }}>
          COLLECTIONS
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 14 }}>
          {customCollections.length === 0 && (
            <span className="m" style={{ fontSize: 11, color: "var(--ink3)" }}>
              No custom collections yet.
            </span>
          )}
          {customCollections.map((collection) => {
            const checked = asset.collections.includes(collection.id);
            return (
              <label
                key={collection.id}
                className="chip"
                style={{ cursor: busy ? "default" : "pointer", gap: 5 }}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={busy}
                  onChange={(event) => void toggleCollection(collection.id, event.target.checked)}
                />
                {collection.name}
              </label>
            );
          })}
        </div>

        <div className="m" style={{ fontSize: 10.5, letterSpacing: 0.7, color: "var(--ink3)", marginBottom: 6 }}>
          USAGE
        </div>
        {!usage || usage.references.length === 0 ? (
          <p className="m" style={{ fontSize: 11, color: "var(--ink3)", margin: 0 }}>
            Not referenced by any project source or saved session.
          </p>
        ) : (
          <ul className="m" style={{ margin: 0, paddingLeft: 18, fontSize: 11, color: "var(--ink2)", lineHeight: 1.6 }}>
            {usage.references.map((ref, index) => (
              <li key={`${ref.kind}-${ref.sourceId ?? ref.sessionId ?? index}`}>
                {ref.kind === "base" && `Base image of ${ref.dieName ?? ref.dieId ?? "project"}`}
                {ref.kind === "overlay" && `Overlay "${ref.label ?? ref.sourceId ?? "source"}" in ${ref.dieName ?? ref.dieId ?? "project"}`}
                {ref.kind === "workspace" && `Workspace session "${ref.label ?? ref.sessionId ?? "session"}"`}
                {ref.dieName ? ` (${ref.dieName})` : ""}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
