/**
 * SettingsPanel.tsx — tabbed settings modal (Gate 5).
 *
 * Tabs:
 *   General      — browser zoom, remote cursors, ngspice, AI provider/data
 *   Appearance   — theme, net ID label colour/step, ruler colour
 *   Editor       — Die Viewer toggles, RE Cell sheet resistance / cap density
 *   Hotkeys      — read-only keyboard shortcut reference
 *   Project      — project-shared grid + palette, sync status
 *   Import/Export — personal settings export, preview, partial import, resets
 *
 * Every existing prop and control from the pre-Gate-5 panel is preserved.
 */

import { useEffect, useRef, useState } from "react";
import type { AssistantDataFlags, AssistantLlmConfig } from "shared";
import { SheetRConfigPanel } from "../config/SheetRConfigPanel";
import { CapDensityConfigPanel } from "../config/CapDensityConfigPanel";
import { usePreferences } from "../../state/preferences";
import { useSettingsSyncStore } from "../../state/settingsSync";
import { NumericInput } from "../NumericInput";
import { SHORTCUT_GROUPS } from "./ShortcutsPanel";
import { exportableGroups, type SettingGroup } from "../../lib/settingsTiers";
import {
  collectUserSettings,
  downloadUserSettings,
  parseSettingsFile,
  applyParsedSettings,
  resetSettingsGroup,
  resetAllUserSettings,
  type ParsedSettingsFile,
  type PreviewStatus
} from "../../lib/userSettingsFile";

type Props = {
  open: boolean;
  onClose: () => void;
  // Die viewer toggles
  deviceOverlayOn: boolean;
  setDeviceOverlayOn: (v: boolean) => void;
  perfHudOn: boolean;
  setPerfHudOn: (v: boolean) => void;
  cellsLocked: boolean;
  setCellsLocked: (v: boolean) => void;
  showTermNetIds: boolean;
  setShowTermNetIds: (v: boolean) => void;
  showCellRelations: boolean;
  setShowCellRelations: (v: boolean) => void;
  viaLabelsVisible: boolean;
  setViaLabelsVisible: (v: boolean) => void;
  floorplanOverlayOn: boolean;
  setFloorplanOverlayOn: (v: boolean) => void;
  showFloorplanIO: boolean;
  setShowFloorplanIO: (v: boolean) => void;
  // LLM provider
  llmProvider: AssistantLlmConfig;
  setLlmProvider: (config: AssistantLlmConfig) => void;
  // LLM data representation flags
  assistantDataFlags: AssistantDataFlags;
  setAssistantDataFlags: (flags: AssistantDataFlags) => void;
  // Full-graph hypothesis count limit
  assistantMaxHypotheses: number;
  setAssistantMaxHypotheses: (count: number) => void;
  // ngspice settings
  ngspiceMode: "wasm" | "server";
  setNgspiceMode: (v: "wasm" | "server") => void;
  ngspicePath: string;
  setNgspicePath: (v: string) => void;
};

type TabKey = "general" | "appearance" | "editor" | "hotkeys" | "project" | "import-export";

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: "general", label: "General" },
  { key: "appearance", label: "Appearance" },
  { key: "editor", label: "Editor" },
  { key: "hotkeys", label: "Hotkeys" },
  { key: "project", label: "Project" },
  { key: "import-export", label: "Import / Export" }
];

const GROUP_LABELS: Record<SettingGroup, string> = {
  appearance: "Appearance",
  dieViewer: "Die Viewer",
  editor: "Editor",
  netlist: "Netlist",
  workspace: "Workspace",
  ai: "AI Assistant",
  simulation: "Simulation",
  project: "Project",
  session: "Session"
};

const LLM_PRESETS: Record<string, { baseUrl: string; model: string }> = {
  "openrouter": { baseUrl: "https://openrouter.ai/api/v1", model: "minimax/minimax-m3:free" },
  "opencode-go": { baseUrl: "https://opencode.ai/zen/go/v1", model: "mimo-v2.5" },
  "openai": { baseUrl: "https://api.openai.com/v1", model: "gpt-4o" },
  "custom": { baseUrl: "", model: "" }
};

function Toggle({ label, checked, onChange, title }: { label: string; checked: boolean; onChange: (v: boolean) => void; title?: string }) {
  return (
    <label
      title={title}
      style={{
        display: "flex", alignItems: "center", gap: 8,
        padding: "4px 0", cursor: "pointer"
      }}
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        style={{ margin: 0 }}
      />
      <span style={{ fontSize: 11, color: "var(--ink2)" }}>{label}</span>
    </label>
  );
}

const inputStyle: React.CSSProperties = {
  width: "100%", padding: "5px 8px", fontSize: 11,
  background: "var(--l1)", border: "1px solid var(--l2)",
  borderRadius: 4, color: "var(--ink)", outline: "none",
  boxSizing: "border-box"
};

const labelStyle: React.CSSProperties = {
  fontSize: 10, color: "var(--ink3)", marginBottom: 3, display: "block"
};

const sectionTitleStyle: React.CSSProperties = {
  fontSize: 10, fontWeight: 600, color: "var(--ink3)",
  textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 8
};

const colorInputStyle: React.CSSProperties = {
  width: 34,
  height: 22,
  padding: 0,
  border: "1px solid var(--l2)",
  borderRadius: 4,
  background: "transparent",
  cursor: "pointer"
};

const STATUS_COLORS: Record<PreviewStatus, { fg: string; bg: string }> = {
  valid: { fg: "var(--ok)", bg: "var(--okBg)" },
  invalid: { fg: "var(--err)", bg: "var(--errBg)" },
  unknown: { fg: "var(--ink3)", bg: "var(--l2)" },
  "excluded-tier": { fg: "var(--warn)", bg: "var(--warnBg)" },
  secret: { fg: "var(--err)", bg: "var(--errBg)" },
  machinePath: { fg: "var(--warn)", bg: "var(--warnBg)" },
  session: { fg: "var(--ink3)", bg: "var(--l2)" }
};

function hexOr(value: string, fallback: string): string {
  return /^#[0-9a-fA-F]{6}$/.test(value) ? value : fallback;
}

function GeneralTab({
  browserWheelZoomEnabled, setBrowserWheelZoomEnabled,
  remoteCursorsVisible, setRemoteCursorsVisible,
  perfHudOn, setPerfHudOn,
  llmProvider, setLlmProvider,
  assistantDataFlags, setAssistantDataFlags,
  assistantMaxHypotheses, setAssistantMaxHypotheses,
  ngspiceMode, setNgspiceMode,
  ngspicePath, setNgspicePath
}: Pick<Props,
  | "perfHudOn" | "setPerfHudOn"
  | "llmProvider" | "setLlmProvider"
  | "assistantDataFlags" | "setAssistantDataFlags"
  | "assistantMaxHypotheses" | "setAssistantMaxHypotheses"
  | "ngspiceMode" | "setNgspiceMode" | "ngspicePath" | "setNgspicePath"
> & {
  browserWheelZoomEnabled: boolean;
  setBrowserWheelZoomEnabled: (v: boolean) => void;
  remoteCursorsVisible: boolean;
  setRemoteCursorsVisible: (v: boolean) => void;
}) {
  const currentProvider = llmProvider.provider ?? "openrouter";
  const currentBaseUrl = llmProvider.baseUrl ?? "";
  const currentModel = llmProvider.model ?? "";
  const currentApiKey = llmProvider.apiKey ?? "";

  return (
    <>
      <div style={{ marginBottom: 16 }}>
        <div style={sectionTitleStyle}>Interface</div>
        <Toggle
          label="Allow Ctrl/Cmd+wheel and pinch to zoom the page"
          checked={browserWheelZoomEnabled}
          onChange={setBrowserWheelZoomEnabled}
        />
        <div style={{ fontSize: 10, color: "var(--ink3)", marginTop: 2 }}>
          Off by default. Ctrl/Cmd + "+" / "-" / "0" keeps working either way.
        </div>
        <Toggle
          label="Remote cursors"
          checked={remoteCursorsVisible}
          onChange={setRemoteCursorsVisible}
          title="Show collaborators' mouse cursors in the Die Viewer (ephemeral, not saved to the project)."
        />
        <Toggle
          label="Perf HUD (fps / render ms)"
          checked={perfHudOn}
          onChange={setPerfHudOn}
          title="Rolling 1-second FPS and the last tile-render pass cost in the canvas corner — or open the console for detailed slow-frame logs."
        />
      </div>

      <div style={{ marginBottom: 16 }}>
        <div style={sectionTitleStyle}>ngspice Simulation</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <label style={{ ...labelStyle, flex: 1 }}>Mode</label>
            <select
              value={ngspiceMode}
              onChange={(e) => setNgspiceMode(e.target.value as "wasm" | "server")}
              style={{ ...inputStyle, width: 140, flex: "none" }}
            >
              <option value="wasm">WASM (in-browser)</option>
              <option value="server">Server-side</option>
            </select>
          </div>
          {ngspiceMode === "server" && (
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <label style={{ ...labelStyle, flex: 1 }}>ngspice path</label>
              <input
                type="text"
                value={ngspicePath}
                onChange={(e) => setNgspicePath(e.target.value)}
                placeholder="ngspice"
                style={{ ...inputStyle, flex: 1 }}
              />
            </div>
          )}
          <div style={{ fontSize: 9, color: "var(--ink3)", lineHeight: 1.4 }}>
            {ngspiceMode === "wasm"
              ? "Runs ngspice in-browser via WebAssembly (eecircuit-engine). Fast, no server needed, but some directives like .step may not be supported."
              : "Runs native ngspice on the server. Full feature support including .step, .param, .measure. Requires ngspice installed on the server."}
          </div>
        </div>
      </div>

      <div style={{ marginBottom: 16 }}>
        <div style={sectionTitleStyle}>AI Assistant — LLM Provider</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div>
            <label style={labelStyle}>Provider</label>
            <select
              value={currentProvider}
              onChange={(e) => {
                const provider = e.target.value as AssistantLlmConfig["provider"];
                const preset = LLM_PRESETS[provider ?? "custom"];
                setLlmProvider({
                  ...llmProvider,
                  provider,
                  baseUrl: preset?.baseUrl ?? llmProvider.baseUrl ?? "",
                  model: preset?.model ?? llmProvider.model ?? ""
                });
              }}
              style={{ ...inputStyle, cursor: "pointer" }}
            >
              <option value="openrouter">OpenRouter</option>
              <option value="opencode-go">OpenCode Go</option>
              <option value="openai">OpenAI</option>
              <option value="custom">Custom</option>
            </select>
          </div>
          <div>
            <label style={labelStyle}>API Key</label>
            <input
              type="password"
              placeholder="sk-..."
              value={currentApiKey}
              onChange={(e) => setLlmProvider({ ...llmProvider, apiKey: e.target.value || undefined })}
              style={inputStyle}
            />
          </div>
          <div>
            <label style={labelStyle}>Base URL</label>
            <input
              type="text"
              placeholder="https://..."
              value={currentBaseUrl}
              onChange={(e) => setLlmProvider({ ...llmProvider, baseUrl: e.target.value || undefined })}
              style={inputStyle}
            />
          </div>
          <div>
            <label style={labelStyle}>Model</label>
            <input
              type="text"
              placeholder="model-id"
              value={currentModel}
              onChange={(e) => setLlmProvider({ ...llmProvider, model: e.target.value || undefined })}
              style={inputStyle}
            />
          </div>
        </div>
      </div>

      <div>
        <div style={sectionTitleStyle}>AI Assistant — LLM Data</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <Toggle
            label="Full project JSON"
            checked={assistantDataFlags.projectJson !== false}
            onChange={(v) => setAssistantDataFlags({ ...assistantDataFlags, projectJson: v })}
          />
          <Toggle
            label="Text netlist"
            checked={assistantDataFlags.textNetlist === true}
            onChange={(v) => setAssistantDataFlags({ ...assistantDataFlags, textNetlist: v })}
          />
          <div style={{ fontSize: 9, color: "var(--ink3)", lineHeight: 1.4, marginTop: 4 }}>
            Full project JSON (device geometry, bbox, all nets) works reliably on OpenRouter but is large and can hang opencode-go.
            Text netlist is a compact Spectre-like representation that works on opencode-go. Enable both for OpenRouter to get maximum detail.
          </div>
          <div style={{ marginTop: 8 }}>
            <label style={labelStyle}>Max hypotheses</label>
            <input
              type="number"
              min={1}
              max={20}
              value={Number.isFinite(assistantMaxHypotheses) ? assistantMaxHypotheses : 5}
              onChange={(e) => {
                const v = parseInt(e.target.value, 10);
                if (Number.isFinite(v)) setAssistantMaxHypotheses(Math.max(1, Math.min(20, v)));
              }}
              style={inputStyle}
            />
            <div style={{ fontSize: 9, color: "var(--ink3)", lineHeight: 1.4, marginTop: 4 }}>
              Limit on the number of hypothesis cards returned by full-graph analysis (reduces output tokens and cost).
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

function AppearanceTab() {
  const netLabelColor = usePreferences((s) => s.netLabelColor);
  const setNetLabelColor = usePreferences((s) => s.setNetLabelColor);
  const netLabelStepPx = usePreferences((s) => s.netLabelStepPx);
  const setNetLabelStepPx = usePreferences((s) => s.setNetLabelStepPx);
  const rulerColor = usePreferences((s) => s.rulerColor);
  const setRulerColor = usePreferences((s) => s.setRulerColor);
  const siteTheme = usePreferences((s) => s.siteTheme);
  const setSiteTheme = usePreferences((s) => s.setSiteTheme);

  return (
    <>
      <div style={{ marginBottom: 16 }}>
        <div style={sectionTitleStyle}>Appearance</div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ fontSize: 12, color: "var(--ink)" }}>Interface theme</span>
          <div style={{ flex: 1 }} />
          <button
            type="button"
            className={"btn sm" + (siteTheme === "dark" ? " on" : "")}
            aria-pressed={siteTheme === "dark"}
            onClick={() => setSiteTheme("dark")}
          >
            Dark
          </button>
          <button
            type="button"
            className={"btn sm" + (siteTheme === "light" ? " on" : "")}
            aria-pressed={siteTheme === "light"}
            onClick={() => setSiteTheme("light")}
          >
            Light
          </button>
        </div>
        <div style={{ fontSize: 10, color: "var(--ink3)", marginTop: 4 }}>
          Dark is the default. Light changes UI surfaces only — canvas, micrographs, layers, nets and annotations keep their colors.
        </div>
      </div>

      <div>
        <div style={sectionTitleStyle}>Canvas Labels &amp; Rulers</div>
        <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 0" }}>
          <span style={{ fontSize: 12, color: "var(--ink)" }}>Net ID color</span>
          <div style={{ flex: 1 }} />
          <input
            type="color"
            aria-label="Net ID label color"
            title="Net ID label color along the wires (default white)"
            value={hexOr(netLabelColor, "#ffffff")}
            onChange={(event) => setNetLabelColor(event.target.value)}
            style={colorInputStyle}
          />
          <span style={{ fontSize: 10, color: "var(--ink3)" }}>step</span>
          <NumericInput
            min={40}
            max={800}
            step={10}
            ariaLabel="Net ID label step in screen pixels"
            title="Distance between net-ID labels along a wire, in screen pixels"
            value={netLabelStepPx}
            onChange={setNetLabelStepPx}
            style={{
              width: 62,
              height: 22,
              padding: "0 6px",
              border: "1px solid var(--l2)",
              borderRadius: 4,
              background: "var(--panel)",
              color: "var(--ink)",
              font: "inherit",
              textAlign: "right"
            }}
          />
          <span style={{ fontSize: 10, color: "var(--ink3)" }}>px</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "0 0 6px" }}>
          <span style={{ fontSize: 12, color: "var(--ink)" }}>Ruler color</span>
          <div style={{ flex: 1 }} />
          <input
            type="color"
            aria-label="Ruler color"
            title="Ruler color in Die Viewer (default amber)"
            value={hexOr(rulerColor, "#ffd966")}
            onChange={(event) => setRulerColor(event.target.value)}
            style={colorInputStyle}
          />
        </div>
        <div style={{ fontSize: 10, color: "var(--ink3)" }}>
          Net ID colour, label step and ruler colour are project-shared settings and sync with everyone opening this project.
        </div>
      </div>
    </>
  );
}

function ProjectTab() {
  const snapGridUm = usePreferences((s) => s.snapGridUm);
  const setSnapGridUm = usePreferences((s) => s.setSnapGridUm);
  const snapGridProfiles = usePreferences((s) => s.snapGridProfiles);
  const addSnapGridProfile = usePreferences((s) => s.addSnapGridProfile);
  const removeSnapGridProfile = usePreferences((s) => s.removeSnapGridProfile);
  const snapGridUnit = usePreferences((s) => s.snapGridUnit);
  const setSnapGridUnit = usePreferences((s) => s.setSnapGridUnit);
  const snapGridVisible = usePreferences((s) => s.snapGridVisible);
  const snapGridOn = usePreferences((s) => s.snapGridOn);
  const netColor = usePreferences((s) => s.netColor);
  const setNetColor = usePreferences((s) => s.setNetColor);
  const cellColor = usePreferences((s) => s.cellColor);
  const setCellColor = usePreferences((s) => s.setCellColor);
  const viaColor = usePreferences((s) => s.viaColor);
  const setViaColor = usePreferences((s) => s.setViaColor);
  const tiers = useSettingsSyncStore((s) => s.tiers);

  const [profileInput, setProfileInput] = useState("");

  const statusRow = (label: string, key: "global" | "user" | "project" | "userProject") => {
    const tier = tiers[key];
    const text =
      tier.state === "synced"
        ? `synced · rev ${tier.rev ?? 0}${tier.updatedAt ? ` · ${new Date(tier.updatedAt).toLocaleTimeString()}` : ""}`
        : tier.state === "error"
          ? `error: ${tier.lastError ?? "unknown"}`
          : tier.state;
    return (
      <div key={key} style={{ display: "flex", gap: 8, fontSize: 10, padding: "2px 0" }}>
        <span style={{ width: 90, color: "var(--ink3)" }}>{label}</span>
        <span style={{ color: tier.state === "error" ? "var(--err)" : "var(--ink2)" }}>{text}</span>
      </div>
    );
  };

  return (
    <>
      <div style={{ marginBottom: 16 }}>
        <div style={sectionTitleStyle}>Sync Status</div>
        {statusRow("Global", "global")}
        {statusRow("Project", "project")}
        {statusRow("User", "user")}
        {statusRow("User × Project", "userProject")}
      </div>

      <div style={{ marginBottom: 16 }}>
        <div style={sectionTitleStyle}>Snap Grid (project-shared)</div>
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
          <span style={{ fontSize: 11, color: "var(--ink2)", flex: 1 }}>Unit</span>
          <button
            type="button"
            className={"btn sm" + (snapGridUnit === "um" ? " on" : "")}
            aria-pressed={snapGridUnit === "um"}
            onClick={() => setSnapGridUnit("um")}
          >
            µm
          </button>
          <button
            type="button"
            className={"btn sm" + (snapGridUnit === "px" ? " on" : "")}
            aria-pressed={snapGridUnit === "px"}
            onClick={() => setSnapGridUnit("px")}
          >
            px
          </button>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
          <span style={{ fontSize: 11, color: "var(--ink2)", flex: 1 }}>
            Grid size ({snapGridUnit})
          </span>
          <NumericInput
            min={0}
            step={snapGridUnit === "um" ? 0.5 : 1}
            ariaLabel="Snap grid size"
            value={snapGridUm}
            onChange={setSnapGridUm}
            style={{
              width: 72, height: 22, padding: "0 6px",
              border: "1px solid var(--l2)", borderRadius: 4,
              background: "var(--panel)", color: "var(--ink)",
              font: "inherit", textAlign: "right"
            }}
          />
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 4, alignItems: "center", marginBottom: 6 }}>
          <span style={{ fontSize: 10, color: "var(--ink3)", marginRight: 2 }}>Presets:</span>
          {snapGridProfiles.map((p) => (
            <button
              key={p}
              type="button"
              className={"btn sm" + (snapGridUm === p ? " on" : "")}
              title={`Use ${p} ${snapGridUnit}`}
              onClick={() => setSnapGridUm(p)}
              onDoubleClick={() => removeSnapGridProfile(p)}
            >
              {p}
            </button>
          ))}
        </div>
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <input
            type="number"
            min={0}
            step={snapGridUnit === "um" ? 0.5 : 1}
            placeholder="add preset"
            value={profileInput}
            onChange={(e) => setProfileInput(e.target.value)}
            style={{ ...inputStyle, width: 100 }}
          />
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              const v = parseFloat(profileInput);
              if (Number.isFinite(v) && v > 0) {
                addSnapGridProfile(v);
                setProfileInput("");
              }
            }}
          >
            Add
          </button>
          <span style={{ fontSize: 9, color: "var(--ink3)" }}>double-click a preset to remove</span>
        </div>
        <div style={{ fontSize: 10, color: "var(--ink3)", marginTop: 4 }}>
          Grid visibility/snap toggles are personal (Editor tab); size and presets are shared with the project.
        </div>
        <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
          <span style={{ fontSize: 10, color: "var(--ink3)" }}>
            Personal: snap {snapGridOn ? "on" : "off"}, grid {snapGridVisible ? "visible" : "hidden"}
          </span>
        </div>
      </div>

      <div>
        <div style={sectionTitleStyle}>Project Palette (project-shared)</div>
        {[
          { label: "Net color", value: netColor, fallback: "#f5c542", onChange: setNetColor },
          { label: "Cell color", value: cellColor, fallback: "#4ec9b0", onChange: setCellColor },
          { label: "Via color", value: viaColor, fallback: "#c586c0", onChange: setViaColor }
        ].map((row) => (
          <div key={row.label} style={{ display: "flex", alignItems: "center", gap: 8, padding: "3px 0" }}>
            <span style={{ fontSize: 11, color: "var(--ink2)", flex: 1 }}>{row.label}</span>
            <input
              type="color"
              aria-label={row.label}
              value={hexOr(row.value, row.fallback)}
              onChange={(e) => row.onChange(e.target.value)}
              style={colorInputStyle}
            />
          </div>
        ))}
        <div style={{ fontSize: 10, color: "var(--ink3)", marginTop: 4 }}>
          Palette changes are shared with every user on this project and stored in the project folder.
          Per-net and per-layer overrides stay personal.
        </div>
      </div>

      <div style={{ marginTop: 12 }}>
        <div style={sectionTitleStyle}>Environment</div>
        <div style={{ fontSize: 10, color: "var(--ink3)" }}>
          Biological / electrical models are global; sheet resistance and capacitance density are in the Editor tab.
        </div>
      </div>
    </>
  );
}

function HotkeysTab() {
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))",
        gap: 16
      }}
    >
      {SHORTCUT_GROUPS.map((group) => (
        <div key={group.title}>
          <div style={sectionTitleStyle}>{group.title}</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            {group.items.map((item) => (
              <div
                key={item.key}
                style={{ display: "flex", alignItems: "center", gap: 8, padding: "2px 0" }}
              >
                <kbd
                  style={{
                    fontFamily: "var(--mono)",
                    fontSize: 9.5,
                    padding: "1px 5px",
                    borderRadius: 3,
                    border: "1px solid var(--l2)",
                    background: "var(--l1)",
                    color: "var(--ink)",
                    whiteSpace: "nowrap"
                  }}
                >
                  {item.key}
                </kbd>
                <span style={{ fontSize: 11, color: "var(--ink2)" }}>{item.label}</span>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function ImportExportTab() {
  const [selectedGroups, setSelectedGroups] = useState<SettingGroup[]>(() => exportableGroups());
  const [parsed, setParsed] = useState<ParsedSettingsFile | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const groups = exportableGroups();

  useEffect(() => {
    if (!parsed) return;
    setSelectedKeys(
      new Set(parsed.entries.filter((entry) => entry.status === "valid").map((entry) => entry.key))
    );
  }, [parsed]);

  const toggleGroup = (group: SettingGroup) => {
    setSelectedGroups((prev) =>
      prev.includes(group) ? prev.filter((g) => g !== group) : [...prev, group]
    );
  };

  const onFile = async (file: File | null) => {
    setMessage(null);
    setParseError(null);
    setParsed(null);
    if (!file) return;
    try {
      const text = await file.text();
      const next = parseSettingsFile(file.name, text);
      setParsed(next);
    } catch (error) {
      setParseError(error instanceof Error ? error.message : "could not read settings file");
    }
  };

  const validCount = parsed
    ? parsed.entries.filter((entry) => entry.status === "valid").length
    : 0;
  const invalidCount = parsed
    ? parsed.entries.filter((entry) => entry.status !== "valid").length
    : 0;

  const allValidSelected =
    parsed !== null &&
    validCount > 0 &&
    parsed.entries
      .filter((entry) => entry.status === "valid")
      .every((entry) => selectedKeys.has(entry.key));

  return (
    <>
      <div style={{ marginBottom: 16 }}>
        <div style={sectionTitleStyle}>Export Personal Settings</div>
        <div style={{ fontSize: 10, color: "var(--ink3)", marginBottom: 6 }}>
          Exports your personal preferences and per-project personal maps only. Global, project-shared,
          secret and machine-local values are never written to the file.
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
          {groups.map((group) => (
            <label
              key={group}
              style={{
                display: "flex", alignItems: "center", gap: 5,
                fontSize: 11, color: "var(--ink2)", cursor: "pointer"
              }}
            >
              <input
                type="checkbox"
                checked={selectedGroups.includes(group)}
                onChange={() => toggleGroup(group)}
              />
              {GROUP_LABELS[group]}
            </label>
          ))}
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <button
            type="button"
            className="btn sm on"
            disabled={selectedGroups.length === 0}
            onClick={() => downloadUserSettings(undefined, { groups: selectedGroups })}
          >
            Export selected groups
          </button>
          <span style={{ fontSize: 10, color: "var(--ink3)" }}>
            {Object.keys(collectUserSettings({ groups: selectedGroups }).settings).length} keys selected
          </span>
        </div>
      </div>

      <div style={{ marginBottom: 16 }}>
        <div style={sectionTitleStyle}>Import Settings File</div>
        <input
          ref={fileInputRef}
          type="file"
          accept="application/json,.json"
          style={{ display: "none" }}
          onChange={(e) => void onFile(e.target.files?.[0] ?? null)}
        />
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <button
            type="button"
            className="btn sm"
            onClick={() => fileInputRef.current?.click()}
          >
            Choose JSON file…
          </button>
          {parsed && (
            <span style={{ fontSize: 10, color: "var(--ink3)" }}>
              {parsed.name} · {parsed.kind === "raw" ? "raw preferences" : `${parsed.kind} v${parsed.version}`}
              {parsed.migratedFrom ? ` (migrated from ${parsed.migratedFrom})` : ""}
            </span>
          )}
        </div>
        {parseError && (
          <div style={{ fontSize: 10, color: "var(--err)", marginTop: 6 }}>
            Import failed: {parseError}
          </div>
        )}
        {parsed && (
          <div style={{ marginTop: 10 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
              <span style={{ fontSize: 10, color: "var(--ink2)" }}>
                {validCount} valid · {invalidCount} skipped
              </span>
              <div style={{ flex: 1 }} />
              <button
                type="button"
                className="btn sm ghost"
                onClick={() =>
                  setSelectedKeys(
                    allValidSelected
                      ? new Set()
                      : new Set(
                          parsed.entries
                            .filter((entry) => entry.status === "valid")
                            .map((entry) => entry.key)
                        )
                  )
                }
              >
                {allValidSelected ? "Clear valid" : "Select all valid"}
              </button>
            </div>
            <div
              style={{
                maxHeight: 220,
                overflow: "auto",
                border: "1px solid var(--l2)",
                borderRadius: 4
              }}
            >
              {parsed.entries.map((entry) => {
                const color = STATUS_COLORS[entry.status];
                return (
                  <div
                    key={entry.key}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      padding: "3px 8px",
                      borderBottom: "1px solid var(--l1)",
                      fontSize: 10
                    }}
                  >
                    <input
                      type="checkbox"
                      disabled={entry.status !== "valid"}
                      checked={entry.status === "valid" && selectedKeys.has(entry.key)}
                      onChange={() =>
                        setSelectedKeys((prev) => {
                          const next = new Set(prev);
                          if (next.has(entry.key)) next.delete(entry.key);
                          else next.add(entry.key);
                          return next;
                        })
                      }
                    />
                    <span style={{ fontFamily: "var(--mono)", color: "var(--ink)", minWidth: 140 }}>
                      {entry.key}
                    </span>
                    <span
                      style={{
                        fontSize: 9,
                        padding: "0 5px",
                        borderRadius: 3,
                        color: color.fg,
                        background: color.bg,
                        whiteSpace: "nowrap"
                      }}
                    >
                      {entry.status}
                    </span>
                    <span style={{ color: "var(--ink3)", flex: 1, overflow: "hidden", textOverflow: "ellipsis" }}>
                      {entry.reason ??
                        (entry.group ? GROUP_LABELS[entry.group] : "")}
                    </span>
                  </div>
                );
              })}
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 8 }}>
              <button
                type="button"
                className="btn sm on"
                disabled={selectedKeys.size === 0}
                onClick={() => {
                  if (!parsed) return;
                  const result = applyParsedSettings(parsed, { keys: selectedKeys });
                  setMessage(`Applied ${result.applied.length} settings, skipped ${result.skipped.length}.`);
                }}
              >
                Apply selected ({selectedKeys.size})
              </button>
              <button
                type="button"
                className="btn sm ghost"
                onClick={() => {
                  setParsed(null);
                  setParseError(null);
                  setMessage(null);
                  if (fileInputRef.current) fileInputRef.current.value = "";
                }}
              >
                Clear
              </button>
            </div>
          </div>
        )}
        {message && (
          <div style={{ fontSize: 10, color: "var(--ok)", marginTop: 6 }}>{message}</div>
        )}
      </div>

      <div>
        <div style={sectionTitleStyle}>Reset Personal Settings</div>
        <div style={{ fontSize: 10, color: "var(--ink3)", marginBottom: 6 }}>
          Restores defaults for personal keys only. Project-shared and global settings are untouched.
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
          {groups.map((group) => (
            <button
              key={group}
              type="button"
              className="btn sm"
              onClick={() => {
                const count = resetSettingsGroup(group).length;
                setMessage(`Reset ${count} ${GROUP_LABELS[group]} settings to defaults.`);
              }}
            >
              Reset {GROUP_LABELS[group]}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="btn sm"
          style={{ color: "var(--err)", borderColor: "var(--err)" }}
          onClick={() => {
            const count = resetAllUserSettings().length;
            setMessage(`Reset all ${count} personal settings to defaults.`);
          }}
        >
          Reset all personal settings
        </button>
      </div>
    </>
  );
}

export function SettingsPanel({
  open,
  onClose,
  deviceOverlayOn, setDeviceOverlayOn,
  perfHudOn, setPerfHudOn,
  cellsLocked, setCellsLocked,
  showTermNetIds, setShowTermNetIds,
  showCellRelations, setShowCellRelations,
  viaLabelsVisible, setViaLabelsVisible,
  floorplanOverlayOn, setFloorplanOverlayOn,
  showFloorplanIO, setShowFloorplanIO,
  llmProvider, setLlmProvider,
  assistantDataFlags, setAssistantDataFlags,
  assistantMaxHypotheses, setAssistantMaxHypotheses,
  ngspiceMode, setNgspiceMode,
  ngspicePath, setNgspicePath
}: Props) {
  const backdropRef = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<TabKey>("general");

  const browserWheelZoomEnabled = usePreferences((s) => s.browserWheelZoomEnabled);
  const setBrowserWheelZoomEnabled = usePreferences((s) => s.setBrowserWheelZoomEnabled);
  const remoteCursorsVisible = usePreferences((s) => s.remoteCursorsVisible);
  const setRemoteCursorsVisible = usePreferences((s) => s.setRemoteCursorsVisible);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      ref={backdropRef}
      onClick={(e) => {
        if (e.target === backdropRef.current) onClose();
      }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1100,
        background: "rgba(0,0,0,0.55)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center"
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        style={{
          background: "var(--card)",
          border: "1px solid var(--l2)",
          borderRadius: 8,
          boxShadow: "0 8px 32px rgba(0,0,0,0.5)",
          maxWidth: tab === "import-export" || tab === "hotkeys" ? 680 : 520,
          width: "90%",
          maxHeight: "82vh",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden"
        }}
      >
        <div style={{ padding: "14px 20px 0", flex: "0 0 auto" }}>
          <div style={{ display: "flex", alignItems: "center", marginBottom: 10 }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: "var(--ink)" }}>
              Settings
            </span>
            <div style={{ flex: 1 }} />
            <button
              className="btn ghost"
              onClick={onClose}
              style={{ fontSize: 11, color: "var(--ink3)" }}
            >
              Esc to close
            </button>
          </div>
          <div
            role="tablist"
            aria-label="Settings sections"
            style={{
              display: "flex",
              gap: 2,
              flexWrap: "wrap",
              borderBottom: "1px solid var(--l2)"
            }}
          >
            {TABS.map((item) => {
              const active = tab === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setTab(item.key)}
                  style={{
                    padding: "6px 10px",
                    fontSize: 11,
                    background: "transparent",
                    border: 0,
                    borderBottom: active ? "2px solid var(--accent)" : "2px solid transparent",
                    color: active ? "var(--ink)" : "var(--ink3)",
                    fontWeight: active ? 600 : 400,
                    cursor: "pointer"
                  }}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>

        <div style={{ padding: "14px 20px 18px", overflow: "auto", flex: "1 1 auto" }}>
          {tab === "general" && (
            <GeneralTab
              browserWheelZoomEnabled={browserWheelZoomEnabled}
              setBrowserWheelZoomEnabled={setBrowserWheelZoomEnabled}
              remoteCursorsVisible={remoteCursorsVisible}
              setRemoteCursorsVisible={setRemoteCursorsVisible}
              perfHudOn={perfHudOn}
              setPerfHudOn={setPerfHudOn}
              llmProvider={llmProvider}
              setLlmProvider={setLlmProvider}
              assistantDataFlags={assistantDataFlags}
              setAssistantDataFlags={setAssistantDataFlags}
              assistantMaxHypotheses={assistantMaxHypotheses}
              setAssistantMaxHypotheses={setAssistantMaxHypotheses}
              ngspiceMode={ngspiceMode}
              setNgspiceMode={setNgspiceMode}
              ngspicePath={ngspicePath}
              setNgspicePath={setNgspicePath}
            />
          )}

          {tab === "appearance" && <AppearanceTab />}

          {tab === "editor" && (
            <>
              <div style={{ marginBottom: 16 }}>
                <div style={sectionTitleStyle}>Die Viewer Settings</div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "2px 24px" }}>
                  <Toggle label="Analog devices overlay" checked={deviceOverlayOn} onChange={setDeviceOverlayOn} />
                  <Toggle label="Cells locked" checked={cellsLocked} onChange={setCellsLocked} />
                  <Toggle label="Net ID overlay" checked={showTermNetIds} onChange={setShowTermNetIds} />
                  <Toggle label="Cell relations overlay" checked={showCellRelations} onChange={setShowCellRelations} />
                  <Toggle label="Via labels" checked={viaLabelsVisible} onChange={setViaLabelsVisible} />
                  <Toggle label="Floorplan overlay" checked={floorplanOverlayOn} onChange={setFloorplanOverlayOn} />
                  <Toggle label="Floorplan I/O" checked={showFloorplanIO} onChange={setShowFloorplanIO} />
                </div>
              </div>
              <div>
                <div style={sectionTitleStyle}>RE Cell Settings</div>
                <SheetRConfigPanel compact />
                <div style={{ height: 8 }} />
                <CapDensityConfigPanel compact />
              </div>
            </>
          )}

          {tab === "hotkeys" && <HotkeysTab />}
          {tab === "project" && <ProjectTab />}
          {tab === "import-export" && <ImportExportTab />}
        </div>
      </div>
    </div>
  );
}
