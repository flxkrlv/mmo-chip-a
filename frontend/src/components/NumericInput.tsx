import { useEffect, useRef, useState, type CSSProperties } from "react";

/** Text states accepted while editing: empty, "-", "1", "-1,", ".5". */
export function isNumericInputDraft(raw: string): boolean {
  return /^-?\d*(?:[.,]\d*)?$/.test(raw);
}

/** Parse a decimal draft, accepting both "." and ","; null when incomplete. */
export function parseNumericInputDraft(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed === "-" || trimmed === ".") return null;
  const parsed = Number(trimmed.replace(",", "."));
  return Number.isFinite(parsed) ? parsed : null;
}

export function clampNumericValue(next: number, min?: number, max?: number): number {
  return Math.min(max ?? Infinity, Math.max(min ?? -Infinity, next));
}

/**
 * Numeric text input with a local draft.
 *
 * Plain `<input type="number" value={storeValue} onChange={v => setStore(v)}>`
 * is unusable for values whose setter clamps or rejects intermediate states:
 * typing "0.5" or "-1" is reverted after the first keystroke, and a controlled
 * `value={number}` field eats the decimal point. This component keeps the raw
 * text while focused, accepts `.` and `,`, and only emits finite numbers. The
 * external value is mirrored back when it changes from outside (undo/redo,
 * another panel) or on blur.
 *
 * Mouse-wheel ±1 stepping is handled globally by `useNumericWheelStepping`
 * (inputMode="decimal" opts in); ArrowUp/Down also step by `step`.
 */
export function NumericInput({
  value,
  onChange,
  min,
  max,
  step = 1,
  width,
  height = 20,
  title,
  ariaLabel,
  placeholder,
  disabled = false,
  commitOnChange = true,
  className = "input",
  style
}: {
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  width?: number | string;
  height?: number;
  title?: string;
  ariaLabel?: string;
  placeholder?: string;
  disabled?: boolean;
  /** False for actions that must not fire per keystroke (API/undo heavy):
   *  the value is committed on blur / Enter instead. */
  commitOnChange?: boolean;
  className?: string;
  style?: CSSProperties;
}) {
  const clamp = (next: number) => clampNumericValue(next, min, max);
  const [text, setText] = useState(String(value));
  const focusedRef = useRef(false);
  const lastEmittedRef = useRef(value);

  useEffect(() => {
    if (value === lastEmittedRef.current) return;
    lastEmittedRef.current = value;
    if (!focusedRef.current) setText(String(value));
  }, [value]);

  const emit = (raw: string) => {
    const parsed = parseNumericInputDraft(raw);
    if (parsed === null) return;
    const next = clamp(parsed);
    if (next === value) return;
    lastEmittedRef.current = next;
    onChange(next);
  };

  const commit = (raw: string) => {
    const parsed = parseNumericInputDraft(raw);
    if (parsed === null) {
      setText(String(value));
      return;
    }
    const next = clamp(parsed);
    setText(String(next));
    if (next !== value) {
      lastEmittedRef.current = next;
      onChange(next);
    }
  };

  return (
    <input
      className={className}
      type="text"
      inputMode="decimal"
      aria-label={ariaLabel ?? title}
      title={title}
      disabled={disabled}
      value={text}
      placeholder={placeholder}
      spellCheck={false}
      min={min}
      max={max}
      step={step}
      data-step={step}
      onFocus={() => {
        focusedRef.current = true;
      }}
      onChange={(event) => {
        const raw = event.target.value;
        if (!isNumericInputDraft(raw)) return;
        setText(raw);
        // Emit as soon as the draft is a complete number; keep "1." / "-"
        // as text so those intermediate states stay typeable.
        if (commitOnChange && raw !== "" && raw !== "-" && !/[.,]$/.test(raw)) emit(raw);
      }}
      onBlur={(event) => {
        focusedRef.current = false;
        commit(event.target.value);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          commit(event.currentTarget.value);
          event.currentTarget.blur();
        } else if (event.key === "Escape") {
          setText(String(value));
          event.currentTarget.blur();
        } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          event.preventDefault();
          const parsed = parseNumericInputDraft(text);
          const base = parsed ?? value;
          const next = clamp(base + (event.key === "ArrowUp" ? step : -step));
          if (next !== value) {
            lastEmittedRef.current = next;
            setText(String(next));
            onChange(next);
          }
        }
      }}
      style={{ width, height, ...style }}
    />
  );
}
