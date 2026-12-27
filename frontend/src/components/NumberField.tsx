import { useEffect, useRef, useState } from "react";

/** Text states accepted while editing: empty, "-", "1", "-1.", "0.5". */
export function isNumberFieldDraft(raw: string): boolean {
  return /^-?\d*(?:\.\d*)?$/.test(raw);
}

/**
 * Parse and clamp a draft committed by the field. Returns null for incomplete
 * or non-finite input so the caller can restore the last good value.
 */
export function parseNumberFieldDraft(
  raw: string,
  min?: number,
  max?: number
): number | null {
  const text = raw.trim();
  if (!isNumberFieldDraft(text) || text === "" || text === "-") return null;
  const parsed = Number(text);
  if (!Number.isFinite(parsed)) return null;
  return Math.min(max ?? Infinity, Math.max(min ?? -Infinity, parsed));
}

/** Numeric input that keeps a string draft while editing. A plain
 *  controlled <input type="number"> swallows a leading "-" and rejects
 *  intermediate states like "-" / "1.", which made negative coordinates
 *  impossible to type by hand. */
export function NumberField({
  label,
  value,
  onChange,
  step = 1,
  width = 76,
  disabled = false,
  title,
  min,
  max,
  stacked = false,
  commitOnChange = true,
  onEditStart,
  hideLabel = false,
  ariaLabel
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  step?: number;
  width?: number;
  disabled?: boolean;
  title?: string;
  min?: number;
  max?: number;
  /** Put the full label above the input — used by the image editor panel. */
  stacked?: boolean;
  /** False for heavy operations (rotation): commit on blur/Enter, not per keystroke. */
  commitOnChange?: boolean;
  /** Called once before the first actual value change of a focus session.
   *  Lets the image editor open a single undo step for a whole field edit. */
  onEditStart?: () => void;
  /** Hide the visible label (e.g. inside a compact table header column). */
  hideLabel?: boolean;
  /** Accessible name when the visible label is hidden or abbreviated. */
  ariaLabel?: string;
}) {
  const [draft, setDraft] = useState(String(value));
  const [, setEditing] = useState(false);
  const editStartedRef = useRef(false);
  const cancelBlurRef = useRef(false);
  const lastEmittedRef = useRef(value);

  useEffect(() => {
    if (value === lastEmittedRef.current) return;
    // Undo/redo or a different selected layer changed the value from outside:
    // mirror it even while the input is focused, otherwise its draft lies.
    lastEmittedRef.current = value;
    setDraft(String(value));
    setEditing(false);
    editStartedRef.current = false;
  }, [value]);

  const emit = (next: number) => {
    lastEmittedRef.current = next;
    onChange(next);
  };

  /** One history entry per focus session, not one per keystroke. */
  const markEditStart = () => {
    if (editStartedRef.current) return;
    editStartedRef.current = true;
    onEditStart?.();
  };

  const commit = (raw: string) => {
    const next = parseNumberFieldDraft(raw, min, max);
    if (next === null) {
      setDraft(String(value));
      return;
    }
    setDraft(String(next));
    if (next !== value) {
      markEditStart();
      emit(next);
    }
  };

  return (
    <label
      className="m"
      title={title}
      style={{
        display: "inline-flex",
        flexDirection: stacked ? "column" : "row",
        alignItems: stacked ? "flex-start" : "center",
        gap: stacked ? 2 : 4,
        fontSize: 10
      }}
    >
      {!hideLabel && <span style={{ color: "var(--ink3)", whiteSpace: "nowrap" }}>{label}</span>}
      <input
        className="input"
        type="text"
        inputMode="decimal"
        aria-label={ariaLabel ?? label}
        data-step={step}
        disabled={disabled}
        value={draft}
        onFocus={() => { setEditing(true); editStartedRef.current = false; }}
        onChange={(e) => {
          const raw = e.target.value;
          if (!isNumberFieldDraft(raw)) return;
          setDraft(raw);
          if (commitOnChange && raw !== "" && raw !== "-" && !raw.endsWith(".")) {
            const next = parseNumberFieldDraft(raw, min, max);
            if (next !== null) {
              markEditStart();
              emit(next);
            }
          }
        }}
        onBlur={(e) => {
          setEditing(false);
          if (cancelBlurRef.current) {
            cancelBlurRef.current = false;
            return;
          }
          commit(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            commit(e.currentTarget.value);
            e.currentTarget.blur();
          } else if (e.key === "Escape") {
            cancelBlurRef.current = true;
            setDraft(String(value));
            e.currentTarget.blur();
          } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            const parsed = parseNumberFieldDraft(draft);
            const base = parsed ?? value;
            commit(String(base + (e.key === "ArrowUp" ? step : -step)));
          }
        }}
        style={{ width }}
      />
    </label>
  );
}
