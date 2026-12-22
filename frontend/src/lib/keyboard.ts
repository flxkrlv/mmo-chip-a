/**
 * keyboard.ts — Shared keyboard-event guards for global shortcut handlers.
 *
 * Keeps text fields, IME composition, AltGr and open dialogs from triggering
 * editor shortcuts. Plain key normalisation lives in hotkeys.ts.
 */

export interface ShortcutEventLike {
  key?: string;
  code?: string;
  isComposing?: boolean;
  keyCode?: number;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  target?: EventTarget | null;
  getModifierState?: (key: "AltGraph") => boolean;
}

/**
 * True when a keyboard event originated from an editable field (text input,
 * textarea, or contentEditable). Global window-level shortcut handlers use
 * this to bail so typing into a field never triggers canvas shortcuts.
 */
export function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return (
    !!el &&
    (el.tagName === "INPUT" ||
      el.tagName === "TEXTAREA" ||
      el.isContentEditable)
  );
}

/** Text-entry target including <select>, where letter keys pick options. */
export function isTextEntryTarget(target: EventTarget | null): boolean {
  if (isTypingTarget(target)) return true;
  const el = target as HTMLElement | null;
  return !!el && el.tagName === "SELECT";
}

/** IME composition (including the legacy keyCode 229 sentinel). */
export function isImeComposing(event: ShortcutEventLike): boolean {
  return (
    !!event.isComposing ||
    event.key === "Process" ||
    event.keyCode === 229
  );
}

/**
 * AltGr arrives as Ctrl+Alt on Windows. Treat it as text input, not a
 * Ctrl-chord; no application shortcut uses Ctrl+Alt.
 */
export function isAltGraph(event: ShortcutEventLike): boolean {
  if (!event.altKey || !event.ctrlKey) return false;
  if (typeof event.getModifierState === "function") {
    try {
      return event.getModifierState("AltGraph");
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * True when a modal dialog or dialog-like popover is currently mounted.
 * Covers native <dialog open>, ARIA dialogs and the app's dialog overlays.
 */
export function hasOpenDialog(doc?: Document): boolean {
  const target =
    doc ?? (typeof document !== "undefined" ? document : undefined);
  if (!target?.querySelector) return false;
  return !!target.querySelector(
    'dialog[open], [role="dialog"], [aria-modal="true"], .dialog-overlay',
  );
}

/**
 * Shared guard for window-level editor hotkeys. Returns true when the event
 * belongs to text entry, IME composition, AltGr, or an open dialog.
 */
export function shouldIgnoreShortcut(event: ShortcutEventLike): boolean {
  return (
    isImeComposing(event) ||
    isTextEntryTarget(event.target ?? null) ||
    isAltGraph(event) ||
    hasOpenDialog()
  );
}
