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
import { useI18n } from "../../i18n/useI18n";
import type { TranslationKey } from "../../i18n";
import { LanguageSelect } from "../LanguageSelect";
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
import { buildVersion, fetchAppVersion } from "../../lib/appVersion";
import { chipDesktop, type SidecarInstallPhase, type SidecarStatus } from "../../desktop/desktop";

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

type TabKey = "general" | "appearance" | "editor" | "hotkeys" | "project" | "sidecar" | "import-export" | "about";

const TABS: Array<{ key: TabKey; labelKey: TranslationKey }> = [
  { key: "general", labelKey: "settings:tabs.general" },
  { key: "appearance", labelKey: "settings:tabs.appearance" },
  { key: "editor", labelKey: "settings:tabs.editor" },
  { key: "hotkeys", labelKey: "settings:tabs.hotkeys" },
  { key: "project", labelKey: "settings:tabs.project" },
  { key: "sidecar", labelKey: "settings:tabs.sidecar" },
  { key: "import-export", labelKey: "settings:tabs.importExport" },
  { key: "about", labelKey: "settings:tabs.about" }
];

const GROUP_LABEL_KEYS: Record<SettingGroup, TranslationKey> = {
  appearance: "settings:groups.appearance",
  dieViewer: "settings:groups.dieViewer",
  editor: "settings:groups.editor",
  netlist: "settings:groups.netlist",
  workspace: "settings:groups.workspace",
  ai: "settings:groups.ai",
  simulation: "settings:groups.simulation",
  project: "settings:groups.project",
  session: "settings:groups.session"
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
      className="check"
      title={title}
      style={{
        display: "flex", alignItems: "center", gap: 8,
        padding: "4px 0", marginLeft: 0, cursor: "pointer"
      }}
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        style={{ margin: 0 }}
      />
      <span style={{ fontSize: 11 }}>{label}</span>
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
  const { t } = useI18n();

  return (
    <>
      <div style={{ marginBottom: 16 }}>
        <div style={sectionTitleStyle}>{t("settings:general.interface")}</div>
        <Toggle
          label={t("settings:general.wheelZoom")}
          checked={browserWheelZoomEnabled}
          onChange={setBrowserWheelZoomEnabled}
        />
        <div style={{ fontSize: 10, color: "var(--ink3)", marginTop: 2 }}>
          {t("settings:general.wheelZoomHint")}
        </div>
        <Toggle
          label={t("settings:general.remoteCursors")}
          checked={remoteCursorsVisible}
          onChange={setRemoteCursorsVisible}
          title={t("settings:general.remoteCursorsTitle")}
        />
        <Toggle
          label={t("settings:general.perfHud")}
          checked={perfHudOn}
          onChange={setPerfHudOn}
          title={t("settings:general.perfHudTitle")}
        />
      </div>

      <div style={{ marginBottom: 16 }}>
        <div style={sectionTitleStyle}>{t("settings:general.ngspice")}</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <label style={{ ...labelStyle, flex: 1 }}>{t("settings:general.mode")}</label>
            <select
              value={ngspiceMode}
              onChange={(e) => setNgspiceMode(e.target.value as "wasm" | "server")}
              style={{ ...inputStyle, width: 140, flex: "none" }}
            >
              <option value="wasm">{t("settings:general.wasmOption")}</option>
              <option value="server">{t("settings:general.serverOption")}</option>
            </select>
          </div>
          {ngspiceMode === "server" && (
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <label style={{ ...labelStyle, flex: 1 }}>{t("settings:general.ngspicePath")}</label>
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
              ? t("settings:general.ngspiceWasmNote")
              : t("settings:general.ngspiceServerNote")}
          </div>
        </div>
      </div>

      <div style={{ marginBottom: 16 }}>
        <div style={sectionTitleStyle}>{t("settings:general.llmProvider")}</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div>
            <label style={labelStyle}>{t("settings:general.provider")}</label>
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
            <label style={labelStyle}>{t("settings:general.apiKey")}</label>
            <input
              type="password"
              placeholder="sk-..."
              value={currentApiKey}
              onChange={(e) => setLlmProvider({ ...llmProvider, apiKey: e.target.value || undefined })}
              style={inputStyle}
            />
          </div>
          <div>
            <label style={labelStyle}>{t("settings:general.baseUrl")}</label>
            <input
              type="text"
              placeholder="https://..."
              value={currentBaseUrl}
              onChange={(e) => setLlmProvider({ ...llmProvider, baseUrl: e.target.value || undefined })}
              style={inputStyle}
            />
          </div>
          <div>
            <label style={labelStyle}>{t("settings:general.model")}</label>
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
        <div style={sectionTitleStyle}>{t("settings:general.llmData")}</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <Toggle
            label={t("settings:general.projectJson")}
            checked={assistantDataFlags.projectJson !== false}
            onChange={(v) => setAssistantDataFlags({ ...assistantDataFlags, projectJson: v })}
          />
          <Toggle
            label={t("settings:general.textNetlist")}
            checked={assistantDataFlags.textNetlist === true}
            onChange={(v) => setAssistantDataFlags({ ...assistantDataFlags, textNetlist: v })}
          />
          <div style={{ fontSize: 9, color: "var(--ink3)", lineHeight: 1.4, marginTop: 4 }}>
            {t("settings:general.llmDataNote")}
          </div>
          <div style={{ marginTop: 8 }}>
            <label style={labelStyle}>{t("settings:general.maxHypotheses")}</label>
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
              {t("settings:general.maxHypothesesNote")}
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
  const { t } = useI18n();

  return (
    <>
      <div style={{ marginBottom: 16 }}>
        <div style={sectionTitleStyle}>{t("settings:appearance.section")}</div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ fontSize: 12, color: "var(--ink)" }}>{t("settings:appearance.language")}</span>
          <div style={{ flex: 1 }} />
          <LanguageSelect />
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8 }}>
          <span style={{ fontSize: 12, color: "var(--ink)" }}>{t("settings:appearance.interfaceTheme")}</span>
          <div style={{ flex: 1 }} />
          <button
            type="button"
            className={"btn sm" + (siteTheme === "dark" ? " on" : "")}
            aria-pressed={siteTheme === "dark"}
            onClick={() => setSiteTheme("dark")}
          >
            {t("settings:appearance.dark")}
          </button>
          <button
            type="button"
            className={"btn sm" + (siteTheme === "light" ? " on" : "")}
            aria-pressed={siteTheme === "light"}
            onClick={() => setSiteTheme("light")}
          >
            {t("settings:appearance.light")}
          </button>
        </div>
        <div style={{ fontSize: 10, color: "var(--ink3)", marginTop: 4 }}>
          {t("settings:appearance.themeNote")}
        </div>
      </div>

      <div>
        <div style={sectionTitleStyle}>{t("settings:appearance.canvasLabels")}</div>
        <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 0" }}>
          <span style={{ fontSize: 12, color: "var(--ink)" }}>{t("settings:appearance.netIdColor")}</span>
          <div style={{ flex: 1 }} />
          <input
            type="color"
            aria-label={t("settings:appearance.netIdColorAria")}
            title={t("settings:appearance.netIdColorTitle")}
            value={hexOr(netLabelColor, "#ffffff")}
            onChange={(event) => setNetLabelColor(event.target.value)}
            style={colorInputStyle}
          />
          <span style={{ fontSize: 10, color: "var(--ink3)" }}>{t("settings:appearance.step")}</span>
          <NumericInput
            min={40}
            max={800}
            step={10}
            ariaLabel={t("settings:appearance.stepAria")}
            title={t("settings:appearance.stepTitle")}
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
          <span style={{ fontSize: 10, color: "var(--ink3)" }}>{t("settings:appearance.px")}</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "0 0 6px" }}>
          <span style={{ fontSize: 12, color: "var(--ink)" }}>{t("settings:appearance.rulerColor")}</span>
          <div style={{ flex: 1 }} />
          <input
            type="color"
            aria-label={t("settings:appearance.rulerColorAria")}
            title={t("settings:appearance.rulerColorTitle")}
            value={hexOr(rulerColor, "#ffd966")}
            onChange={(event) => setRulerColor(event.target.value)}
            style={colorInputStyle}
          />
        </div>
        <div style={{ fontSize: 10, color: "var(--ink3)" }}>
          {t("settings:appearance.projectSharedNote")}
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
  const { t } = useI18n();

  const [profileInput, setProfileInput] = useState("");

  const statusRow = (label: string, key: "global" | "user" | "project" | "userProject") => {
    const tier = tiers[key];
    const text =
      tier.state === "synced"
        ? t("settings:project.synced", {
            rev: tier.rev ?? 0,
            time: tier.updatedAt ? ` · ${new Date(tier.updatedAt).toLocaleTimeString()}` : ""
          })
        : tier.state === "error"
          ? t("settings:project.error", { error: tier.lastError ?? t("settings:project.unknown") })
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
        <div style={sectionTitleStyle}>{t("settings:project.syncStatus")}</div>
        {statusRow(t("settings:project.global"), "global")}
        {statusRow(t("settings:project.project"), "project")}
        {statusRow(t("settings:project.user"), "user")}
        {statusRow(t("settings:project.userProject"), "userProject")}
      </div>

      <div style={{ marginBottom: 16 }}>
        <div style={sectionTitleStyle}>{t("settings:project.snapGrid")}</div>
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
          <span style={{ fontSize: 11, color: "var(--ink2)", flex: 1 }}>{t("settings:project.unit")}</span>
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
            {t("settings:project.gridSize", { unit: snapGridUnit })}
          </span>
          <NumericInput
            min={0}
            step={snapGridUnit === "um" ? 0.5 : 1}
            ariaLabel={t("settings:project.gridSizeAria")}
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
          <span style={{ fontSize: 10, color: "var(--ink3)", marginRight: 2 }}>{t("settings:project.presets")}</span>
          {snapGridProfiles.map((p) => (
            <button
              key={p}
              type="button"
              className={"btn sm" + (snapGridUm === p ? " on" : "")}
              title={t("settings:project.usePreset", { value: p, unit: snapGridUnit })}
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
            placeholder={t("settings:project.addPreset")}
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
            {t("settings:project.add")}
          </button>
          <span style={{ fontSize: 9, color: "var(--ink3)" }}>{t("settings:project.doubleClickRemove")}</span>
        </div>
        <div style={{ fontSize: 10, color: "var(--ink3)", marginTop: 4 }}>
          {t("settings:project.gridNote")}
        </div>
        <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
          <span style={{ fontSize: 10, color: "var(--ink3)" }}>
            {t("settings:project.personal", {
              snap: t(snapGridOn ? "settings:project.on" : "settings:project.off"),
              grid: t(snapGridVisible ? "settings:project.visible" : "settings:project.hidden")
            })}
          </span>
        </div>
      </div>

      <div>
        <div style={sectionTitleStyle}>{t("settings:project.palette")}</div>
        {[
          { label: t("settings:project.netColor"), value: netColor, fallback: "#f5c542", onChange: setNetColor },
          { label: t("settings:project.cellColor"), value: cellColor, fallback: "#4ec9b0", onChange: setCellColor },
          { label: t("settings:project.viaColor"), value: viaColor, fallback: "#c586c0", onChange: setViaColor }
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
          {t("settings:project.paletteNote")}
        </div>
      </div>

      <div style={{ marginTop: 12 }}>
        <div style={sectionTitleStyle}>{t("settings:project.environment")}</div>
        <div style={{ fontSize: 10, color: "var(--ink3)" }}>
          {t("settings:project.environmentNote")}
        </div>
      </div>
    </>
  );
}

const PHASE_LABEL_KEYS: Record<SidecarInstallPhase, TranslationKey> = {
  idle: "settings:sidecar.phaseIdle",
  running: "settings:sidecar.phaseRunning",
  succeeded: "settings:sidecar.phaseSucceeded",
  failed: "settings:sidecar.phaseFailed"
};

function SidecarTab() {
  const { t } = useI18n();
  const available = typeof chipDesktop?.sidecarStatus === "function";
  const [status, setStatus] = useState<SidecarStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    if (!chipDesktop?.sidecarStatus) return;
    try {
      const next = await chipDesktop.sidecarStatus();
      setStatus(next);
      setError(null);
    } catch (cause) {
      setError(t("settings:sidecar.error", { error: cause instanceof Error ? cause.message : String(cause) }));
    }
  };

  useEffect(() => {
    if (!available) return;
    let cancelled = false;
    const poll = async () => {
      if (!chipDesktop?.sidecarStatus) return;
      try {
        const next = await chipDesktop.sidecarStatus();
        if (!cancelled) {
          setStatus(next);
          setError(null);
        }
      } catch (cause) {
        if (!cancelled) {
          setError(t("settings:sidecar.error", { error: cause instanceof Error ? cause.message : String(cause) }));
        }
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 1500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [available, t]);

  const runInstall = async () => {
    if (!chipDesktop?.sidecarInstall || busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = await chipDesktop.sidecarInstall();
      setStatus(next);
    } catch (cause) {
      setError(t("settings:sidecar.error", { error: cause instanceof Error ? cause.message : String(cause) }));
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  if (!available) {
    return (
      <div style={{ fontSize: 11, color: "var(--ink2)", lineHeight: 1.5 }}>
        <div style={sectionTitleStyle}>{t("settings:sidecar.section")}</div>
        <div>{t("settings:sidecar.unavailable")}</div>
        <div style={{ fontSize: 10, color: "var(--ink3)", marginTop: 6 }}>
          {t("settings:sidecar.manualHint")}
        </div>
      </div>
    );
  }

  const running = status?.phase === "running" || busy;
  const phase = status?.phase ?? "idle";
  const yesNo = (value: boolean) => t(value ? "settings:sidecar.yes" : "settings:sidecar.no");
  const row = (label: string, value: string, tone?: "ok" | "err" | "dim") => (
    <div style={{ display: "flex", gap: 8, fontSize: 11, padding: "3px 0" }}>
      <span style={{ width: 170, color: "var(--ink3)" }}>{label}</span>
      <span
        style={{
          color: tone === "ok" ? "var(--ok)" : tone === "err" ? "var(--err)" : tone === "dim" ? "var(--ink3)" : "var(--ink)"
        }}
      >
        {value}
      </span>
    </div>
  );

  return (
    <>
      <div style={{ marginBottom: 16 }}>
        <div style={sectionTitleStyle}>{t("settings:sidecar.section")}</div>
        {row(t("settings:sidecar.platform"), status?.platform ?? "unknown")}
        {row(
          t("settings:sidecar.installed"),
          status ? yesNo(status.installed) : "…",
          status?.installed ? "ok" : undefined
        )}
        {row(
          t("settings:sidecar.running"),
          status ? yesNo(status.running) : "…",
          status?.running ? "ok" : undefined
        )}
        {row(t("settings:sidecar.python"), status ? yesNo(status.pythonAvailable) : "…")}
        {row(
          t("settings:sidecar.script"),
          status
            ? status.installScriptAvailable
              ? status.installScript ?? "…"
              : t("settings:sidecar.notFound")
            : "…",
          status && !status.installScriptAvailable ? "err" : status?.installScript ? "dim" : undefined
        )}
        {row(
          t("settings:sidecar.phase"),
          status ? t(PHASE_LABEL_KEYS[phase]) : "…",
          phase === "failed" ? "err" : phase === "succeeded" ? "ok" : undefined
        )}
        {status?.message && (
          <div style={{ fontSize: 10, color: phase === "failed" ? "var(--err)" : "var(--ink2)", marginTop: 4 }}>
            {status.message}
          </div>
        )}
      </div>

      <div style={{ marginBottom: 16 }}>
        <div style={{ fontSize: 10, color: "var(--ink3)", lineHeight: 1.5, marginBottom: 8 }}>
          {t("settings:sidecar.installNote")}
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <button
            type="button"
            className="btn sm on"
            disabled={running || !status?.installScriptAvailable}
            onClick={() => void runInstall()}
          >
            {running
              ? t("settings:sidecar.phaseRunning")
              : status?.installed
                ? t("settings:sidecar.reinstall")
                : t("settings:sidecar.runInstall")}
          </button>
          <button type="button" className="btn sm" onClick={() => void refresh()}>
            {t("settings:sidecar.refresh")}
          </button>
        </div>
        {error && (
          <div style={{ fontSize: 10, color: "var(--err)", marginTop: 6 }}>{error}</div>
        )}
        {(phase === "succeeded" || status?.installed) && (
          <div style={{ fontSize: 10, color: "var(--ok)", marginTop: 6 }}>
            {t("settings:sidecar.restartNote")}
          </div>
        )}
      </div>

      <div>
        <div style={sectionTitleStyle}>{t("settings:sidecar.logTitle")}</div>
        <pre
          style={{
            margin: 0,
            padding: "8px 10px",
            maxHeight: 230,
            overflow: "auto",
            border: "1px solid var(--l2)",
            borderRadius: 4,
            background: "var(--l1)",
            color: "var(--ink2)",
            fontFamily: "var(--mono)",
            fontSize: 9.5,
            lineHeight: 1.45,
            whiteSpace: "pre-wrap",
            wordBreak: "break-word"
          }}
        >
          {status?.log || t("settings:sidecar.logEmpty")}
        </pre>
      </div>
    </>
  );
}

const REPO_BASE = "https://github.com/flxkrlv/mmo-chip-a";

const ABOUT_LINKS: Array<{ labelKey: TranslationKey; url: string }> = [
  { labelKey: "settings:about.repository", url: REPO_BASE },
  { labelKey: "settings:about.documentation", url: `${REPO_BASE}/tree/main/docs` },
  { labelKey: "settings:about.userGuide", url: `${REPO_BASE}/blob/main/docs/user-guide.md` },
  { labelKey: "settings:about.mcp", url: `${REPO_BASE}/blob/main/docs/mcp.md` },
  { labelKey: "settings:about.tauriBuild", url: `${REPO_BASE}/blob/main/docs/TAURI_BUILD.md` }
];

function AboutTab() {
  const { t } = useI18n();
  const [version, setVersion] = useState(buildVersion);
  useEffect(() => {
    let cancelled = false;
    void fetchAppVersion().then((value) => {
      if (!cancelled) setVersion(value);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <>
      <div style={{ marginBottom: 16 }}>
        <div style={sectionTitleStyle}>{t("settings:about.section")}</div>
        <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "4px 0" }}>
          <span style={{ fontSize: 12, color: "var(--ink)", fontWeight: 600 }}>MMO-CHIP-A</span>
          <div style={{ flex: 1 }} />
          <span style={{ fontSize: 11, color: "var(--ink3)" }}>{t("settings:about.version")}</span>
          <code
            style={{
              fontFamily: "var(--mono)",
              fontSize: 11,
              color: "var(--ink)",
              padding: "1px 6px",
              border: "1px solid var(--l2)",
              borderRadius: 4,
              background: "var(--l1)"
            }}
          >
            {version}
          </code>
        </div>
      </div>
      <div>
        <div style={sectionTitleStyle}>{t("settings:about.links")}</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          {ABOUT_LINKS.map((link) => (
            <a
              key={link.labelKey}
              href={link.url}
              target="_blank"
              rel="noreferrer noopener"
              style={{
                fontSize: 11,
                color: "var(--accent)",
                padding: "4px 0",
                cursor: "pointer"
              }}
            >
              {t(link.labelKey)}
            </a>
          ))}
        </div>
        <div style={{ fontSize: 10, color: "var(--ink3)", marginTop: 6 }}>
          {t("settings:about.linksNote")}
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
  const { t } = useI18n();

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
      setParseError(error instanceof Error ? error.message : t("settings:importExport.couldNotRead"));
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
        <div style={sectionTitleStyle}>{t("settings:importExport.exportTitle")}</div>
        <div style={{ fontSize: 10, color: "var(--ink3)", marginBottom: 6 }}>
          {t("settings:importExport.exportNote")}
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
          {groups.map((group) => (
            <label
              key={group}
              className="check"
              style={{
                display: "flex", alignItems: "center", gap: 5,
                marginLeft: 0, fontSize: 11, color: "var(--ink2)", cursor: "pointer"
              }}
            >
              <input
                type="checkbox"
                checked={selectedGroups.includes(group)}
                onChange={() => toggleGroup(group)}
              />
              {t(GROUP_LABEL_KEYS[group])}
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
            {t("settings:importExport.exportSelected")}
          </button>
          <span style={{ fontSize: 10, color: "var(--ink3)" }}>
            {t("settings:importExport.keysSelected", {
              count: Object.keys(collectUserSettings({ groups: selectedGroups }).settings).length
            })}
          </span>
        </div>
      </div>

      <div style={{ marginBottom: 16 }}>
        <div style={sectionTitleStyle}>{t("settings:importExport.importTitle")}</div>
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
            {t("settings:importExport.chooseFile")}
          </button>
          {parsed && (
            <span style={{ fontSize: 10, color: "var(--ink3)" }}>
              {parsed.name} · {parsed.kind === "raw"
                ? t("settings:importExport.rawPreferences")
                : t("settings:importExport.versionLabel", { kind: parsed.kind, version: parsed.version })}
              {parsed.migratedFrom
                ? t("settings:importExport.migratedFrom", { version: parsed.migratedFrom })
                : ""}
            </span>
          )}
        </div>
        {parseError && (
          <div style={{ fontSize: 10, color: "var(--err)", marginTop: 6 }}>
            {t("settings:importExport.importFailed", { message: parseError })}
          </div>
        )}
        {parsed && (
          <div style={{ marginTop: 10 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
              <span style={{ fontSize: 10, color: "var(--ink2)" }}>
                {t("settings:importExport.validSkipped", { valid: validCount, skipped: invalidCount })}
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
                {allValidSelected
                  ? t("settings:importExport.clearValid")
                  : t("settings:importExport.selectAllValid")}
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
                    <span className="check" style={{ marginLeft: 0 }}>
                      <input
                        type="checkbox"
                        aria-label={entry.key}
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
                    </span>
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
                        (entry.group ? t(GROUP_LABEL_KEYS[entry.group]) : "")}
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
                  setMessage(
                    t("settings:importExport.applied", {
                      applied: result.applied.length,
                      skipped: result.skipped.length
                    })
                  );
                }}
              >
                {t("settings:importExport.applySelected", { count: selectedKeys.size })}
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
                {t("common:actions.clear")}
              </button>
            </div>
          </div>
        )}
        {message && (
          <div style={{ fontSize: 10, color: "var(--ok)", marginTop: 6 }}>{message}</div>
        )}
      </div>

      <div>
        <div style={sectionTitleStyle}>{t("settings:importExport.resetTitle")}</div>
        <div style={{ fontSize: 10, color: "var(--ink3)", marginBottom: 6 }}>
          {t("settings:importExport.resetNote")}
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
          {groups.map((group) => (
            <button
              key={group}
              type="button"
              className="btn sm"
              onClick={() => {
                const count = resetSettingsGroup(group).length;
                setMessage(
                  t("settings:importExport.resetGroupDone", {
                    count,
                    group: t(GROUP_LABEL_KEYS[group])
                  })
                );
              }}
            >
              {t("settings:importExport.resetGroup", { group: t(GROUP_LABEL_KEYS[group]) })}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="btn sm"
          style={{ color: "var(--err)", borderColor: "var(--err)" }}
          onClick={() => {
            const count = resetAllUserSettings().length;
            setMessage(t("settings:importExport.resetAllDone", { count }));
          }}
        >
          {t("settings:importExport.resetAll")}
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
  const { t } = useI18n();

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
        aria-label={t("settings:title")}
        style={{
          background: "var(--card)",
          border: "1px solid var(--l2)",
          borderRadius: 8,
          boxShadow: "0 8px 32px rgba(0,0,0,0.5)",
          maxWidth: tab === "import-export" || tab === "hotkeys" || tab === "sidecar" ? 680 : 520,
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
              {t("settings:title")}
            </span>
            <div style={{ flex: 1 }} />
            <button
              className="btn ghost"
              onClick={onClose}
              style={{ fontSize: 11, color: "var(--ink3)" }}
            >
              {t("settings:escToClose")}
            </button>
          </div>
          <div
            role="tablist"
            aria-label={t("settings:sectionsAria")}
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
                  {t(item.labelKey)}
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
                <div style={sectionTitleStyle}>{t("settings:editor.dieViewer")}</div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "2px 24px" }}>
                  <Toggle label={t("settings:editor.deviceOverlay")} checked={deviceOverlayOn} onChange={setDeviceOverlayOn} />
                  <Toggle label={t("settings:editor.cellsLocked")} checked={cellsLocked} onChange={setCellsLocked} />
                  <Toggle label={t("settings:editor.netIdOverlay")} checked={showTermNetIds} onChange={setShowTermNetIds} />
                  <Toggle label={t("settings:editor.cellRelations")} checked={showCellRelations} onChange={setShowCellRelations} />
                  <Toggle label={t("settings:editor.viaLabels")} checked={viaLabelsVisible} onChange={setViaLabelsVisible} />
                  <Toggle label={t("settings:editor.floorplanOverlay")} checked={floorplanOverlayOn} onChange={setFloorplanOverlayOn} />
                  <Toggle label={t("settings:editor.floorplanIO")} checked={showFloorplanIO} onChange={setShowFloorplanIO} />
                </div>
              </div>
              <div>
                <div style={sectionTitleStyle}>{t("settings:editor.reCell")}</div>
                <SheetRConfigPanel compact />
                <div style={{ height: 8 }} />
                <CapDensityConfigPanel compact />
              </div>
            </>
          )}

          {tab === "hotkeys" && <HotkeysTab />}
          {tab === "project" && <ProjectTab />}
          {tab === "sidecar" && <SidecarTab />}
          {tab === "import-export" && <ImportExportTab />}
          {tab === "about" && <AboutTab />}
        </div>
      </div>
    </div>
  );
}
