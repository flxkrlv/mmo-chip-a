import { useEffect, useMemo, useRef, useState } from "react";
import type { LayerText, LayerTextAlign, LayerTextFont, LayerTextVAlign, LayerType } from "shared";
import {
  TEXT_ANGLES,
  TEXT_ALIGNS,
  TEXT_DEFAULT_HEIGHT_UM,
  TEXT_FONTS,
  TEXT_MAX_LENGTH,
  TEXT_VALIGNS,
  isValidTextString,
  validateLayerText
} from "../../lib/cellTexts";
import { NumericInput } from "../NumericInput";

export interface CellRETextEditorState {
  /** Unedited draft: for an existing text this carries its stored id and
   *  fields; for a new draft `makeDefaultLayerText` supplied the id and
   *  snapped anchor. */
  layer: LayerType;
  text: LayerText;
  isNew: boolean;
  /** Client coordinates where the popover should anchor. */
  clientX: number;
  clientY: number;
}

const FONT_LABELS: Record<LayerTextFont, string> = {
  0: "0 monospace",
  1: "1 serif",
  2: "2 sans",
  3: "3 script"
};

const POPOVER_WIDTH = 286;

/** Compact editor popover for a single `LayerText`. Nothing reaches the
 *  dispatcher until Save; Cancel and Esc leave the cell type untouched. */
export function CellRETextEditor({
  state,
  onSave,
  onCancel,
  onDelete
}: {
  state: CellRETextEditorState;
  onSave: (layer: LayerType, text: LayerText) => void;
  onCancel: () => void;
  onDelete?: (layer: LayerType, id: string) => void;
}) {
  const [draft, setDraft] = useState<LayerText>(() => ({ ...state.text }));
  const [heightDirty, setHeightDirty] = useState(false);
  const [nonAscii, setNonAscii] = useState(false);
  const [touched, setTouched] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setDraft({ ...state.text });
    setHeightDirty(false);
    setNonAscii(false);
    setTouched(false);
  }, [state]);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [state]);

  const validation = useMemo(() => {
    const err = validateLayerText(draft);
    if (err) return err;
    if (!isValidTextString(draft.text)) {
      return "Text must be 1..512 printable ASCII characters (0x20-0x7E)";
    }
    return null;
  }, [draft]);

  const update = <K extends keyof LayerText>(key: K, value: LayerText[K]) => {
    setTouched(true);
    setDraft((d) => ({ ...d, [key]: value }));
  };

  const commit = () => {
    setTouched(true);
    if (validation !== null) return;
    if (!heightDirty && draft.heightUm === undefined) {
      onSave(state.layer, { ...draft, heightUm: TEXT_DEFAULT_HEIGHT_UM });
    } else {
      onSave(state.layer, { ...draft });
    }
  };

  // Keep the popover on-screen: anchor at click, shift back inside viewport.
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const left = Math.max(8, Math.min(vw - POPOVER_WIDTH - 8, state.clientX + 8));
  const top = Math.max(8, Math.min(vh - 300, state.clientY + 8));

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label={state.isNew ? "New text annotation" : "Edit text annotation"}
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          commit();
        }
      }}
      style={{
        position: "fixed",
        left,
        top,
        width: POPOVER_WIDTH,
        zIndex: 1000,
        background: "var(--bg1)",
        border: "1px solid var(--border)",
        borderRadius: 6,
        boxShadow: "0 12px 32px rgba(0,0,0,0.55)",
        padding: 10,
        display: "flex",
        flexDirection: "column",
        gap: 7,
        fontSize: 11
      }}
    >
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
        <span className="u" style={{ fontSize: 10, color: "var(--ink3)" }}>
          {state.isNew ? "new text" : "edit text"} · {state.layer}
        </span>
        <span style={{ color: nonAscii ? "var(--red, #e36)" : "var(--ink3)", fontSize: 10 }}>
          {draft.text.length}/{TEXT_MAX_LENGTH}
        </span>
      </div>

      <input
        ref={inputRef}
        type="text"
        aria-label="Text"
        value={draft.text}
        maxLength={TEXT_MAX_LENGTH}
        spellCheck={false}
        placeholder="text (printable ASCII)"
        onChange={(e) => {
          const raw = e.target.value;
          const bad = /[^\x20-\x7E]/.test(raw);
          setNonAscii(bad);
          if (raw.length > TEXT_MAX_LENGTH) return;
          update("text", raw);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) {
            e.preventDefault();
            e.stopPropagation();
            commit();
          }
        }}
        style={{
          width: "100%",
          background: "var(--bg0, var(--bg1))",
          border: `1px solid ${nonAscii || touched ? "var(--red, #c44)" : "var(--border)"}`,
          color: "var(--ink0)",
          fontFamily: "var(--mono)",
          fontSize: 11,
          padding: "4px 6px",
          borderRadius: 3,
          boxSizing: "border-box"
        }}
      />

      <div className="row" style={{ gap: 6, alignItems: "center" }}>
        <span style={{ width: 44, color: "var(--ink3)" }}>height</span>
        <NumericInput
          value={draft.heightUm ?? TEXT_DEFAULT_HEIGHT_UM}
          onChange={(v) => {
            setHeightDirty(true);
            update("heightUm", v);
          }}
          min={0.0001}
          step={1}
          width={78}
          height={20}
          commitOnChange={false}
          ariaLabel="Text height in micrometres"
        />
        <span style={{ color: "var(--ink3)", fontSize: 10 }}>µm</span>
        <span style={{ marginLeft: "auto", color: "var(--ink3)", fontSize: 10 }}>nominal</span>
      </div>

      <div className="row" style={{ gap: 6, alignItems: "center" }}>
        <span style={{ width: 44, color: "var(--ink3)" }}>angle</span>
        <select
          aria-label="Text angle"
          value={draft.angle ?? 0}
          onChange={(e) => update("angle", Number(e.target.value) as 0 | 90 | 180 | 270)}
          style={{ flex: 1 }}
        >
          {TEXT_ANGLES.map((a) => (
            <option key={a} value={a}>{a}°</option>
          ))}
        </select>
        <label
          className="check"
          style={{ display: "inline-flex", alignItems: "center", gap: 4, cursor: "pointer" }}
          title="Mirror across the physical X axis (GDSII STRANS mirror)"
        >
          <input
            type="checkbox"
            checked={draft.mirror ?? false}
            onChange={(e) => update("mirror", e.target.checked)}
          />
          mirror
        </label>
      </div>

      <div className="row" style={{ gap: 6, alignItems: "center" }}>
        <span style={{ width: 44, color: "var(--ink3)" }}>align</span>
        <select
          aria-label="Text horizontal alignment"
          value={draft.align ?? "left"}
          onChange={(e) => update("align", e.target.value as LayerTextAlign)}
          style={{ flex: 1 }}
        >
          {TEXT_ALIGNS.map((a) => (
            <option key={a} value={a}>{a}</option>
          ))}
        </select>
        <select
          aria-label="Text vertical alignment"
          value={draft.valign ?? "bottom"}
          onChange={(e) => update("valign", e.target.value as LayerTextVAlign)}
          style={{ flex: 1 }}
        >
          {TEXT_VALIGNS.map((v) => (
            <option key={v} value={v}>{v}</option>
          ))}
        </select>
      </div>

      <div className="row" style={{ gap: 6, alignItems: "center" }}>
        <span style={{ width: 44, color: "var(--ink3)" }}>font</span>
        <select
          aria-label="Text font number"
          value={draft.font ?? 0}
          onChange={(e) => update("font", Number(e.target.value) as LayerTextFont)}
          style={{ flex: 1 }}
        >
          {TEXT_FONTS.map((f) => (
            <option key={f} value={f}>{FONT_LABELS[f]}</option>
          ))}
        </select>
      </div>

      {validation !== null && touched && (
        <div style={{ color: "var(--red, #e36)", fontSize: 10 }}>{validation}</div>
      )}

      <div className="row" style={{ justifyContent: "flex-end", gap: 6, marginTop: 2 }}>
        {!state.isNew && onDelete && (
          <button
            type="button"
            onClick={() => onDelete(state.layer, draft.id)}
            style={{ marginRight: "auto" }}
          >
            Delete
          </button>
        )}
        <button type="button" onClick={onCancel}>Cancel</button>
        <button
          type="button"
          disabled={validation !== null}
          onClick={commit}
          title="Save (Enter or Ctrl+Enter)"
        >
          Save
        </button>
      </div>
    </div>
  );
}
