import { useState } from "react";
import type { DieSummary, DieTileInfo, ImportJob, MLInferenceJob } from "shared";
import type { UseQueryResult } from "@tanstack/react-query";
import { useDeleteDie, useDieTileInfo, useExportProject, useRelocateProject, useRenameDie, useTilePrebuildControl } from "../../api/dies";
import { FolderPicker } from "./FolderPicker";
import { Menu, type MenuItemDef } from "../Menu";
import { formatBytes, formatPercent, formatPixels, formatTileProgress } from "../../lib/format";
import { formatTileEta } from "../../lib/tileEta";
import { useToast } from "../Toast";
import { useDialog } from "../Dialog";
import { useOnlineUsers } from "../../state/onlineUsers";
import { useI18n } from "../../i18n/useI18n";

function thumbnailUrl(die: DieSummary): string {
  // Composite preview: the base at native size plus every overlay source in a
  // fixed order, cached server-side and keyed by content identity. Versioned
  // by updatedAt so uploads/deletes bust the browser cache.
  return `/api/dies/${encodeURIComponent(die.id)}/image?v=${encodeURIComponent(die.updatedAt)}`;
}

type Props =
  | {
      kind: "die";
      die: DieSummary;
      inferenceJob?: MLInferenceJob;
    }
  | { kind: "importing"; job: ImportJob };

export function ThumbCard(props: Props) {
  const { t } = useI18n();
  const tileProgress = props.kind === "die" ? props.die.tileProgress : undefined;
  const overlayTileProgress = props.kind === "die" ? props.die.overlayTileProgress : undefined;
  const importing = props.kind === "importing";
  const inferenceJob =
    props.kind === "die" ? props.inferenceJob : undefined;
  const inferenceProgress =
    inferenceJob?.status === "running" ? inferenceJob.percentage : undefined;
  const totalTiles = (tileProgress?.totalTiles ?? 0) + (overlayTileProgress?.totalTiles ?? 0);
  const completedTiles = (tileProgress?.completedTiles ?? 0) + (overlayTileProgress?.completedTiles ?? 0);
  const combinedPercentage = totalTiles > 0 ? (completedTiles / totalTiles) * 100 : 100;
  const hasPendingTiles = totalTiles > completedTiles;
  const isPaused = Boolean(tileProgress?.isPaused || overlayTileProgress?.isPaused);
  const [showTileInfo, setShowTileInfo] = useState(false);
  const [showRelocate, setShowRelocate] = useState(false);
  const tileInfo = useDieTileInfo(props.kind === "die" ? props.die.id : undefined, showTileInfo);
  const onlineUsers = useOnlineUsers((s) => s.users);
  const viewers = props.kind === "die"
    ? onlineUsers.filter((user) => user.dieId === props.die.id)
    : [];

  const inner = (
    <>
      <Thumbnail
        kind={importing ? "importing" : isPaused ? "paused" : hasPendingTiles ? "tiling" : "ready"}
        progress={importing ? props.job.progress.percentage : totalTiles > 0 ? combinedPercentage : undefined}
        caption={
          importing
            ? captionForImportJob(props.job)
            : hasPendingTiles || isPaused
            ? [
                tileProgress &&
                  t("library:thumb.base", {
                    done: formatTileProgress(tileProgress.completedTiles, tileProgress.totalTiles)
                  }),
                overlayTileProgress &&
                  t("library:thumb.overlay", {
                    done: formatTileProgress(overlayTileProgress.completedTiles, overlayTileProgress.totalTiles)
                  }),
                isPaused
                  ? t("library:thumb.paused")
                  : tileProgress
                    ? formatTileEta(tileProgress.etaSeconds)
                    : t("library:thumb.preparingOverlay")
              ].filter(Boolean).join(" · ")
            : undefined
        }
        imageUrl={props.kind === "die" ? thumbnailUrl(props.die) : undefined}
        inferenceProgress={inferenceProgress}
        viewers={viewers}
      />
      <div style={{ padding: "8px 10px" }}>
        <div
          style={{
            fontSize: 12,
            fontWeight: 500,
            color: "var(--ink)",
            display: "flex",
            alignItems: "center",
            gap: 6,
            minHeight: 22
          }}
        >
          <span
            style={{
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              flex: 1,
              minWidth: 0
            }}
          >
            {props.kind === "die" ? props.die.name : props.job.originalFilename}
          </span>
          {props.kind === "die" ? (
            <DieCardActions die={props.die} onShowTileInfo={() => setShowTileInfo(true)} />
          ) : (
            <JobStatusChip status={props.job.status} />
          )}
        </div>
        <div className="m" style={{ fontSize: 10.5, color: "var(--ink3)", marginTop: 3 }}>
          {props.kind === "die"
            ? formatPixels(props.die.width, props.die.height)
            : t("library:thumb.preparingImport")}
        </div>
        {props.kind === "die" && (
          <ProjectLocationBadge die={props.die} />
        )}
        {props.kind === "die" && totalTiles > 0 && (
          <div className="m" style={{ fontSize: 10, color: "var(--ink3)", marginTop: 2 }}>
            {formatTileProgress(completedTiles, totalTiles)} · {formatPercent(combinedPercentage)}
            {hasPendingTiles && !isPaused && tileProgress ? ` · ${formatTileEta(tileProgress.etaSeconds)}` : ""}
          </div>
        )}
        {importing && (
          <div className="m" style={{ fontSize: 10, color: "var(--ink3)", marginTop: 2 }}>
            {props.job.progress.phase} · {formatPercent(props.job.progress.percentage)}
          </div>
        )}
      </div>
    </>
  );

  if (props.kind === "die") {
    return (
      <article
        className="thumb-card"
        style={{ position: "relative" }}
        onClick={(event) => {
          if ((event.target as HTMLElement).closest(".thumb-card-actions")) return;
          // A folder project whose directory is missing cannot be opened;
          // send the user to the relocate flow instead of a dead /die link.
          if (props.die.location === "folder" && props.die.available === false) {
            setShowRelocate(true);
            return;
          }
          window.location.assign(`/die/${encodeURIComponent(props.die.id)}`);
        }}
      >
        {inner}
        {showTileInfo && (
          <TileInfoPanel
            dieName={props.die.name}
            die={props.die}
            query={tileInfo}
            onClose={() => setShowTileInfo(false)}
          />
        )}
        {showRelocate && props.die.location === "folder" && (
          <RelocatePicker die={props.die} onClose={() => setShowRelocate(false)} />
        )}
        <a
          href={`/die/${encodeURIComponent(props.die.id)}`}
          aria-label={t("library:thumb.openAria", { name: props.die.name })}
          className="thumb-card-link"
          onClick={(event) => event.stopPropagation()}
        />
      </article>
    );
  }

  return (
    <div className="thumb-card disabled" aria-disabled="true">
      {inner}
    </div>
  );
}

function DieCardActions({ die, onShowTileInfo }: { die: DieSummary; onShowTileInfo: () => void }) {
  const deleteMutation = useDeleteDie();
  const exportMutation = useExportProject();
  const renameMutation = useRenameDie();
  const prebuildMutation = useTilePrebuildControl();
  const toast = useToast();
  const dialog = useDialog();
  const { t } = useI18n();
  const [pending, setPending] = useState<string | null>(null);

  async function doExport(mode: "light" | "full") {
    if (pending) return;
    setPending(t("library:thumb.preparingExport", { mode }));
    const includePreferences = await dialog.confirm(
      t("library:thumb.includePrefs")
    );
    exportMutation.mutate(
      {
        dieId: die.id,
        mode,
        includePreferences
      },
      {
        onSuccess: ({ blob, filename }) => {
          setPending(null);
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = filename;
          a.click();
          URL.revokeObjectURL(url);
        },
        onError: (err) => {
          setPending(null);
          toast.error(t("library:errors.exportFailed"), err.message);
        }
      }
    );
  }

  async function doRename() {
    if (pending) return;
    const newName = await dialog.prompt(t("library:thumb.renamePrompt", { name: die.name }), die.name);
    if (!newName || newName.trim() === die.name) return;
    setPending(t("library:thumb.renaming"));
    renameMutation.mutate(
      { dieId: die.id, name: newName.trim() },
      {
        onSuccess: () => setPending(null),
        onError: (err) => {
          setPending(null);
          toast.error(t("library:errors.renameFailed"), err.message);
        }
      }
    );
  }

  const isBusy = pending !== null;
  const isTiling = Boolean(
    (die.tileProgress && die.tileProgress.completedTiles < die.tileProgress.totalTiles) ||
    (die.overlayTileProgress && die.overlayTileProgress.completedTiles < die.overlayTileProgress.totalTiles)
  );
  const isPaused = Boolean(die.tileProgress?.isPaused || die.overlayTileProgress?.isPaused);
  const prebuildActionBusy = prebuildMutation.isPending;

  const items: MenuItemDef[] = [
    {
      label: isBusy ? pending! : t("library:thumb.rename"),
      disabled: isBusy,
      onSelect: doRename
    },
    ...(isTiling
      ? [{
          label: prebuildActionBusy
            ? t("library:thumb.tileUpdate")
            : isPaused
            ? t("library:thumb.resumeTiles")
            : t("library:thumb.pauseTiles"),
          disabled: isBusy || prebuildActionBusy,
          onSelect: () => {
            prebuildMutation.mutate(
              { dieId: die.id, action: isPaused ? "resume" : "pause" },
              { onError: (error) => toast.error(t("library:thumb.tileUpdateFailed"), error.message) }
            );
          }
        }]
      : []),
    {
      label: isBusy ? "" : t("library:thumb.exportLight"),
      disabled: isBusy,
      onSelect: () => doExport("light")
    },
    {
      label: isBusy ? "" : t("library:thumb.exportFull"),
      disabled: isBusy,
      onSelect: () => doExport("full")
    },
    {
      label: pending === t("library:thumb.deleting") ? t("library:thumb.deleting") : t("library:thumb.delete"),
      danger: true,
      disabled: isBusy,
      onSelect: async () => {
        // Folder projects are not deleted — only the library entry is
        // removed; the user's folder stays on disk and re-opens via
        // "Open folder". Say so instead of the scary managed-project text.
        const message = die.location === "folder"
          ? t("library:thumb.deleteFolder", { name: die.name })
          : t("library:thumb.deleteDie", { name: die.name });
        if (!await dialog.confirm(message)) return;
        setPending(t("library:thumb.deleting"));
        deleteMutation.mutate(die.id, {
          onSettled: () => setPending(null)
        });
      }
    }
  ];

  return (
    <div className="thumb-card-actions" style={{ position: "relative", zIndex: 2, display: "flex", alignItems: "center", gap: 3 }}>
      <button
        type="button"
        aria-label={t("library:thumb.tileCacheAria", { name: die.name })}
        title={t("library:thumb.tileCacheInfo")}
        onClick={(event) => { event.stopPropagation(); onShowTileInfo(); }}
        style={{
          width: 20,
          height: 20,
          border: "1px solid var(--l2)",
          background: "transparent",
          color: "var(--ink3)",
          borderRadius: "50%",
          cursor: "pointer",
          fontSize: 12,
          fontWeight: 700,
          lineHeight: 1,
          padding: 0
        }}
      >
        i
      </button>
      <Menu items={items} ariaLabel={t("library:thumb.actionsAria", { name: die.name })} />
    </div>
  );
}

function TileInfoPanel({
  dieName,
  die,
  query,
  onClose
}: {
  dieName: string;
  die: DieSummary;
  query: UseQueryResult<DieTileInfo, Error>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const info = query.data;
  const isFolder = die.location === "folder";
  return (
    <div
      role="presentation"
      onClick={(event) => { event.stopPropagation(); onClose(); }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1000,
        background: "rgba(0,0,0,0.48)",
        display: "grid",
        placeItems: "center",
        padding: 20
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label={t("library:thumb.tileCacheAria", { name: dieName })}
        onClick={(event) => event.stopPropagation()}
        style={{
          width: "min(720px, 100%)",
          maxHeight: "min(80vh, 680px)",
          overflow: "auto",
          background: "var(--card)",
          color: "var(--ink)",
          border: "1px solid var(--l2)",
          borderRadius: 8,
          boxShadow: "0 18px 60px rgba(0,0,0,.45)",
          padding: 16
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 14 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="m" style={{ fontSize: 11, letterSpacing: .7 }}>{t("library:thumb.tileTitle")}</div>
            <strong style={{ fontSize: 14 }}>{dieName}</strong>
          </div>
          <button type="button" className="btn" onClick={onClose}>{t("common:actions.close")}</button>
        </div>
        {query.isLoading && <p className="m">{t("library:thumb.calcSize")}</p>}
        {query.isError && <p className="m" style={{ color: "var(--err)" }}>{t("library:thumb.loadError", { message: query.error.message })}</p>}
        {info && (
          <>
            <div className="m" style={{ fontSize: 11, color: "var(--ink3)", marginBottom: 8 }}>
              {t("library:thumb.fullProject")} <strong style={{ color: "var(--ink)" }}>{formatBytes(info.storage.totalBytes)}</strong>
            </div>
            {/* <!--- tile-info-folder-path ---> */}
            {isFolder && die.folderPath && (
              <div className="m" style={{ fontSize: 11, color: "var(--ink3)", marginBottom: 8, wordBreak: "break-all" }}>
                {t("library:thumb.projectFolder")} <strong style={{ color: "var(--ink)" }}>{die.folderPath}</strong>
              </div>
            )}

            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11, marginBottom: 16 }}>
              <tbody>
                <StorageRow label={t("library:thumb.baseImageMeta")} value={formatBytes(info.storage.otherProjectBytes)} />
                <StorageRow label={t("library:thumb.baseImageTiles")} value={formatBytes(info.storage.baseTileBytes)} />
                <StorageRow label={t("library:thumb.overlayOriginals")} value={formatBytes(info.storage.overlayOriginalBytes)} />
                <StorageRow label={t("library:thumb.overlayTileCache")} value={formatBytes(info.storage.overlayTileBytes)} />
              </tbody>
            </table>
            <div className="m" style={{ fontSize: 11, letterSpacing: .7, marginBottom: 7 }}>{t("library:thumb.overlaySources")}</div>
            {info.overlayTileProgress.sources.length === 0 ? (
              <p className="m" style={{ color: "var(--ink3)" }}>{t("library:thumb.noOverlay")}</p>
            ) : (
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11 }}>
                <thead><tr style={{ textAlign: "left", color: "var(--ink3)" }}><th style={{ padding: "5px 4px" }}>{t("library:thumb.colImage")}</th><th style={{ padding: "5px 4px" }}>{t("library:thumb.colTiles")}</th><th style={{ padding: "5px 4px" }}>{t("library:thumb.colStatus")}</th><th style={{ padding: "5px 4px" }}>{t("library:thumb.colOriginal")}</th><th style={{ padding: "5px 4px" }}>{t("library:thumb.colCache")}</th></tr></thead>
                <tbody>
                  {info.overlayTileProgress.sources.map((source) => (
                    <tr key={source.id} style={{ borderTop: "1px solid var(--l2)" }}>
                      <td style={{ padding: "6px 4px", maxWidth: 150, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={source.name}>{source.name}</td>
                      <td className="m" style={{ padding: "6px 4px" }}>{source.completedTiles.toLocaleString()} / {source.totalTiles.toLocaleString()} ({Math.round(source.percentage)}%)</td>
                      <td className="m" style={{ padding: "6px 4px" }}>{source.status}</td>
                      <td className="m" style={{ padding: "6px 4px" }}>{formatBytes(source.originalBytes ?? 0)}</td>
                      <td className="m" style={{ padding: "6px 4px" }}>{formatBytes(source.tileBytes ?? 0)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        )}
      </section>
    </div>
  );
}

function StorageRow({ label, value }: { label: string; value: string }) {
  return <tr><td style={{ padding: "5px 4px", color: "var(--ink3)" }}>{label}</td><td className="m" style={{ padding: "5px 4px", textAlign: "right" }}>{value}</td></tr>;
}

/** Relocate a folder project to a new path (folder was moved/renamed). */
function RelocatePicker({ die, onClose }: { die: DieSummary; onClose: () => void }) {
  const relocate = useRelocateProject();
  const toast = useToast();
  const { t } = useI18n();

  async function handleRelocate(path: string) {
    try {
      await relocate.mutateAsync({ dieId: die.id, path });
      onClose();
      toast.success(t("library:thumb.relinked"), die.name);
    } catch (err) {
      const apiErr = err as { status?: number; body?: { error?: string } };
      if (apiErr?.status === 409) {
        toast.error(t("library:thumb.wrongFolder"), t("library:thumb.wrongFolderDetail"));
      } else {
        toast.error(t("library:thumb.couldNotRelink"), (err as Error).message);
      }
    }
  }

  return (
    <FolderPicker
      title={t("library:thumb.locateTitle")}
      confirmLabel={t("library:thumb.relink")}
      initialPath={die.folderPath}
      onConfirm={handleRelocate}
      onClose={onClose}
    />
  );
}

function ProjectLocationBadge({ die }: { die: DieSummary }) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const { t } = useI18n();

  const isFolder = die.location === "folder";
  const missing = die.available === false;

  if (!isFolder) return null;

  return (
    <>
      <div className="m" style={{ fontSize: 10, marginTop: 3, display: "flex", alignItems: "center", gap: 6 }}>
        {missing ? (
          <>
            <span style={{ color: "var(--err)" }} title={die.folderPath}>{t("library:thumb.folderMissing")}</span>
            <button
              type="button"
              className="btn"
              style={{ padding: "1px 6px", fontSize: 10 }}
              onClick={(event) => { event.stopPropagation(); setPickerOpen(true); }}
            >
              {t("library:thumb.relocate")}
            </button>
          </>
        ) : (
          <span style={{ color: "var(--ink3)" }} title={die.folderPath}>{t("library:thumb.folderProject")}</span>
        )}
      </div>
      {pickerOpen && <RelocatePicker die={die} onClose={() => setPickerOpen(false)} />}
    </>
  );
}

function JobStatusChip({ status }: { status: ImportJob["status"] }) {
  const { t } = useI18n();
  if (status === "queued") return <span className="chip">{t("library:status.queued")}</span>;
  return <span className="chip warn">{t("library:status.importing")}</span>;
}

function captionForImportJob(job: ImportJob): string | undefined {
  if (job.progress.totalTiles > 0) {
    return formatTileProgress(job.progress.processedTiles, job.progress.totalTiles);
  }
  return job.progress.message || undefined;
}

function Thumbnail({
  kind,
  progress,
  caption,
  imageUrl,
  inferenceProgress,
  viewers = []
}: {
  kind: "ready" | "tiling" | "paused" | "importing";
  progress?: number;
  caption?: string;
  imageUrl?: string;
  /** 0..100 when a die-wide ML inference job is running, else undefined. */
  inferenceProgress?: number;
  /** Users currently present on this die (existing WS presence; RBAC deferred). */
  viewers?: Array<{ userId: string; username: string }>;
}) {
  const { t } = useI18n();
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const showOverlay = kind !== "ready";
  const showImage = !!imageUrl && !failed;
  return (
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
      {/* ML inference runs in the background — a small corner badge rather
          than a full overlay, since the die is still usable meanwhile. */}
      {inferenceProgress !== undefined && (
        <div
          style={{
            position: "absolute",
            top: 6,
            left: 6,
            zIndex: 1,
            display: "flex",
            alignItems: "center",
            gap: 5,
            background: "rgba(0,0,0,0.72)",
            color: "#fff",
            fontSize: 9.5,
            letterSpacing: 0.5,
            padding: "3px 7px",
            borderRadius: 3
          }}
          title={t("library:thumb.mlInference", { percent: Math.round(inferenceProgress) })}
        >
          <span
            style={{
              width: 6,
              height: 6,
              borderRadius: "50%",
              background: "var(--accent, #7fb2ff)"
            }}
          />
          {t("library:thumb.inference", { percent: Math.round(inferenceProgress) })}
        </div>
      )}
      {viewers.length > 0 && (
        <div
          title={t("library:thumb.onlineTitle", { names: viewers.map((v) => v.username).join(", ") })}
          style={{
            position: "absolute",
            top: 6,
            right: 6,
            zIndex: 2,
            display: "flex",
            alignItems: "center",
            gap: 4,
            background: "rgba(0,0,0,0.72)",
            color: "#fff",
            fontSize: 9.5,
            padding: "3px 6px",
            borderRadius: 9
          }}
        >
          <span
            style={{
              width: 6,
              height: 6,
              borderRadius: "50%",
              background: "var(--ok, #4ade80)"
            }}
          />
          {viewers.length}
        </div>
      )}
      {showImage && (
        <img
          src={imageUrl}
          alt=""
          loading="lazy"
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            objectFit: "cover",
            opacity: loaded ? 1 : 0,
            transition: "opacity 0.15s ease"
          }}
        />
      )}
      {showOverlay && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            background: "rgba(0,0,0,0.55)",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            color: "#fff",
            padding: "0 12px",
            textAlign: "center"
          }}
        >
          <span className="m" style={{ fontSize: 10.5, letterSpacing: 0.6 }}>
            {kind === "importing"
              ? t("library:thumb.importingOverlay")
              : kind === "paused"
                ? t("library:thumb.tilesPaused")
                : t("library:thumb.generatingTiles")}
            {progress !== undefined ? ` — ${Math.round(progress)}%` : ""}
          </span>
          <div style={{ width: "70%", height: 4, background: "rgba(255,255,255,0.2)" }}>
            <div
              style={{
                width: `${Math.max(0, Math.min(100, progress ?? 0))}%`,
                height: "100%",
                background: "#fff",
                transition: "width 0.3s ease"
              }}
            />
          </div>
          {caption && (
            <span className="m" style={{ fontSize: 9.5, opacity: 0.7 }}>
              {caption}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
