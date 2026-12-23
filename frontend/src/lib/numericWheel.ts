import { useEffect } from "react";

/** Clamp a wheel step to min/max and trim float noise from repeated steps. */
export function nextWheelValue(
  current: number,
  step: number,
  direction: 1 | -1,
  min: number,
  max: number
): number {
  let next = current + direction * step;
  if (Number.isFinite(min)) next = Math.max(min, next);
  if (Number.isFinite(max)) next = Math.min(max, next);
  return Math.round(next * 1e6) / 1e6;
}

/** True for the numeric inputs used across the app (native number fields,
 *  the decimal text fields such as `NumberField`, and anything explicitly
 *  opted in with `data-wheel-step`). Range/color/date inputs are excluded. */
function isNumericInput(target: EventTarget | null): target is HTMLInputElement {
  if (!(target instanceof HTMLInputElement)) return false;
  if (target.disabled || target.readOnly) return false;
  if (target.type === "number") return true;
  if (target.inputMode === "decimal" || target.inputMode === "numeric") return true;
  return target.dataset.wheelStep != null;
}

/**
 * Mouse-wheel stepping for numeric inputs. One document-level capture listener
 * covers every numeric / µm field (toolbars, panels, popovers, settings) so a
 * wheel notch changes the hovered value by 1 instead of scrolling the page.
 *
 * Value changes go through the native `value` setter + a bubbled `input`
 * event, which is what React's `onChange` listens to — the same technique the
 * controlled inputs themselves use. Fields that only commit on blur can opt
 * into commit-on-wheel with `data-wheel-commit="blur"`.
 */
export function useNumericWheelStepping(): void {
  useEffect(() => {
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (event.deltaY === 0) return;
      const input = event.target;
      if (!isNumericInput(input)) return;

      const explicit = Number(input.dataset.wheelStep);
      const step = Number.isFinite(explicit) && explicit > 0 ? explicit : 1;
      const current = Number(input.value);
      if (!Number.isFinite(current)) return;

      event.preventDefault();
      event.stopPropagation();

      const direction = event.deltaY < 0 ? 1 : -1;
      const min = input.min !== "" ? Number(input.min) : -Infinity;
      const max = input.max !== "" ? Number(input.max) : Infinity;
      const next = nextWheelValue(current, step, direction, min, max);
      if (next === current) return;

      const setter = Object.getOwnPropertyDescriptor(
        Object.getPrototypeOf(input),
        "value"
      )?.set;
      setter?.call(input, String(next));
      input.dispatchEvent(new Event("input", { bubbles: true }));

      // Fields whose parent keeps a text draft and only commits on blur.
      if (input.dataset.wheelCommit === "blur") {
        input.blur();
        input.focus();
      }
    };

    document.addEventListener("wheel", onWheel, { capture: true, passive: false });
    return () => document.removeEventListener("wheel", onWheel, true);
  }, []);
}
