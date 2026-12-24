/**
 * Shared workspace theme snapshot for every canvas editor.
 *
 * CSS custom properties in tokens.css are the single source of truth. This
 * module reads them ONCE per theme change (never per frame / per primitive)
 * and hands renderers a plain snapshot object. Canvas code reads snapshot
 * fields; React overlays subscribe via `useWorkspaceTheme()`.
 *
 * The persisted preference (`siteTheme`) drives `applyWorkspaceTheme`, which
 * toggles the root `html.dark` class and refreshes the snapshot.
 */

import { useSyncExternalStore as useSyncExternalStoreCompat } from "react";

export type WorkspaceThemeMode = "dark" | "light";

export interface WorkspaceTheme {
  mode: WorkspaceThemeMode;
  workspaceBackground: string;
  canvasBackground: string;
  canvasForeground: string;
  canvasSurface: string;
  canvasText: string;
  canvasMuted: string;
  canvasAmber: string;
  canvasWire: string;
  canvasSel: string;
  gridMinor: string;
  gridMajor: string;
  canvasAxis: string;
  canvasCrosshair: string;
  selectionOutline: string;
  selectionFill: string;
  selectionHandle: string;
  selectionHandleStroke: string;
  hoverIndicator: string;
  canvasGuide: string;
  canvasDraft: string;
  helperText: string;
  helperChipBg: string;
  helperChipBorder: string;
  dataLabelBg: string;
  dataLabelText: string;
  dataLabelStroke: string;
  snapRing: string;
  snapRingFill: string;
  snapVirtual: string;
  snapTerminal: string;
  schematicBackground: string;
  schematicGrid: string;
  schematicWire: string;
  schematicSymbol: string;
  schematicText: string;
  schematicJunction: string;
  schematicSelection: string;
  schematicPort: string;
  previewPlaceholder: string;
}

type TokenKey = Exclude<keyof WorkspaceTheme, "mode">;

/** Camel-case snapshot field -> CSS custom property name. */
export const WORKSPACE_THEME_TOKENS: Record<TokenKey, string> = {
  workspaceBackground: "--workspace-background",
  canvasBackground: "--canvas-background",
  canvasForeground: "--canvas-foreground",
  canvasSurface: "--canvas-surface",
  canvasText: "--canvas-text",
  canvasMuted: "--canvas-muted",
  canvasAmber: "--canvas-amber",
  canvasWire: "--canvas-wire",
  canvasSel: "--canvas-sel",
  gridMinor: "--grid-minor",
  gridMajor: "--grid-major",
  canvasAxis: "--canvas-axis",
  canvasCrosshair: "--canvas-crosshair",
  selectionOutline: "--selection-outline",
  selectionFill: "--selection-fill",
  selectionHandle: "--selection-handle",
  selectionHandleStroke: "--selection-handle-stroke",
  hoverIndicator: "--hover-indicator",
  canvasGuide: "--canvas-guide",
  canvasDraft: "--canvas-draft",
  helperText: "--helper-text",
  helperChipBg: "--helper-chip-bg",
  helperChipBorder: "--helper-chip-border",
  dataLabelBg: "--data-label-bg",
  dataLabelText: "--data-label-text",
  dataLabelStroke: "--data-label-stroke",
  snapRing: "--snap-ring",
  snapRingFill: "--snap-ring-fill",
  snapVirtual: "--snap-virtual",
  snapTerminal: "--snap-terminal",
  schematicBackground: "--schematic-background",
  schematicGrid: "--schematic-grid",
  schematicWire: "--schematic-wire",
  schematicSymbol: "--schematic-symbol",
  schematicText: "--schematic-text",
  schematicJunction: "--schematic-junction",
  schematicSelection: "--schematic-selection",
  schematicPort: "--schematic-port",
  previewPlaceholder: "--preview-placeholder",
};

/** Fallback palettes mirror tokens.css so tests / pre-CSS renders still work. */
export const LIGHT_WORKSPACE_THEME: WorkspaceTheme = {
  mode: "light",
  workspaceBackground: "#e9e6df",
  canvasBackground: "#f4f2ec",
  canvasForeground: "#1c1c1a",
  canvasSurface: "#fbfaf7",
  canvasText: "#1c1c1a",
  canvasMuted: "#6b675f",
  canvasAmber: "#7e6125",
  canvasWire: "#24506e",
  canvasSel: "#9a5b00",
  gridMinor: "rgba(28, 28, 26, 0.055)",
  gridMajor: "rgba(28, 28, 26, 0.11)",
  canvasAxis: "rgba(28, 28, 26, 0.28)",
  canvasCrosshair: "#0e7490",
  selectionOutline: "#9a5b00",
  selectionFill: "rgba(154, 91, 0, 0.12)",
  selectionHandle: "#ffffff",
  selectionHandleStroke: "#9a5b00",
  hoverIndicator: "#1f5fa8",
  canvasGuide: "#0e7490",
  canvasDraft: "#1f5fa8",
  helperText: "#4d4b46",
  helperChipBg: "rgba(251, 250, 247, 0.88)",
  helperChipBorder: "rgba(28, 28, 26, 0.18)",
  dataLabelBg: "rgba(20, 20, 18, 0.78)",
  dataLabelText: "#ece8de",
  dataLabelStroke: "rgba(0, 0, 0, 0.7)",
  snapRing: "#1f5fa8",
  snapRingFill: "rgba(31, 95, 168, 0.18)",
  snapVirtual: "#17805a",
  snapTerminal: "#a86408",
  schematicBackground: "#f7f5f0",
  schematicGrid: "rgba(28, 28, 26, 0.07)",
  schematicWire: "#24506e",
  schematicSymbol: "#1c1c1a",
  schematicText: "#1c1c1a",
  schematicJunction: "#24506e",
  schematicSelection: "#1f5fa8",
  schematicPort: "#6b4a1f",
  previewPlaceholder: "#6b675f",
};

export const DARK_WORKSPACE_THEME: WorkspaceTheme = {
  mode: "dark",
  workspaceBackground: "#0c0c08",
  canvasBackground: "#0c0c08",
  canvasForeground: "#ece8de",
  canvasSurface: "#15140f",
  canvasText: "#ece8de",
  canvasMuted: "#7e7a6e",
  canvasAmber: "#f5d68a",
  canvasWire: "#82d6a6",
  canvasSel: "#f3b351",
  gridMinor: "rgba(255, 255, 255, 0.04)",
  gridMajor: "rgba(255, 255, 255, 0.08)",
  canvasAxis: "rgba(255, 255, 255, 0.18)",
  canvasCrosshair: "#65dcff",
  selectionOutline: "#f3b351",
  selectionFill: "rgba(243, 179, 81, 0.22)",
  selectionHandle: "#ffffff",
  selectionHandleStroke: "#f3b351",
  hoverIndicator: "#7fb2ff",
  canvasGuide: "#67e8f9",
  canvasDraft: "#7fb2ff",
  helperText: "#e6e1d6",
  helperChipBg: "rgba(20, 20, 18, 0.82)",
  helperChipBorder: "rgba(255, 255, 255, 0.16)",
  dataLabelBg: "rgba(20, 20, 18, 0.78)",
  dataLabelText: "#f5e7c8",
  dataLabelStroke: "rgba(0, 0, 0, 0.7)",
  snapRing: "#2e97ff",
  snapRingFill: "rgba(46, 151, 255, 0.25)",
  snapVirtual: "#3ddc97",
  snapTerminal: "#f0a030",
  schematicBackground: "#0c0c08",
  schematicGrid: "rgba(255, 255, 255, 0.06)",
  schematicWire: "#82d6a6",
  schematicSymbol: "#ece8de",
  schematicText: "#ece8de",
  schematicJunction: "#82d6a6",
  schematicSelection: "#7fb2ff",
  schematicPort: "#f5d68a",
  previewPlaceholder: "#a6a297",
};

export function fallbackWorkspaceTheme(mode: WorkspaceThemeMode): WorkspaceTheme {
  return mode === "light" ? LIGHT_WORKSPACE_THEME : DARK_WORKSPACE_THEME;
}

let current: WorkspaceTheme = DARK_WORKSPACE_THEME;
const listeners = new Set<() => void>();

function sameSnapshot(a: WorkspaceTheme, b: WorkspaceTheme): boolean {
  if (a === b) return true;
  if (a.mode !== b.mode) return false;
  for (const key of Object.keys(WORKSPACE_THEME_TOKENS) as TokenKey[]) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

function readFromComputedStyle(mode: WorkspaceThemeMode): WorkspaceTheme {
  const fallback = fallbackWorkspaceTheme(mode);
  if (typeof document === "undefined" || typeof getComputedStyle !== "function") {
    return fallback;
  }
  let style: CSSStyleDeclaration;
  try {
    style = getComputedStyle(document.documentElement);
  } catch {
    return fallback;
  }
  const out: WorkspaceTheme = { ...fallback };
  for (const key of Object.keys(WORKSPACE_THEME_TOKENS) as TokenKey[]) {
    const raw = style.getPropertyValue(WORKSPACE_THEME_TOKENS[key]).trim();
    if (raw) out[key] = raw;
  }
  out.mode = mode;
  return out;
}

function setCurrent(next: WorkspaceTheme): void {
  if (sameSnapshot(current, next)) return;
  current = next;
  for (const listener of listeners) listener();
}

/**
 * Sync the root theme class and refresh the cached workspace snapshot.
 * Reads computed CSS custom properties once for the new mode.
 */
export function applyWorkspaceTheme(theme: WorkspaceThemeMode): WorkspaceTheme {
  const mode: WorkspaceThemeMode = theme === "light" ? "light" : "dark";
  if (typeof document !== "undefined") {
    document.documentElement.classList.toggle("dark", mode !== "light");
  }
  const next = readFromComputedStyle(mode);
  setCurrent(next);
  return current;
}

/** Re-read CSS tokens for the active mode (e.g. after stylesheet hot reload). */
export function refreshWorkspaceTheme(mode?: WorkspaceThemeMode): WorkspaceTheme {
  const nextMode = mode ?? current.mode;
  if (typeof document !== "undefined" && mode) {
    document.documentElement.classList.toggle("dark", mode !== "light");
  }
  setCurrent(readFromComputedStyle(nextMode));
  return current;
}

/** Current snapshot — cheap, no CSS reads. Safe inside draw loops. */
export function getWorkspaceTheme(): WorkspaceTheme {
  return current;
}

/** Subscribe to theme changes (for imperative canvases). */
export function subscribeWorkspaceTheme(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** React hook — triggers a re-render only when the theme snapshot changes. */
export function useWorkspaceTheme(): WorkspaceTheme {
  return useSyncExternalStoreCompat(subscribeWorkspaceTheme, getWorkspaceTheme, getWorkspaceTheme);
}

/** Test helper: reset to the Dark fallback and drop listeners. */
export function resetWorkspaceThemeForTests(): void {
  current = DARK_WORKSPACE_THEME;
  listeners.clear();
}
