import { describe, expect, it } from "vitest";
import {
  DIE_VIEWER_MOD_HOTKEYS,
  eventKey,
  isHelpShortcut,
  resolveDieViewerModHotkey,
} from "./hotkeys";
import {
  hasOpenDialog,
  isAltGraph,
  isImeComposing,
  isTextEntryTarget,
  isTypingTarget,
  shouldIgnoreShortcut,
  type ShortcutEventLike,
} from "./keyboard";

function target(tagName: string, isContentEditable = false): EventTarget {
  return { tagName, isContentEditable } as unknown as EventTarget;
}

describe("eventKey", () => {
  it("maps physical letters across layouts", () => {
    // US, Russian (я/с/в on the same physical keys) and German (y/z swapped).
    expect(eventKey({ code: "KeyZ", key: "z" })).toBe("z");
    expect(eventKey({ code: "KeyZ", key: "я" })).toBe("z");
    expect(eventKey({ code: "KeyC", key: "с" })).toBe("c");
    expect(eventKey({ code: "KeyV", key: "м" })).toBe("v");
    expect(eventKey({ code: "KeyY", key: "z" })).toBe("y");
    expect(eventKey({ code: "KeyZ", key: "y" })).toBe("z");
  });

  it("maps digits and punctuation through physical codes", () => {
    expect(eventKey({ code: "Digit1", key: "1" })).toBe("1");
    expect(eventKey({ code: "Digit1", key: "!" })).toBe("1");
    expect(eventKey({ code: "Numpad3", key: "3" })).toBe("3");
    expect(eventKey({ code: "Slash", key: "?" })).toBe("/");
    expect(eventKey({ code: "BracketLeft", key: "х" })).toBe("[");
    expect(eventKey({ code: "BracketRight", key: "ъ" })).toBe("]");
    expect(eventKey({ code: "Comma", key: "," })).toBe(",");
    expect(eventKey({ code: "Minus", key: "-" })).toBe("-");
  });

  it("falls back to key when code is missing or unknown", () => {
    expect(eventKey({ key: "z" })).toBe("z");
    expect(eventKey({ key: "Z" })).toBe("z");
    expect(eventKey({ key: "?" })).toBe("/");
    expect(eventKey({ key: "+" })).toBe("=");
    expect(eventKey({ key: "{" })).toBe("[");
    expect(eventKey({ key: "}" })).toBe("]");
    expect(eventKey({ key: "Escape" })).toBe("Escape");
    expect(eventKey({ key: "Enter" })).toBe("Enter");
    expect(eventKey({ key: "ArrowLeft" })).toBe("ArrowLeft");
    expect(eventKey({ code: "UnknownCode", key: "x" })).toBe("x");
    expect(eventKey({})).toBe("");
  });
});

describe("isHelpShortcut", () => {
  it("accepts Ctrl+/ and bare ?, nothing else", () => {
    expect(isHelpShortcut({ code: "Slash", key: "/", ctrlKey: true })).toBe(true);
    expect(isHelpShortcut({ code: "Slash", key: "/", metaKey: true })).toBe(true);
    expect(isHelpShortcut({ code: "Slash", key: "?", shiftKey: true })).toBe(true);
    expect(isHelpShortcut({ code: "Slash", key: "/" })).toBe(false);
    expect(isHelpShortcut({ code: "Slash", key: "/", ctrlKey: true, shiftKey: true })).toBe(false);
    expect(isHelpShortcut({ code: "Slash", key: "/", ctrlKey: true, altKey: true })).toBe(false);
    expect(isHelpShortcut({ code: "KeyA", key: "a" })).toBe(false);
  });
});

describe("resolveDieViewerModHotkey", () => {
  it("resolves registry chords on physical keys", () => {
    expect(resolveDieViewerModHotkey({ code: "KeyC", key: "с", ctrlKey: true })).toBe("copyCell");
    expect(resolveDieViewerModHotkey({ code: "KeyV", key: "м", ctrlKey: true })).toBe("pasteCell");
    expect(resolveDieViewerModHotkey({ code: "KeyU", key: "г", shiftKey: true })).toBe("makeUnique");
    expect(resolveDieViewerModHotkey({ code: "KeyE", key: "у" })).toBe("viaUp");
    expect(resolveDieViewerModHotkey({ code: "KeyQ", key: "й" })).toBe("viaDown");
    expect(resolveDieViewerModHotkey({ code: "KeyK", key: "л", shiftKey: true })).toBe("deleteAllRulers");
  });

  it("rejects wrong modifiers and AltGr", () => {
    expect(resolveDieViewerModHotkey({ code: "KeyC", key: "c" })).toBeUndefined();
    expect(resolveDieViewerModHotkey({ code: "KeyC", key: "c", ctrlKey: true, shiftKey: true })).toBeUndefined();
    expect(resolveDieViewerModHotkey({ code: "KeyE", key: "e", ctrlKey: true })).toBeUndefined();
    expect(resolveDieViewerModHotkey({ code: "KeyK", key: "k" })).toBeUndefined();
    expect(
      resolveDieViewerModHotkey({
        code: "KeyC",
        key: "c",
        ctrlKey: true,
        altKey: true,
        getModifierState: (m) => m === "AltGraph",
      }),
    ).toBeUndefined();
    expect(resolveDieViewerModHotkey({ code: "KeyZ", key: "z", ctrlKey: true })).toBeUndefined();
  });

  it("keeps the registry keyed consistently", () => {
    for (const key of ["c", "C", "v", "V", "u", "U", "e", "E", "q", "Q", "k", "K"]) {
      expect(DIE_VIEWER_MOD_HOTKEYS[key]).toBeDefined();
    }
  });
});

describe("Cell RE hotkeys", () => {
  it("maps c to circle regardless of layout", async () => {
    const { CELL_RE_HOTKEYS, eventKey } = await import("./hotkeys");
    expect(CELL_RE_HOTKEYS.c).toBe("circle");
    expect(eventKey({ key: "с", code: "KeyC" } as KeyboardEvent)).toBe("c");
  });
});

describe("shortcut guards", () => {
  it("detects editable fields and selects", () => {
    expect(isTypingTarget(target("INPUT"))).toBe(true);
    expect(isTypingTarget(target("TEXTAREA"))).toBe(true);
    expect(isTypingTarget(target("DIV", true))).toBe(true);
    expect(isTypingTarget(target("SELECT"))).toBe(false);
    expect(isTextEntryTarget(target("SELECT"))).toBe(true);
    expect(isTypingTarget(target("DIV"))).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });

  it("detects IME composition including keyCode 229", () => {
    expect(isImeComposing({})).toBe(false);
    expect(isImeComposing({ isComposing: true })).toBe(true);
    expect(isImeComposing({ key: "Process" })).toBe(true);
    expect(isImeComposing({ keyCode: 229 })).toBe(true);
  });

  it("treats Ctrl+Alt as AltGr unless the browser says otherwise", () => {
    expect(isAltGraph({ ctrlKey: true, altKey: true })).toBe(true);
    expect(isAltGraph({ ctrlKey: true })).toBe(false);
    expect(isAltGraph({ altKey: true })).toBe(false);
    expect(
      isAltGraph({ ctrlKey: true, altKey: true, getModifierState: () => false }),
    ).toBe(false);
  });

  it("detects open dialogs in a document stub", () => {
    const withDialog = {
      querySelector: (sel: string) => (sel.includes('role="dialog"') ? {} : null),
    } as unknown as Document;
    const empty = { querySelector: () => null } as unknown as Document;
    expect(hasOpenDialog(withDialog)).toBe(true);
    expect(hasOpenDialog(empty)).toBe(false);
  });

  it("ignores text entry, IME and AltGr", () => {
    const input: ShortcutEventLike = {
      code: "KeyZ",
      key: "z",
      ctrlKey: true,
      target: target("INPUT"),
    };
    expect(shouldIgnoreShortcut(input)).toBe(true);
    expect(shouldIgnoreShortcut({ ...input, target: target("DIV") })).toBe(false);
    expect(
      shouldIgnoreShortcut({ code: "KeyZ", key: "z", target: target("DIV"), isComposing: true }),
    ).toBe(true);
    expect(
      shouldIgnoreShortcut({
        code: "KeyC",
        key: "c",
        ctrlKey: true,
        altKey: true,
        target: target("DIV"),
      }),
    ).toBe(true);
  });
});
