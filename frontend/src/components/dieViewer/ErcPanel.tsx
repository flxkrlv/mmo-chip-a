import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { ERC_RULES, ruleThreshold } from "../../lib/erc/rules";
import type { ErcDiagnostic, ErcRuleSettings, ErcSettings, ErcSeverity, ErcTarget } from "../../lib/erc/types";
import { isTypingTarget } from "../../lib/keyboard";

const SEVERITY: Record<ErcSeverity, { label: string; icon: string; color: string }> = {
  error: { label: "Error", icon: "⊘", color: "var(--err)" },
  warning: { label: "Warning", icon: "⚠", color: "var(--warn)" },
  info: { label: "Info", icon: "ℹ", color: "var(--ink2)" }
};

interface Props {
  diagnostics: ErcDiagnostic[];
  settings: ErcSettings;
  onSettingsChange: (ruleId: string, patch: ErcRuleSettings) => void;
  onNavigate: (target: ErcTarget) => void;
}

export function ErcPanel({ diagnostics, settings, onSettingsChange, onNavigate }: Props) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const settingsTrigger = useRef<HTMLButtonElement>(null);
  const settingsDialog = useRef<HTMLDivElement>(null);
  const sections = useMemo(() => {
    const categories = new Map<string, { finding: ErcDiagnostic; index: number }[]>();
    for (const [index, finding] of diagnostics.entries()) {
      const category = ERC_RULES.find((rule) => rule.id === finding.ruleId)?.category ?? "Other";
      const entries = categories.get(category);
      if (entries) entries.push({ finding, index });
      else categories.set(category, [{ finding, index }]);
    }
    return [...categories];
  }, [diagnostics]);
  const navigable = useMemo(() => sections.flatMap(([, entries]) =>
    entries.filter(({ finding }) => finding.target).map(({ index }) => index)
  ), [sections]);

  useEffect(() => {
    if (!settingsOpen) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    settingsDialog.current?.focus();
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setSettingsOpen(false);
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      previous?.focus();
    };
  }, [settingsOpen]);

  const activate = (index: number) => {
    const target = diagnostics[index]?.target;
    if (!target) return;
    setSelected(index);
    onNavigate(target);
    const row = list.current?.querySelector<HTMLElement>(`[data-erc-row="${index}"]`);
    const section = row?.closest("details");
    if (section) section.open = true;
    row?.scrollIntoView?.({ block: "nearest" });
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (settingsOpen || !navigable.length || isTypingTarget(event.target)) return;
    const offset = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (!offset) return;
    event.preventDefault();
    event.stopPropagation();
    const position = selected === null ? -1 : navigable.indexOf(selected);
    const next = position < 0
      ? (offset > 0 ? 0 : navigable.length - 1)
      : (position + offset + navigable.length) % navigable.length;
    activate(navigable[next]);
  };

  return (
    <div className="erc-panel" aria-label="ERC" tabIndex={0} onKeyDown={onKeyDown}>
      <header
        className="ph row"
        style={{ position: "sticky", top: 0, zIndex: 1, justifyContent: "space-between", gap: 8, paddingLeft: 12 }}
      >
        <span className="u">ERC · {diagnostics.length}</span>
        <button
          ref={settingsTrigger}
          type="button"
          className="btn ghost"
          aria-haspopup="dialog"
          aria-expanded={settingsOpen}
          onClick={() => setSettingsOpen(true)}
        >
          ERC Settings
        </button>
      </header>
      <div ref={list} className="erc-list">
        {sections.map(([category, entries]) => (
          <details key={category} className="erc-section">
            <summary className="erc-category">
              <span className="u">{category} · {entries.length}</span>
            </summary>
            {entries.map(({ finding, index }) => {
              const severity = SEVERITY[finding.severity];
              const className = "erc-row" + (index === selected ? " sel" : "");
              const body = (
                <>
                  <span className="erc-icon" title={severity.label} style={{ color: severity.color }}>{severity.icon}</span>
                  <span className="erc-body">
                    <strong className="erc-title">{finding.label}</strong>
                    <span className="erc-detail m">{finding.detail}</span>
                  </span>
                </>
              );
              return finding.target
                ? <button type="button" className={className} key={index} data-erc-row={index} onClick={() => activate(index)}>{body}</button>
                : <div className={className} key={index}>{body}</div>;
            })}
          </details>
        ))}
        {!diagnostics.length && <div className="erc-empty m">No ERC findings</div>}
      </div>
      {settingsOpen && createPortal(
        <div
          className="dark dialog-overlay"
          onPointerDown={(event) => {
            if (event.target === event.currentTarget) setSettingsOpen(false);
          }}
        >
          <div
            ref={settingsDialog}
            className="popover erc-settings-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="erc-settings-title"
            tabIndex={-1}
            onKeyDown={(event) => event.stopPropagation()}
          >
            <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start", gap: 12, marginBottom: 10 }}>
              <div>
                <strong id="erc-settings-title">ERC Settings</strong>
                <div className="m" style={{ marginTop: 3, color: "var(--ink3)", fontSize: 10.5 }}>
                  Saved per die in this project.
                </div>
              </div>
              <button type="button" className="btn ghost" onClick={() => setSettingsOpen(false)}>Close</button>
            </div>
            <RuleSettings settings={settings} onChange={onSettingsChange} />
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}

function RuleSettings({ settings, onChange }: { settings: ErcSettings; onChange: Props["onSettingsChange"] }) {
  const categories = [...new Set(ERC_RULES.map((rule) => rule.category))];
  return (
    <div>
      {categories.map((category) => (
        <details key={category} className="erc-section">
          <summary className="erc-category"><span className="u">{category}</span></summary>
          {ERC_RULES.filter((rule) => rule.category === category).map((rule) => {
            const config = settings[rule.id];
            const threshold = ruleThreshold(rule, config);
            return (
              <div key={rule.id} className="erc-rule">
                <label className="check" title={rule.id}>
                  <input type="checkbox" checked={config?.enabled !== false} onChange={(e) => onChange(rule.id, { enabled: e.target.checked })} />
                  {rule.title}
                </label>
                <p className="erc-rule-description m">{rule.description}</p>
                <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                  <select aria-label={`${rule.title} severity`} value={config?.severity ?? rule.severity} onChange={(e) => onChange(rule.id, { severity: e.target.value as ErcSeverity })}>
                    {(Object.keys(SEVERITY) as ErcSeverity[]).map((key) => <option key={key} value={key}>{SEVERITY[key].label}</option>)}
                  </select>
                  {rule.thresholdPx !== undefined && (
                    <label className="m">
                      Distance (px){" "}
                      <input
                        key={threshold}
                        type="number" min="0.01" step="any"
                        aria-label={`${rule.title} distance`}
                        defaultValue={threshold}
                        style={{ width: 58 }}
                        onBlur={(e) => {
                          const value = e.currentTarget.valueAsNumber;
                          if (Number.isFinite(value) && value > 0) onChange(rule.id, { thresholdPx: value });
                          else e.currentTarget.value = String(threshold);
                        }}
                        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                      />
                    </label>
                  )}
                </div>
              </div>
            );
          })}
        </details>
      ))}
    </div>
  );
}
