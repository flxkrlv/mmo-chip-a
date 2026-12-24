import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { FsEntry } from "shared";
import { useFsBrowse } from "../../api/dies";
import { Ic } from "../../icons";
import { useI18n } from "../../i18n/useI18n";

/**
 * FolderPicker — a server-side directory browser.
 *
 * The app runs locally, so the browser cannot read absolute paths from a
 * native <input type="file">. This modal browses the server's filesystem and
 * returns a chosen absolute directory path to the caller.
 */
export function FolderPicker({
  title,
  confirmLabel,
  initialPath,
  mode = "open",
  onConfirm,
  onClose
}: {
  title: string;
  confirmLabel: string;
  /** Optional starting directory (e.g. the current location when relocating). */
  initialPath?: string;
  /**
   * "open"   — pick an existing folder (may or may not already be a project).
   * "create" — pick an EMPTY folder to host a brand-new project.
   */
  mode?: "open" | "create";
  onConfirm: (path: string) => void | Promise<void>;
  onClose: () => void;
}) {
  // null => show drive roots (Windows) / "/" (POSIX)
  const [currentPath, setCurrentPath] = useState<string | null>(initialPath ?? null);
  const browse = useFsBrowse(currentPath, true);
  const [manualPath, setManualPath] = useState(initialPath ?? "");
  const [busy, setBusy] = useState(false);
  const { t } = useI18n();

  // Keep the manual field in sync as the user navigates by clicking.
  useEffect(() => {
    if (browse.data?.path) setManualPath(browse.data.path);
  }, [browse.data?.path]);

    const entries: FsEntry[] = useMemo(() => {
    if (!browse.data) return [];
    if (browse.data.roots) return browse.data.roots;
    return browse.data.directories;
  }, [browse.data]);

  const pickerMode: "open" | "create" = mode;
  const selectedIsProject = useMemo(() => {
    const currentPath = browse.data?.path;
    if (pickerMode !== "create" || !currentPath) return false;
    return entries.some(
      (entry) => pathEquals(entry.path, currentPath) && entry.isProject
    );
  }, [pickerMode, entries, browse.data?.path]);

  async function confirm(path: string) {
    if (busy || !path.trim()) return;
    setBusy(true);
    try {
      await onConfirm(path.trim());
    } finally {
      setBusy(false);
    }
  }

  return createPortal(
    <div
      className="dialog-overlay"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="popover dialog-box"
        style={{ width: "min(640px, 100%)", display: "flex", flexDirection: "column", gap: 10 }}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="dialog-title">{title}</div>

        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <button
            className="btn"
            disabled={!browse.data?.parent}
            onClick={() => browse.data?.parent && setCurrentPath(browse.data.parent)}
            title={t("library:folderPicker.parentDir")}
          >
            ↑
          </button>
          <button
            className="btn"
            disabled={currentPath === null}
            onClick={() => setCurrentPath(null)}
            title={t("library:folderPicker.drivesRoots")}
          >
            ⌂
          </button>
          <input
            className="dialog-input"
            style={{ flex: 1, minWidth: 0 }}
            value={manualPath}
            onChange={(e) => setManualPath(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                setCurrentPath(manualPath.trim() || null);
              }
            }}
            placeholder={t("library:folderPicker.typePath")}
            spellCheck={false}
          />
          <button className="btn" onClick={() => setCurrentPath(manualPath.trim() || null)}>
            {t("library:folderPicker.go")}
          </button>
        </div>

        <div
          style={{
            border: "1px solid var(--line, #444)",
            borderRadius: 4,
            height: 280,
            overflow: "auto"
          }}
        >
          {browse.isLoading && (
            <div className="m" style={{ padding: 12, color: "var(--ink3)", fontSize: 11 }}>
              {t("library:folderPicker.loading")}
            </div>
          )}
          {browse.isError && (
            <div className="m" style={{ padding: 12, color: "var(--err, #e66)", fontSize: 11 }}>
              {browse.error.message}
            </div>
          )}
          {browse.data?.error && (
            <div className="m" style={{ padding: 12, color: "var(--err, #e66)", fontSize: 11 }}>
              {browse.data.error}
            </div>
          )}
          {!browse.isLoading && !browse.isError && entries.length === 0 && (
            <div className="m" style={{ padding: 12, color: "var(--ink3)", fontSize: 11 }}>
              {t("library:folderPicker.noSubfolders")}
            </div>
          )}
          {entries.map((entry) => (
            <div
              key={entry.path}
              onDoubleClick={() => setCurrentPath(entry.path)}
              onClick={() => setCurrentPath(entry.path)}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                padding: "6px 10px",
                cursor: "pointer",
                fontSize: 12,
                color: "var(--ink)",
                borderBottom: "1px solid var(--line, #333)"
              }}
              title={entry.path}
            >
              <span style={{ color: "var(--ink3)" }}>{Ic.folder ?? "▸"}</span>
              <span
                style={{
                  flex: 1,
                  minWidth: 0,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap"
                }}
              >
                {entry.name}
              </span>
              {entry.isProject && (
                <span className="chip" style={{ fontSize: 9.5 }} title={t("library:folderPicker.existingProject")}>
                  {t("library:folderPicker.projectChip")}
                </span>
              )}
            </div>
          ))}
        </div>

        <div className="m" style={{ fontSize: 10.5, color: "var(--ink3)", wordBreak: "break-all" }}>
          {browse.data?.path ?? t("library:folderPicker.selectDrive")}
        </div>

        {pickerMode === "create" && (
          <div className="m" style={{ fontSize: 10.5, color: selectedIsProject ? "var(--err, #e66)" : "var(--ink3)" }}>
            {selectedIsProject
              ? t("library:folderPicker.alreadyProject")
              : t("library:folderPicker.createInside")}
          </div>
        )}

        <div className="dialog-actions">
          <button className="btn" onClick={onClose} disabled={busy}>
            {t("common:actions.cancel")}
          </button>
          <button
            className="btn accent"
            onClick={() => confirm(manualPath)}
            disabled={busy || !manualPath.trim()}
            title={t("library:folderPicker.confirmTitle")}
          >
            {busy ? t("common:actions.working") : confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}

function pathEquals(left: string, right: string): boolean {
  const normalize = (value: string) =>
    value.replace(/[\\/]+$/, "").replace(/\\/g, "/").toLowerCase();
  return normalize(left) === normalize(right);
}
