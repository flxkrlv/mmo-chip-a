import { useCallback, useEffect, useMemo, useState } from "react";
import type { ImageLibraryAsset, ImageLibraryScope } from "shared/imageLibrary";
import {
  formatLibraryFormat,
  insertOverlayFromLibrary,
  libraryThumbnailUrl,
  listLibraryImages
} from "../../api/imageLibrary";
import type { OverlayImageSource } from "../../api/overlayImages";
import { Ic } from "../../icons";
import { useI18n } from "../../i18n/useI18n";

type Props = {
  dieId: string;
  onPicked: (image: OverlayImageSource) => void;
  onClose: () => void;
  onError?: (message: string, detail?: string) => void;
};

/**
 * Pick an existing Image Library asset (global or current project) and insert
 * it as a tiled overlay source. The backend copies the original through the
 * normal overlay import pipeline so the project stays ZIP-portable.
 */
export function ImageLibraryPickerDialog({ dieId, onPicked, onClose, onError }: Props) {
  const { t } = useI18n();
  const [scope, setScope] = useState<ImageLibraryScope>("project");
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [images, setImages] = useState<ImageLibraryAsset[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    const handle = setTimeout(() => setDebouncedQuery(query.trim()), 200);
    return () => clearTimeout(handle);
  }, [query]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    listLibraryImages(scope, { q: debouncedQuery || undefined, sort: "name", order: "asc", limit: 200 }, dieId)
      .then((response) => {
        if (cancelled) return;
        setImages(response.images);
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
  }, [scope, debouncedQuery, dieId]);

  const pick = useCallback(
    async (asset: ImageLibraryAsset) => {
      if (busyId) return;
      setBusyId(asset.id);
      try {
        const result = await insertOverlayFromLibrary(dieId, asset.id, scope, asset.name);
        onPicked(result.image as OverlayImageSource);
        onClose();
      } catch (err) {
        setBusyId(null);
        const message = (err as Error).message;
        if (onError) onError(t("dialogs:picker.couldNotAdd"), message);
        else setError(message);
      }
    },
    [busyId, dieId, onClose, onError, onPicked, scope, t]
  );

  const header = useMemo(
    () => (scope === "project" ? t("dialogs:picker.projectLibrary") : t("dialogs:picker.globalLibrary")),
    [scope, t]
  );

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
        aria-label={t("dialogs:picker.aria")}
        onClick={(event) => event.stopPropagation()}
        style={{
          width: "min(820px, 100%)",
          maxHeight: "min(84vh, 720px)",
          display: "flex",
          flexDirection: "column",
          background: "var(--card)",
          color: "var(--ink)",
          border: "1px solid var(--l2)",
          borderRadius: 8,
          boxShadow: "0 18px 60px rgba(0,0,0,.45)",
          padding: 14
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="m" style={{ fontSize: 10.5, letterSpacing: 0.7, color: "var(--ink3)" }}>
              {t("dialogs:picker.overlaySource")}
            </div>
            <strong style={{ fontSize: 13 }}>{header}</strong>
          </div>
          <div className="row" style={{ gap: 0 }}>
            <button
              className={"btn" + (scope === "project" ? " on" : "")}
              onClick={() => setScope("project")}
            >
              {t("dialogs:picker.project")}
            </button>
            <button
              className={"btn" + (scope === "global" ? " on" : "")}
              onClick={() => setScope("global")}
            >
              {t("dialogs:picker.global")}
            </button>
          </div>
          <label className="input m" style={{ width: 200 }}>
            <span style={{ color: "var(--ink3)", display: "inline-flex" }}>{Ic.search}</span>
            <input
              placeholder={t("dialogs:picker.searchPlaceholder")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              autoFocus
            />
          </label>
          <button className="btn" onClick={onClose}>
            {t("dialogs:picker.close")}
          </button>
        </div>

        <div style={{ flex: "1 1 auto", overflow: "auto", minHeight: 0 }}>
          {error && (
            <div className="m" style={{ fontSize: 11, color: "var(--bad)", padding: "8px 2px" }}>
              {error}
            </div>
          )}
          {loading && images.length === 0 && (
            <div className="m" style={{ fontSize: 11, color: "var(--ink3)", padding: "30px 0", textAlign: "center" }}>
              {t("dialogs:picker.loading")}
            </div>
          )}
          {!loading && !error && images.length === 0 && (
            <div className="m" style={{ fontSize: 11, color: "var(--ink3)", padding: "30px 0", textAlign: "center" }}>
              {t("dialogs:picker.empty")}
            </div>
          )}
          {images.length > 0 && (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))",
                gap: 10
              }}
            >
              {images.map((asset) => (
                <button
                  key={asset.id}
                  type="button"
                  disabled={busyId !== null}
                  onClick={() => void pick(asset)}
                  title={t("dialogs:picker.insertTitle", { name: asset.name })}
                  style={{
                    textAlign: "left",
                    padding: 0,
                    cursor: busyId ? "wait" : "pointer",
                    background: "var(--bg)",
                    color: "var(--ink)",
                    border: "1px solid var(--l2)",
                    borderRadius: 4,
                    overflow: "hidden",
                    opacity: busyId && busyId !== asset.id ? 0.5 : 1
                  }}
                >
                  <div
                    style={{
                      height: 96,
                      background: "#1c1c1c",
                      position: "relative",
                      overflow: "hidden"
                    }}
                  >
                    <img
                      src={libraryThumbnailUrl(scope, asset.id, dieId, asset.updatedAt)}
                      alt=""
                      loading="lazy"
                      style={{ width: "100%", height: "100%", objectFit: "contain" }}
                    />
                    <span className="chip" style={{ position: "absolute", top: 4, left: 4, height: 16, fontSize: 9.5 }}>
                      {formatLibraryFormat(asset.format)}
                    </span>
                  </div>
                  <div style={{ padding: "5px 7px" }}>
                    <div
                      style={{
                        fontSize: 11,
                        fontWeight: 500,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap"
                      }}
                    >
                      {busyId === asset.id ? t("dialogs:picker.inserting") : asset.name}
                    </div>
                    <div className="m" style={{ fontSize: 9.5, color: "var(--ink3)" }}>
                      {asset.width} × {asset.height}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
