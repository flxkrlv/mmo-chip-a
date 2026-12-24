/**
 * hotkeys.ts — Central keyboard shortcut registry.
 *
 * Maps keys to tool actions. One file to configure; easy to extend with a
 * GUI editor later. No modifier keys here (Ctrl/Shift are handled separately
 * for undo/redo).
 */

import { isAltGraph, type ShortcutEventLike } from "./keyboard";

// ── Layout-independent key ────────────────────────────────────

/**
 * Physical-key lookup: with a Russian (or any non-Latin) layout `e.key` is
 * "я"/"с"/"в", so Ctrl+Z / Ctrl+C / tool letters silently stop working.
 * `e.code` stays `KeyZ`/`KeyC`/`Slash`/… on every layout, so normalise
 * letters, digits and punctuation through it and fall back to `e.key` when
 * `code` is absent. The returned key is the unshifted base form; callers
 * inspect ctrlKey/metaKey/shiftKey/altKey for the actual chord.
 */
export interface KeyEventLike {
  code?: string;
  key?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
}

const CODE_TO_KEY: Record<string, string> = (() => {
  const map: Record<string, string> = {};
  for (const letter of "abcdefghijklmnopqrstuvwxyz") {
    map[`Key${letter.toUpperCase()}`] = letter;
  }
  for (let digit = 0; digit <= 9; digit += 1) {
    map[`Digit${digit}`] = String(digit);
    map[`Numpad${digit}`] = String(digit);
  }
  Object.assign(map, {
    Slash: "/",
    Comma: ",",
    Period: ".",
    Minus: "-",
    Equal: "=",
    BracketLeft: "[",
    BracketRight: "]",
    Backquote: "`",
    Semicolon: ";",
    Quote: "'",
    Backslash: "\\",
    NumpadAdd: "=",
    NumpadSubtract: "-",
    NumpadDecimal: ".",
    NumpadDivide: "/",
  });
  return map;
})();

const SHIFTED_TO_BASE: Record<string, string> = {
  "?": "/",
  "+": "=",
  "{": "[",
  "}": "]",
  "_": "-",
  ":": ";",
  '"': "'",
  "~": "`",
  "<": ",",
  ">": ".",
  "|": "\\",
  "!": "1",
  "@": "2",
  "#": "3",
  "$": "4",
  "%": "5",
  "^": "6",
  "&": "7",
  "*": "8",
  "(": "9",
  ")": "0",
};

export function eventKey(event: KeyEventLike): string {
  const fromCode = event.code ? CODE_TO_KEY[event.code] : undefined;
  if (fromCode) return fromCode;
  const raw = event.key ?? "";
  if (raw.length === 1) {
    const lower = raw.toLowerCase();
    return SHIFTED_TO_BASE[lower] ?? lower;
  }
  return raw;
}

/** Ctrl+/ (no Shift) or bare ? toggles the shortcuts help panel. */
export function isHelpShortcut(event: KeyEventLike): boolean {
  if (eventKey(event) !== "/" || event.altKey) return false;
  const ctrl = !!(event.metaKey || event.ctrlKey);
  return ctrl ? !event.shiftKey : !!event.shiftKey;
}

// ── Die Viewer hotkeys ────────────────────────────────────────

export type DieViewerToolId =
  | "select"
  | "wire"
  | "multiWire"
  | "via"
  | "viaRect"
  | "viaPoly"
  | "addCell"
  | "cellGuideLine"
  | "cellGuideSeg"
  | "ioPoint"
  | "roi"
  | "ignore"
  | "measure"
  | "pan"
  | "comment"
  | "floorplan"
  | "traceRegionRect"
  | "traceRegionPoly"
  | "traceBlockage";

export const DIE_VIEWER_HOTKEYS: Record<string, DieViewerToolId> = {
  "s": "select",
  "w": "wire",
  "b": "multiWire",
  "o": "via",
  "k": "measure",
  "r": "addCell",
  "p": "ioPoint",
  "f": "pan",       // f = fit is handled separately; pan is fallback
  "c": "comment",
  "h": "floorplan",
};

// ── Cell RE hotkeys ───────────────────────────────────────────

export type ReToolId = "select" | "pan" | "rect" | "polygon" | "circle" | "point" | "polyline" | "text";

export const CELL_RE_HOTKEYS: Record<string, ReToolId> = {
  "r": "rect",
  "p": "polygon",
  "c": "circle",
  "o": "point",     // o = via/contact point
  "l": "polyline",
  "t": "text",
};

// ── Global action hotkeys (no modifier) ───────────────────────

export type GlobalAction = "fitToScreen" | "zoomIn" | "zoomOut";

export const GLOBAL_HOTKEYS: Record<string, GlobalAction> = {
  "f": "fitToScreen",
  "+": "zoomIn",
  "=": "zoomIn",    // unshifted +
  "-": "zoomOut",
};

// ── Navigation hotkeys (Shift+1..5, tab switching) ─────────────
// Maps Shift+key → index into TAB_ROUTES in App.tsx.
// 0=Library, 1=Die viewer, 2=Merge cells, 3=RE cell, 4=Code, 5=Netlist (Analog)
export const NAV_HOTKEYS: Record<string, number> = {
  "1": 1,  // Shift+1 → Die viewer
  "2": 2,  // Shift+2 → Merge cells
  "3": 3,  // Shift+3 → RE cell
  "4": 4,  // Shift+4 → Code
  "5": 5,  // Shift+5 → Netlist (Analog)
  "6": 8,  // Shift+6 → Images
  "7": 9,  // Shift+7 → Workspace
};

// ── Die-viewer metal hotkeys (bare digits 1..N) ──────────────
// Maps bare digit key → metal index (0-based) into MetalStack.metals.
export const METAL_HOTKEYS: Record<string, number> = {
  "1": 0,
  "2": 1,
  "3": 2,
  "4": 3,
  "5": 4,
  "6": 5,
  "7": 6,
  "8": 7,
  "9": 8,
};

// ── Die-viewer via hotkeys (Alt+1..N) ─────────────────────────
// Maps Alt+digit key → via index (0-based) into MetalStack.vias.
export const VIA_HOTKEYS: Record<string, number> = {
  "1": 0,
  "2": 1,
  "3": 2,
  "4": 3,
  "5": 4,
  "6": 5,
  "7": 6,
  "8": 7,
  "9": 8,
};

// ── Merge Cells mode hotkeys ────────────────────────────────────
// Alt+1..Alt+5 to switch merge view mode (Alt prefix avoids conflict
// with NAV_HOTKEYS which uses bare digits for tab switching).
export type MergeModeId = "overlay" | "sxs" | "diff" | "specimen" | "candidate" | "multi";

export const MERGE_HOTKEYS: Record<string, MergeModeId> = {
  "Alt+1": "overlay",
  "Alt+2": "sxs",
  "Alt+3": "diff",
  "Alt+4": "specimen",
  "Alt+5": "candidate",
  "Alt+6": "multi",
};

// ── Pin Planner (IC Package) tool hotkeys ────────────────────────
// Bare keys switch the active editor tool. Stored here so the keyboard
// handler and the ShortcutsPanel helper both read the same mapping.
export type PinPlannerToolId = "pan" | "name" | "bond";

export const PIN_PLANNER_HOTKEYS: Record<string, PinPlannerToolId> = {
  "s": "pan",
  "t": "name",   // text — click a package pin to name it
  "w": "bond",   // wire/bond — click pin, then die pad
};

// ── Analog Netlist (Netlist page) hotkeys ───────────────────────
export type AnalogNetlistAction =
  | "toggleGraph"      // G — switch between Code / Graph views
  | "toggleHierarchy" // H — toggle hierarchical netlist
  | "toggleResFormat"  // R — resistor format ohms / sq·Rs
  | "toggleMatch"     // M — toggle device geometry matching
  | "viewCode"        // Alt+1 — Code view
  | "viewGraph"       // Alt+2 — Graph view
  | "viewSchematic"   // Alt+3 — Schematic view
  | "viewLvs"         // Alt+4 — N2N comparison view
  | "viewRnl";        // Alt+5 — RNL drawing view

export const ANALOG_NETLIST_HOTKEYS: Record<string, AnalogNetlistAction> = {
  "g": "toggleGraph",
  "G": "toggleGraph",
  "h": "toggleHierarchy",
  "H": "toggleHierarchy",
  "r": "toggleResFormat",
  "R": "toggleResFormat",
  "m": "toggleMatch",
  "M": "toggleMatch",
};

/** Alt+1/2/3 view switch mappings (checked in handler via e.altKey) */
export const ANALOG_NETLIST_ALT_HOTKEYS: Record<string, AnalogNetlistAction> = {
  "1": "viewCode",
  "2": "viewGraph",
  "3": "viewSchematic",
  "4": "viewLvs",
  "5": "viewRnl",
};

// ── Die Viewer modifier-action hotkeys (Ctrl/Shift combos) ──────
// Actions that are gated on wire-draft or selection state; the
// handler logic lives in DieViewerPage.tsx but which key triggers
// which action is defined here so remapping is one file.
export type DieViewerModAction =
  | "copyCell"
  | "pasteCell"
  | "makeUnique"
  | "viaUp"
  | "viaDown"
  | "deleteAllRulers";

export const DIE_VIEWER_MOD_HOTKEYS: Record<string, {
  ctrl: boolean; shift: boolean; action: DieViewerModAction
}> = {
  "c": { ctrl: true, shift: false, action: "copyCell" },
  "C": { ctrl: true, shift: false, action: "copyCell" },
  "v": { ctrl: true, shift: false, action: "pasteCell" },
  "V": { ctrl: true, shift: false, action: "pasteCell" },
  "u": { ctrl: false, shift: true, action: "makeUnique" },
  "U": { ctrl: false, shift: true, action: "makeUnique" },
  "e": { ctrl: false, shift: false, action: "viaUp" },
  "E": { ctrl: false, shift: false, action: "viaUp" },
  "q": { ctrl: false, shift: false, action: "viaDown" },
  "Q": { ctrl: false, shift: false, action: "viaDown" },
  "k": { ctrl: false, shift: true, action: "deleteAllRulers" },
  "K": { ctrl: false, shift: true, action: "deleteAllRulers" },
};

/** Resolve a physical key + modifier chord against DIE_VIEWER_MOD_HOTKEYS. */
export function resolveDieViewerModHotkey(
  event: KeyEventLike & Pick<ShortcutEventLike, "getModifierState">,
): DieViewerModAction | undefined {
  if (isAltGraph(event) || event.altKey) return undefined;
  const key = eventKey(event);
  const def =
    DIE_VIEWER_MOD_HOTKEYS[key] ?? DIE_VIEWER_MOD_HOTKEYS[key.toUpperCase()];
  if (!def) return undefined;
  const ctrl = !!(event.metaKey || event.ctrlKey);
  if (def.ctrl !== ctrl || def.shift !== !!event.shiftKey) return undefined;
  return def.action;
}

// ── Tooltip helpers ─────────────────────────────────────────────

/** Tooltip text with its shortcut appended, e.g. "Draw wire (W)". */
export function withShortcut(label: string, shortcut?: string | null): string {
  return shortcut ? `${label} (${shortcut})` : label;
}

/** Display form of the bare key bound to `id` in a tool registry
 *  (first match, upper-cased), or undefined when the tool has none. */
export function hotkeyFor<T extends string>(
  registry: Record<string, T>,
  id: T
): string | undefined {
  const key = Object.keys(registry).find((k) => registry[k] === id);
  return key?.toUpperCase();
}

// ── Overlay hotkeys (shared across Die viewer / Merge / RE Cell) ─
//   Space+B         — toggle base image visibility
//   Space+C         — toggle cell visibility (die viewer only)
//   Space+N         — toggle net visibility (die viewer only)
//   ]               — cycle to next overlay (toggle on/off)
//   [               — cycle to previous overlay (toggle on/off)
//   Space+1..8       — show only overlay layer #1..#8; repeat to hide it
// These are handled by the `useOverlayHotkeys()` hook.
