/**
 * AnalogNetlistPage — CDL/Spectre netlist viewer for analog devices.
 *
 * Schematic-first workspace with contextual tools for the source and graph.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { NetGraphView } from "../components/netlist/NetGraphView";
import { SchematicViewPanel } from "../components/netlist/SchematicViewPanel";
import { RnlSchematicPanel } from "../components/netlist/RnlSchematicPanel";
import N2NComparePanel from "../components/netlist/LVSComparePanel";
import {
  exportRnl,
  readRnl,
  saveRnl,
  type RnlFormat,
  type RnlState,
} from "../api/rnl";
import { ApiError } from "../api/client";
import type { FloorplanRegion, SpiceConfig, SpiceDialect } from "shared";
import { AppShell } from "../components/shell/AppShell";
import { StatusBar } from "../components/shell/StatusBar";
import { SubBar } from "../components/shell/SubBar";
import { CodeViewer, type CodeViewerHandle } from "../components/code/CodeViewer";
import { EditableCodeViewer, type EditableCodeViewerHandle } from "../components/code/EditableCodeViewer";
import { TreeRow, TreeSep } from "../components/tree/TreeRow";
import { useDie } from "../api/dies";
import { useAnnotations } from "../api/annotations";
import { useAnnotationsWebSocket } from "../api/annotationsWebSocket";
import { usePreferences } from "../state/preferences";
import { useAuth } from "../state/auth";
import { useAnalogNetlistWorkspace, WORKSPACE_VIEWS, type WorkspaceView } from "../state/analogNetlistWorkspace";
import { DEFAULT_CAP_DENSITY } from "../lib/export/capacitorDefaults";
import { useSession } from "../state/session";
import {
  useAnalogNetlist,
  loadSpiceConfig,
  saveSpiceConfigToBackend,
  type AnalogNetlistGroup,
} from "../api/analogNetlist";
import { DEFAULT_MODEL_FILE } from "../lib/simulation/defaultModelFile";
import { DEFAULT_DIRECTIVES } from "../components/simulation/DirectiveEditor";
import { useModelFile, useDirectives, useModelSelection } from "../lib/simulation/useSpicePersistence";
import { useAssistantSession } from "../state/assistantSession";
import {
  buildOperatingPointDutContext,
  buildOperatingPointDutInventory,
  mergeOperatingPointSpiceConfig,
  resolveRegionScopeSelection,
} from "../lib/simulation/operatingPoint";
import { renameDeviceInstance, validateDeviceName } from "../api/dieWideAnalog";
import { setActiveProject, flushProjectDeviceNames } from "../state/analogDeviceNames";
import { loadClipper } from "../lib/extraction";
import { ANALOG_NETLIST_HOTKEYS, ANALOG_NETLIST_ALT_HOTKEYS, eventKey } from "../lib/hotkeys";
import { isAltGraph, isImeComposing, shouldIgnoreShortcut } from "../lib/keyboard";

import { Ic } from "../icons";
import { exportLayout, renderLayoutCsv } from "../lib/export/layoutExport";

type RightView = WorkspaceView | "lvs" | "rnl";
const VIEW_LABELS: Record<WorkspaceView, string> = { schematic: "Schematic", code: "Code", graph: "Graph" };

// ── Dialect selector ─────────────────────────────────────────────

const DIALECT_OPTIONS: { value: SpiceDialect; label: string }[] = [
  { value: "cdl", label: "CDL" },
  { value: "spectre", label: "Spectre" },
  { value: "hspice", label: "HSPICE" },
];

// ── Page entry ────────────────────────────────────────────────────

export function AnalogNetlistPage() {
  const [params] = useSearchParams();
  const userId = useAuth((s) => s.userId);
  const sessionDieId = useSession((s) => s.dieId);
  const setSessionDieId = useSession((s) => s.setDieId);
  const dieId = params.get("die") ?? sessionDieId ?? null;

  useEffect(() => {
    if (dieId && dieId !== sessionDieId) setSessionDieId(dieId);
  }, [dieId, sessionDieId, setSessionDieId]);

  if (!dieId) {
    return (
      <AppShell breadcrumb="Analog Netlist">
        <Centered>Open a die from the Library to view its analog netlist.</Centered>
      </AppShell>
    );
  }
  return <AnalogNetlist key={JSON.stringify([userId, dieId])} dieId={dieId} />;
}

// ── Inner page ────────────────────────────────────────────────────

function AnalogNetlist({ dieId }: { dieId: string }) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const assistantInstances = useMemo(
    () => (searchParams.get("assistantInstances") ?? "").split(",").map((name) => name.trim()).filter(Boolean),
    [searchParams],
  );
  const requestedAssistantView = searchParams.get("assistantView");
  const assistantView = requestedAssistantView === "graph" || requestedAssistantView === "schematic" || requestedAssistantView === "code"
    ? requestedAssistantView
    : null;
  const requestedTool = searchParams.get("view");
  const linkedToolView = requestedTool === "lvs" || requestedTool === "n2n"
    ? "lvs"
    : requestedTool === "rnl" ? "rnl" : null;
  const die = useDie(dieId).data;
  const annotationsQ = useAnnotations(dieId);
  useAnnotationsWebSocket(dieId);
  const annotations = annotationsQ.data;

  // Scope the per-project analog device name store to this die.
  useEffect(() => {
    setActiveProject(dieId);
    return () => {
      flushProjectDeviceNames();
    };
  }, [dieId]);

  // Dialect picker state
  const [dialect, setDialect] = useState<SpiceDialect>("spectre");
  // Resistor format: ohms (resolved value) vs sqRs (squares × sheetR)
  const [resistorFormat, setResistorFormat] = useState<"ohms" | "sqRs">("ohms");
  const [matchEnabled, setMatchEnabled] = useState(false);
  const [matchTolerance, setMatchTolerance] = useState(10);
  // Global supply net names
  const [vddNet, setVddNet] = useState("VDD");
  const [gndNet, setGndNet] = useState("GND");
  // Raw backend SpiceConfig, kept separate from the editable local config so
  // the OP layout context matches Spice Sim's generated netlist.
  const [backendSpiceConfig, setBackendSpiceConfig] = useState<SpiceConfig>({});

  // Module name: same convention as the Code page.
  const moduleName = useMemo(
    () => sanitizeModuleName(die?.name ?? dieId),
    [die?.name, dieId],
  );

  // Hierarchical netlist toggle (default on for schematic view)
  const [hierarchical, setHierarchical] = useState(true);

  // Reactive sheetR from preferences (set in Die Viewer → AnalogDiePanel → SheetRConfigPanel)
  const sheetRPrefs = usePreferences((s) => (s as any).sheetR ?? {});
  // Specific capacitance per unit area [fF/μm²] for capacitors.
  const capDensityPref = usePreferences(
    (s) => (s as any).capDensity ?? DEFAULT_CAP_DENSITY,
  );
  const analogOverrides = usePreferences((s) => (s as any).analogOverrides ?? {});
  const ngspiceMode = usePreferences((s) => s.ngspiceMode);
  const ngspicePath = usePreferences((s) => s.ngspicePath);

  const spiceConfig: SpiceConfig = useMemo(
    () => ({
      resistorFormat,
      vdd: vddNet, gnd: gndNet,
      sheetR_ohms: sheetRPrefs,
      capDensity_fF_um2: capDensityPref,
      matchTolerancePercent: matchEnabled ? matchTolerance : 0,
    }),
    [
      resistorFormat, vddNet, gndNet, sheetRPrefs, capDensityPref,
      matchEnabled, matchTolerance,
    ],
  );

  // ══ Ensure Clipper2 WASM is loaded for multi-finger MOS splitting ═
  useEffect(() => {
    loadClipper()
      .then(() => {/* Clipper2 loaded */})
      .catch((e) => console.warn("[analog] Clipper2 load failed:", e));
  }, []);

  // ══ SpiceConfig persistence (load on mount, auto-save) ════════
  const lastConfigRef = useRef<SpiceConfig>({});

  // Load saved config on mount
  useEffect(() => {
    let cancelled = false;
    loadSpiceConfig(dieId).then((cfg) => {
      if (cancelled) return;
      setBackendSpiceConfig(cfg);
      lastConfigRef.current = cfg;
      if (cfg.vdd && cfg.vdd !== "VDD") setVddNet(cfg.vdd);
      if (cfg.gnd && cfg.gnd !== "GND") setGndNet(cfg.gnd);
      if (cfg.resistorFormat) setResistorFormat(cfg.resistorFormat);
      if (cfg.matchTolerancePercent != null) {
        setMatchEnabled(cfg.matchTolerancePercent > 0);
        if (cfg.matchTolerancePercent > 0) setMatchTolerance(cfg.matchTolerancePercent);
      }
      // Restore sheetR to preferences if saved in backend
      if (cfg.sheetR_ohms && Object.keys(cfg.sheetR_ohms).length > 0) {
        const prefs = usePreferences.getState() as any;
        const prefsSheetR = prefs.sheetR ?? {};
        // Only set values that aren't already in preferences
        let changed = false;
        for (const [k, v] of Object.entries(cfg.sheetR_ohms)) {
          if (prefsSheetR[k] == null) { prefsSheetR[k] = v; changed = true; }
        }
        if (changed) usePreferences.setState({ sheetR: prefsSheetR });
      }
      // The specific capacitance is a global preference; a die's own
      // config only seeds it while the preference still sits at the
      // default value.
      if (cfg.capDensity_fF_um2 != null) {
        const prefs = usePreferences.getState() as any;
        if ((prefs.capDensity ?? DEFAULT_CAP_DENSITY) === DEFAULT_CAP_DENSITY) {
          usePreferences.setState({ capDensity: cfg.capDensity_fF_um2 });
        }
      }
    });
    return () => {
      cancelled = true;
    };
  }, [dieId]);

  // Auto-save with 500ms debounce
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(async () => {
      const prefs = usePreferences.getState() as any;
      const merged: SpiceConfig = {
        ...lastConfigRef.current,
        vdd: vddNet,
        gnd: gndNet,
        resistorFormat,
        sheetR_ohms: { ...(prefs.sheetR ?? {}) },
        capDensity_fF_um2: prefs.capDensity ?? DEFAULT_CAP_DENSITY,
        matchTolerancePercent: matchEnabled ? matchTolerance : 0,
      };
      try {
        await saveSpiceConfigToBackend(dieId, merged);
        lastConfigRef.current = merged;
        if (!cancelled) setBackendSpiceConfig(merged);
      } catch {
        // Silent — user can re-save on next edit
      }
    }, 500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [vddNet, gndNet, resistorFormat, dieId, sheetRPrefs, capDensityPref]);

  const netlist = useAnalogNetlist(annotations, moduleName, dialect, spiceConfig, hierarchical, analogOverrides);

  // ── UI state ────────────────────────────────────────────────────
  const { workspace, updateWorkspace } = useAnalogNetlistWorkspace();
  const { split, leftView, collapseEquivalents } = workspace;
  const [temporaryView, setTemporaryView] = useState<RightView | null>(assistantView ?? linkedToolView);
  const rightView = temporaryView ?? workspace.rightView;
  const setRightView = useCallback((view: RightView, swapLeft?: WorkspaceView) => {
    if (view === "lvs" || view === "rnl") {
      setTemporaryView(view);
      return;
    }
    setTemporaryView(null);
    updateWorkspace(swapLeft ? { rightView: view, leftView: swapLeft } : { rightView: view });
  }, [updateWorkspace]);
  useEffect(() => {
    const linkedView = assistantView ?? linkedToolView;
    if (linkedView) setTemporaryView(linkedView);
  }, [assistantView, linkedToolView]);
  const isWorkspace = rightView !== "lvs" && rightView !== "rnl";
  const splitVisible = split && isWorkspace;
  const leftPaneView = leftView === rightView ? (rightView === "code" ? "schematic" : "code") : leftView;
  const codeVisible = rightView === "code" || (splitVisible && leftPaneView === "code");
  const schematicVisible = rightView === "schematic" || (splitVisible && leftPaneView === "schematic");
  const [searchOpen, setSearchOpen] = useState(false);
  const [generationOpen, setGenerationOpen] = useState(false);
  const settingsDialog = useRef<HTMLDialogElement>(null);
  const [selectedRegion, setSelectedRegion] = useState<string | null>(null);
  const viewerRef = useRef<CodeViewerHandle | null>(null);
  const editorRef = useRef<EditableCodeViewerHandle | null>(null);
  const [selectedLine, setSelectedLine] = useState<number | null>(null);
  const [selectedInstance, setSelectedInstance] = useState<string | null>(null);
  const [focusDevice, setFocusDevice] = useState<{ name: string }>();

  // ── DC operating-point context (parity with Spice Sim) ──────────
  // Use the same config merge, generated netlist, model/directive state
  // and scope naming as SpiceSimulationPage so Layout settings resolve the
  // same status for the same DUT block (full or floorplan subcircuit).
  const opMergedConfig = useMemo(
    () => mergeOperatingPointSpiceConfig(backendSpiceConfig, sheetRPrefs, capDensityPref),
    [backendSpiceConfig, sheetRPrefs, capDensityPref],
  );
  const opNetlistResult = useAnalogNetlist(
    annotations,
    moduleName,
    "spectre",
    opMergedConfig,
    true,
    analogOverrides,
  );
  const opFullNetlistSpectre = opNetlistResult.data?.source ?? "";
  const assistantSession = useAssistantSession((s) => s.byDieId[dieId]);
  const findings = useMemo(() => assistantSession?.result?.findings ?? [], [assistantSession]);
  const opInventory = useMemo(
    () => buildOperatingPointDutInventory({
      annotations,
      fullNetlistSpectre: opFullNetlistSpectre,
      mergedConfig: opMergedConfig,
      findings,
    }),
    [annotations, opFullNetlistSpectre, opMergedConfig, findings],
  );
  const dutParam = searchParams.get("dut");
  const regionScope = useMemo(
    () => resolveRegionScopeSelection({
      regions: annotations?.floorplanRegions,
      allSubcircuits: opInventory.allSubcircuits,
      selectedRegion,
      dutParam,
      moduleName,
    }),
    [annotations?.floorplanRegions, opInventory.allSubcircuits, selectedRegion, dutParam, moduleName],
  );
  useEffect(() => {
    if (regionScope.autoSelectRegionId && regionScope.autoSelectRegionId !== selectedRegion) {
      setSelectedRegion(regionScope.autoSelectRegionId);
    }
  }, [regionScope.autoSelectRegionId, selectedRegion]);
  const [customModels] = useModelFile(dieId, DEFAULT_MODEL_FILE);
  const { selection: modelSelection } = useModelSelection(dieId);
  const [directives] = useDirectives(dieId, regionScope.selectedSubcircuit, DEFAULT_DIRECTIVES);
  const opDutContext = useMemo(
    () => buildOperatingPointDutContext({
      dieId,
      moduleName,
      inventory: opInventory,
      selectedSubcircuit: regionScope.selectedSubcircuit,
      modelSelection,
      customModels,
      directives,
      backend: ngspiceMode,
      binPath: ngspicePath,
    }),
    [
      dieId, moduleName, opInventory, regionScope.selectedSubcircuit,
      modelSelection, customModels, directives, ngspiceMode, ngspicePath,
    ],
  );

  useEffect(() => {
    const toggleSettings = () => {
      const dialog = settingsDialog.current;
      if (dialog?.open) dialog.close();
      else dialog?.showModal();
    };
    const onKey = (event: KeyboardEvent) => {
      if (isImeComposing(event) || isAltGraph(event)) return;
      if (
        eventKey(event) === "," &&
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey
      ) {
        event.preventDefault();
        toggleSettings();
      }
    };
    window.addEventListener("toggle-settings", toggleSettings);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("toggle-settings", toggleSettings);
      window.removeEventListener("keydown", onKey);
    };
  }, []);
  const [copied, setCopied] = useState(false);

  // ── Tentative netlist editing (Code tab → Schematic link) ─────────
  // `manualNetlist` is null while the Code tab just mirrors the generated
  // netlist. Once the user edits it, it holds their hand-typed text, which
  // fully overrides the schematic (see `manualSource` on SchematicViewPanel)
  // so a tentative circuit can be sketched before real extraction exists.
  const [manualNetlist, setManualNetlist] = useState<string | null>(null);
  const [codeEditing, setCodeEditing] = useState(false);

  // ── RNL drawing (saved file + version history, written by the analog MCP) ──
  const [rnlText, setRnlText] = useState("");
  const [rnlGenerating, setRnlGenerating] = useState(false);
  const [rnlError, setRnlError] = useState<string | null>(null);
  const [rnlFormat, setRnlFormat] = useState<RnlFormat>("spice");
  const [rnlState, setRnlState] = useState<RnlState | null>(null);
  // The export endpoint refused because the drawing has edits; the panel
  // shows the warning and asks before replacing it.
  const [rnlNotice, setRnlNotice] = useState<string | null>(null);
  const [rnlOverwritePending, setRnlOverwritePending] = useState(false);
  const rnlPendingExport = useRef<{
    project: unknown;
    format: RnlFormat;
  } | null>(null);
  // The analog-canvas project the drawing was generated from, so the RNL tab
  // can regenerate it (or switch the dialect) without returning to the
  // schematic view.
  const lastRnlProject = useRef<{ key: string; project: unknown } | null>(null);
  const rnlLoadedFor = useRef<string | null>(null);

  const handleRnlState = useCallback((next: RnlState) => {
    setRnlState(next);
    setRnlFormat(next.format);
  }, []);

  const loadRnl = useCallback(async () => {
    setRnlGenerating(true);
    setRnlError(null);
    try {
      const saved = await readRnl(dieId, moduleName);
      setRnlText(saved.text);
      handleRnlState(saved.state);
    } catch (error) {
      // No saved export yet is an empty tab, not an error.
      if ((error as { status?: number }).status === 404) {
        setRnlText("");
        setRnlState(null);
      } else {
        setRnlError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      setRnlGenerating(false);
    }
  }, [dieId, handleRnlState, moduleName]);

  const generateRnl = useCallback(
    async (
      project: unknown,
      dialect: RnlFormat = rnlFormat,
      options: { confirmOverwrite?: boolean } = {},
    ) => {
      lastRnlProject.current = { key: `${dieId}:${moduleName}`, project };
      setTemporaryView("rnl");
      setRnlGenerating(true);
      setRnlError(null);
      if (!options.confirmOverwrite) {
        setRnlNotice(null);
        setRnlOverwritePending(false);
        rnlPendingExport.current = null;
      }
      try {
        const result = await exportRnl(dieId, project, moduleName, dialect, {
          sourceHash: netlist.data?.circuitHash ?? null,
          confirmOverwrite: options.confirmOverwrite,
        });
        setRnlText(result.text);
        handleRnlState(result.state);
        setRnlNotice(null);
        setRnlOverwritePending(false);
        rnlPendingExport.current = null;
        rnlLoadedFor.current = `${dieId}:${moduleName}`;
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) {
          const body = error.body as
            | { code?: string; state?: RnlState }
            | null;
          if (body?.state) handleRnlState(body.state);
          if (body?.code === "agent-edits") {
            rnlPendingExport.current = { project, format: dialect };
            setRnlOverwritePending(true);
            setRnlNotice(error.message);
            return;
          }
        }
        setRnlError(error instanceof Error ? error.message : String(error));
      } finally {
        setRnlGenerating(false);
      }
    },
    [dieId, handleRnlState, moduleName, netlist.data?.circuitHash, rnlFormat],
  );

  const confirmRnlOverwrite = useCallback(() => {
    const pending = rnlPendingExport.current;
    if (!pending) return;
    rnlPendingExport.current = null;
    void generateRnl(pending.project, pending.format, {
      confirmOverwrite: true,
    });
  }, [generateRnl]);

  const cancelRnlOverwrite = useCallback(() => {
    rnlPendingExport.current = null;
    setRnlOverwritePending(false);
    setRnlNotice(null);
    setRnlError(null);
  }, []);

  const changeRnlFormat = useCallback(
    (dialect: RnlFormat) => {
      if (dialect === rnlFormat) return;
      setRnlFormat(dialect);
      const saved = lastRnlProject.current;
      if (saved && saved.key === `${dieId}:${moduleName}`)
        void generateRnl(saved.project, dialect);
    },
    [dieId, generateRnl, moduleName, rnlFormat],
  );

  const regenerateRnl = useCallback(() => {
    const saved = lastRnlProject.current;
    if (saved && saved.key === `${dieId}:${moduleName}`)
      void generateRnl(saved.project, rnlFormat);
  }, [dieId, generateRnl, moduleName, rnlFormat]);

  const handleRnlRestored = useCallback(
    (nextText: string, next: RnlState) => {
      setRnlText(nextText);
      handleRnlState(next);
      setRnlError(null);
      setRnlNotice(null);
      setRnlOverwritePending(false);
    },
    [handleRnlState],
  );

  useEffect(() => {
    if (rightView !== "rnl") return;
    const key = `${dieId}:${moduleName}`;
    if (rnlLoadedFor.current === key) return;
    rnlLoadedFor.current = key;
    void loadRnl();
  }, [rightView, dieId, moduleName, loadRnl]);

  const saveRnlText = useCallback(
    async (text: string) => {
      const result = await saveRnl(
        dieId,
        moduleName,
        text,
        "saved in the RNL tab",
      );
      setRnlText(result.text);
      handleRnlState(result.state);
      return result;
    },
    [dieId, handleRnlState, moduleName],
  );
  const editorSource = manualNetlist ?? netlist.data?.source ?? "";
  const assistantFragment = useMemo(
    () => assistantInstances.length > 0 && netlist.data?.source
      ? extractAssistantFragment(netlist.data.source, assistantInstances)
      : null,
    [netlist.data?.source, assistantInstances],
  );

  useEffect(() => {
    if (assistantInstances.length > 0) setSelectedInstance(assistantInstances[0]);
  }, [assistantInstances]);

  const clearAssistantFragment = useCallback(() => {
    const next = new URLSearchParams(searchParams);
    next.delete("assistantView");
    next.delete("assistantInstances");
    setSearchParams(next);
  }, [searchParams, setSearchParams]);

  // Reset the "Copied!" flash.
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1100);
    return () => clearTimeout(t);
  }, [copied]);

  // ── Keyboard: analog netlist workflow shortcuts ──────────────────
  //   G       — toggle Code / Graph / Schematic view
  //   H       — toggle hierarchical netlist
  //   R       — toggle resistor format (Ω / sq·Rs)
  //   M       — toggle device geometry matching
  //   Alt+1   — Code view
  //   Alt+2   — Graph view
  //   Alt+3   — Schematic view
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (shouldIgnoreShortcut(e)) return;
      if (e.metaKey || e.ctrlKey) return;
      const key = eventKey(e);

      // Alt+1/2/3 view switch
      if (e.altKey) {
        const altAction = ANALOG_NETLIST_ALT_HOTKEYS[key];
        if (altAction) {
          e.preventDefault();
          const views: Record<string, RightView> = {
            viewCode: "code",
            viewGraph: "graph",
            viewSchematic: "schematic",
            viewLvs: "lvs",
            viewRnl: "rnl",
          };
          setRightView(views[altAction] ?? "schematic");
          return;
        }
        return; // unbound Alt combos belong to the browser
      }

      const action = ANALOG_NETLIST_HOTKEYS[key];
      switch (action) {
        case "toggleGraph":
          e.preventDefault();
          setRightView(rightView === "code" ? "graph" : rightView === "graph" ? "schematic" : "code");
          break;
        case "viewCode":
          e.preventDefault();
          setRightView("code");
          break;
        case "viewGraph":
          e.preventDefault();
          setRightView("graph");
          break;
        case "viewSchematic":
          e.preventDefault();
          setRightView("schematic");
          break;
        case "viewLvs":
          e.preventDefault();
          setRightView("lvs");
          break;
        case "toggleHierarchy":
          if (!codeVisible) break;
          e.preventDefault();
          setHierarchical((v) => !v);
          break;
        case "toggleResFormat":
          if (!codeVisible) break;
          e.preventDefault();
          setResistorFormat((v) => (v === "ohms" ? "sqRs" : "ohms"));
          break;
        case "toggleMatch":
          if (!codeVisible) break;
          e.preventDefault();
          setMatchEnabled((v) => !v);
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [codeVisible, rightView, setRightView]);

  const goToLine = useCallback((line: number, focusEditor = true) => {
    setSelectedLine(line);
    viewerRef.current?.goToLine(line);
    editorRef.current?.goToLine(line, focusEditor);
  }, []);

  // Click a device instance → navigate to die viewer and frame it
  const onSelectDevice = useCallback(
    (instanceName: string, cellId: string, line: number) => {
      setSelectedLine(line);
      viewerRef.current?.goToLine(line);
      // Use URL query params — always survives navigation
      navigate(
        `/die/${encodeURIComponent(dieId)}?focusCell=${encodeURIComponent(cellId)}&focusDevice=${encodeURIComponent(instanceName)}`,
      );
    },
    [dieId, navigate],
  );

  const onSelectInstance = useCallback((instanceName: string | null) => {
    setSelectedInstance(instanceName);
    setFocusDevice(instanceName ? { name: instanceName } : undefined);
  }, []);

  const displayedSource = codeEditing ? editorSource : assistantFragment ?? editorSource;
  const instanceAtLine = useMemo(() => displayedSource.split(/\r?\n/).map(line =>
    /^\s*([QMRCLDVIXJ][^\s(]*)(?:\s|\()/i.exec(line)?.[1]), [displayedSource]);
  const searchOutline = useMemo<AnalogNetlistGroup[]>(() => {
    const outline = netlist.data?.outline ?? [];
    if (manualNetlist === null && !assistantFragment) return outline;
    const records = new Map(outline.flatMap(group => group.leaves.map(leaf => [leaf.label, leaf] as const)));
    const leaves = instanceAtLine.flatMap((label, index) => {
      if (!label) return [];
      const leaf = records.get(label);
      return leaf && manualNetlist === null ? [{ ...leaf, line: index + 1 }] : [{
        id: `source:${index + 1}`, label, meta: "", line: index + 1, deviceKind: "unknown", cellId: "",
      }];
    });
    return [{ kind: "unknown", title: "Source devices", leaves }];
  }, [netlist.data?.outline, manualNetlist, assistantFragment, instanceAtLine]);
  const onSelectCodeLine = (line: number) => {
    setSelectedLine(line);
    const device = instanceAtLine[line - 1];
    if (device) onSelectInstance(device);
  };
  const onSelectSchematicDevice = (names: string[]) => {
    const current = selectedLine == null ? undefined : instanceAtLine[selectedLine - 1];
    const matches = new Set(names);
    const line = selectedLine && current && matches.has(current)
      ? selectedLine
      : instanceAtLine.findIndex(name => name !== undefined && matches.has(name)) + 1;
    setSelectedInstance(line ? instanceAtLine[line - 1] ?? names[0] : names[0]);
    setFocusDevice(undefined);
    if (codeVisible && line > 0) goToLine(line, false);
  };

  const onCopy = useCallback(async () => {
    if (!displayedSource) return;
    try {
      await navigator.clipboard.writeText(displayedSource);
      setCopied(true);
    } catch {
      // Fall through silently.
    }
  }, [displayedSource]);

  const onDownload = useCallback(() => {
    if (!displayedSource) return;
    const ext = dialect === "cdl" ? "cdl" : dialect === "spectre" ? "scs" : "sp";
    const blob = new Blob([displayedSource], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${moduleName}.${ext}`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, [displayedSource, moduleName, dialect]);

  const onDownloadLayout = useCallback(() => {
    if (!annotations) return;
    const umPerPx = annotations.umPerPx ?? 1.0;
    const entries = exportLayout(annotations, umPerPx);
    const csv = renderLayoutCsv(entries);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${moduleName}_placement.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, [annotations, moduleName]);

  // ── Status bar items ────────────────────────────────────────────

  const statusItems = useMemo(() => {
    if (!netlist.data) {
      return [die?.name ?? dieId, netlist.loading ? "generating…" : "—"];
    }
    const { totalDevices, byKind, totalCells, totalNets, unconnectedCount } = netlist.data;
    const kindSummary = Object.entries(byKind)
      .map(([k, n]) => `${n}×${k}`)
      .join(" · ");
    const parts = [
      die?.name ?? dieId,
      `${totalDevices} device${totalDevices === 1 ? "" : "s"}`,
      kindSummary,
    ];
    if (totalCells > 0 || totalNets > 0) {
      parts.push(`${totalCells}c ${totalNets}n`);
    }
    if (unconnectedCount > 0) {
      parts.push(`${unconnectedCount} unconn`);
    }
    if (codeVisible) parts.push(selectedLine ? `L${selectedLine}` : "—", dialect.toUpperCase());
    return parts;
  }, [netlist.data, netlist.loading, die?.name, dieId, selectedLine, dialect, codeVisible]);

  // ── Warning count for the header chip ───────────────────────────
  const warnCount = netlist.data?.warnings.length ?? 0;
  const renderWorkspace = (view: WorkspaceView) => {
    if (view === "schematic" && annotations) {
      return <SchematicViewPanel
        annotations={annotations}
        moduleName={moduleName}
        hierarchical
        compact
        collapseEquivalents={collapseEquivalents}
        onCollapseEquivalentsChange={checked => updateWorkspace({ collapseEquivalents: checked })}
        focusDevice={focusDevice}
        onDeviceSelect={onSelectSchematicDevice}
        spiceConfig={spiceConfig}
        floorplanRegions={annotations.floorplanRegions}
        selectedRegion={regionScope.selectedRegion}
        onSelectRegion={setSelectedRegion}
        selectedDeviceNames={assistantInstances}
        manualSource={manualNetlist}
        operatingPointContext={opDutContext.context}
        onRnlExport={project => generateRnl(project)}
      />;
    }
    if (view === "graph" && annotations && netlist.data) {
      return <NetGraphView
        annotations={annotations}
        vddNet={vddNet}
        gndNet={gndNet}
        highlightDevice={selectedInstance}
        highlightDevices={assistantInstances}
        onCanvasTap={() => onSelectInstance(null)}
        onDeviceClick={(name, cellId) => {
          navigate(`/die/${encodeURIComponent(dieId)}?focusCell=${encodeURIComponent(cellId)}&focusDevice=${encodeURIComponent(name)}`);
        }}
      />;
    }
    if (view === "code" && netlist.data) {
      return <>
        {codeEditing ? (
          <EditableCodeViewer ref={editorRef} value={editorSource} onChange={setManualNetlist}
            selectedLine={selectedLine ?? undefined} onSelectLine={onSelectCodeLine}
            placeholder="Type device lines (M1 d g s b nmos l=... w=..., R1 a b 1k, ...) to preview in Schematic." />
        ) : (
          <CodeViewer ref={viewerRef} source={assistantFragment ?? editorSource} markers={[]}
            selectedLine={selectedLine ?? undefined} onSelectLine={onSelectCodeLine} />
        )}
        {warnCount > 0 && <ProblemsTable warnings={netlist.data.warnings} onJump={goToLine} />}
      </>;
    }
    return <ViewerPlaceholder loading={netlist.loading} annotationsLoading={annotationsQ.isLoading} />;
  };
  const showSearch = searchOpen && isWorkspace;

  return (
    <AppShell
      breadcrumb={die?.name ?? "Analog Netlist"}
      meta={netlist.data ? `analog · ${netlist.data.fileName}` : "analog"}
    >
      <SubBar
        right={
          <>
            {assistantInstances.length > 0 && (
              <button type="button" className="chip" onClick={clearAssistantFragment} title="Return to the full netlist and clear the temporary assistant fragment">
                AI fragment · {assistantInstances.length} device{assistantInstances.length === 1 ? "" : "s"} · clear
              </button>
            )}
            {warnCount > 0 && (
              <span
                className="chip warn"
                title={netlist.data?.warnings.join("\n")}
              >
                {Ic.warn}
                <span style={{ marginLeft: 4 }}>
                  {warnCount} {warnCount === 1 ? "warning" : "warnings"}
                </span>
              </span>
            )}
            {manualNetlist !== null && (
              <button
                type="button"
                className="chip"
                onClick={() => setManualNetlist(null)}
                title="Discard your edits and go back to the generated netlist"
                style={{ color: "var(--accent)", fontWeight: 600 }}
              >
                ✎ tentative netlist · revert
              </button>
            )}
            {codeVisible && <div className="row" style={{ gap: 4 }}>
              <button type="button" className={`btn sm${codeEditing ? " on" : ""}`} onClick={() => setCodeEditing(v => !v)}>
                {codeEditing ? "Done editing" : "Edit"}
              </button>
              <button type="button" className="btn sm" onClick={onCopy} disabled={!netlist.data}>
                {copied ? "Copied" : "Copy"}
              </button>
              <button type="button" className="btn sm" onClick={onDownload} disabled={!netlist.data}>Download</button>
              <button type="button" className="btn sm" aria-expanded={generationOpen} onClick={() => setGenerationOpen(v => !v)}>
                Netlist generation
              </button>
            </div>}
          </>
        }
      >
        {WORKSPACE_VIEWS.map(view => (
          <button key={view} type="button" className={`btn sm${rightView === view ? " on" : ""}`}
            aria-pressed={rightView === view} onClick={() => {
              setRightView(view, splitVisible && view === leftPaneView ? rightView : undefined);
            }}>
            {VIEW_LABELS[view]}
          </button>
        ))}
        {isWorkspace && <button type="button" className={`btn sm${splitVisible ? " on" : ""}`}
          aria-pressed={splitVisible} onClick={() => updateWorkspace({ split: !split })}>
          {splitVisible ? "Single view" : "Split view"}
        </button>}
        <select aria-label="Netlist tools" value={rightView === "lvs" || rightView === "rnl" ? rightView : ""}
          onChange={event => {
            const tool = event.target.value;
            if (tool === "lvs" || tool === "rnl") setRightView(tool);
            else if (tool === "placement") {
              onDownloadLayout();
              event.target.value = rightView === "lvs" || rightView === "rnl" ? rightView : "";
            }
          }}>
          <option value="" disabled>Tools</option>
          <option value="lvs">N2N — Netlist-to-Netlist</option>
          <option value="rnl">RNL</option>
          <option value="placement" disabled={!annotations}>Download placement CSV</option>
        </select>
        {isWorkspace && (
          <button type="button" className={`btn sm${searchOpen ? " on" : ""}`} aria-expanded={searchOpen}
            onClick={() => setSearchOpen(open => !open)}>{schematicVisible ? "Find device or block" : "Find device"}</button>
        )}
      </SubBar>

      {codeVisible && generationOpen && (
        <div className="row" style={{ gap: 14, rowGap: 6, flexWrap: "wrap", alignItems: "center", padding: "8px 12px", borderBottom: "1px solid var(--l2)" }}>
          <label>Dialect{" "}
            <select value={dialect} onChange={event => setDialect(event.target.value as SpiceDialect)}>
              {DIALECT_OPTIONS.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
            </select>
          </label>
          <label><input type="checkbox" checked={hierarchical} onChange={event => setHierarchical(event.target.checked)} /> Generate .SUBCKT per region</label>
          <label>Resistors{" "}
            <select value={resistorFormat} onChange={event => setResistorFormat(event.target.value as "ohms" | "sqRs")}>
              <option value="ohms">Ohms</option>
              <option value="sqRs">Squares × sheet resistance</option>
            </select>
          </label>
          <label><input type="checkbox" checked={matchEnabled} onChange={event => setMatchEnabled(event.target.checked)} /> Average similar devices</label>
          {matchEnabled && <label>Tolerance{" "}
            <input type="number" min={1} max={25} value={matchTolerance}
              onChange={event => setMatchTolerance(Math.max(1, Math.min(25, event.target.valueAsNumber || 1)))} /> %
          </label>}
        </div>
      )}

      <dialog ref={settingsDialog} aria-labelledby="analog-project-settings-title"
        style={{ color: "var(--ink)", background: "var(--card)", border: "1px solid var(--l2)", borderRadius: 8, minWidth: 280 }}>
        <form method="dialog" style={{ display: "grid", gap: 12 }}>
          <strong id="analog-project-settings-title">Project settings · Analog netlist</strong>
          <label>Supply net <input value={vddNet} onChange={event => setVddNet(event.target.value)} /></label>
          <label>Ground net <input value={gndNet} onChange={event => setGndNet(event.target.value)} /></label>
          <button type="submit" className="btn">Done</button>
        </form>
      </dialog>

      <main
        style={{
          flex: "1 1 auto",
          minHeight: 0,
          display: "grid",
          gridTemplateColumns: `${showSearch ? "clamp(160px, 20vw, 260px)" : "0px"} ${splitVisible ? "minmax(0, 1fr) " : ""}minmax(0, 1fr)`,
        }}
      >
        {/* ── Left panel: device instances ───────────────────── */}
        {showSearch && (
          <aside
            style={{
              borderRight: "1px solid var(--l2)",
              background: "var(--card)",
              minHeight: 0,
              overflow: "hidden",
              gridColumn: 1,
            }}
          >
            {netlist.data ? (
              <InstanceOutline
                outline={searchOutline}
                selectedLine={selectedLine ?? undefined}
                onGoToLine={goToLine}
                onSelectDevice={onSelectDevice}
                onSelectInstance={onSelectInstance}
                blocks={schematicVisible && !manualNetlist && !assistantInstances.length ? annotations?.floorplanRegions : undefined}
                onOpenBlock={id => { setSelectedRegion(id); setFocusDevice(undefined); }}
              />
            ) : (
              <OutlinePlaceholder loading={netlist.loading} />
            )}
          </aside>
        )}

        {splitVisible && <section aria-label="Left view"
          style={{ display: "flex", flexDirection: "column", minHeight: 0, minWidth: 0, overflow: "hidden", borderRight: "1px solid var(--l2)", gridColumn: 2 }}>
          <label className="row" style={{ gap: 6, alignItems: "center", padding: "5px 8px", borderBottom: "1px solid var(--l2)" }}>
            Left view
            <select aria-label="Left view" value={leftPaneView} onChange={event => {
              const next = event.target.value as WorkspaceView;
              if (next === rightView) setRightView(leftPaneView, next);
              else updateWorkspace({ leftView: next });
            }}>
              {WORKSPACE_VIEWS.map(view => <option key={view} value={view}>{VIEW_LABELS[view]}</option>)}
            </select>
          </label>
          <div style={{ flex: "1 1 auto", minHeight: 0, display: "flex", flexDirection: "column" }}>{renderWorkspace(leftPaneView)}</div>
        </section>}

        <section
          aria-label={splitVisible ? "Right view" : undefined}
          style={{
            display: "flex",
            flexDirection: "column",
            minHeight: 0,
            background: "var(--card)",
            minWidth: 0,
            overflow: "hidden",
            gridColumn: splitVisible ? 3 : 2,
          }}
        >
          {rightView === "rnl" ? (
            <RnlSchematicPanel
              dieId={dieId}
              moduleName={moduleName}
              text={rnlText}
              generating={rnlGenerating}
              error={rnlError}
              format={rnlFormat}
              canExport={
                lastRnlProject.current?.key === `${dieId}:${moduleName}`
              }
              state={rnlState}
              sourceHash={netlist.data?.circuitHash ?? null}
              notice={rnlNotice}
              pendingOverwrite={rnlOverwritePending}
              onFormatChange={changeRnlFormat}
              onTextChange={setRnlText}
              onSave={saveRnlText}
              onReload={loadRnl}
              onOpenSchematic={() => setRightView("schematic")}
              onStateChange={handleRnlState}
              onRestored={handleRnlRestored}
              onConfirmOverwrite={confirmRnlOverwrite}
              onCancelOverwrite={cancelRnlOverwrite}
              onRegenerate={
                lastRnlProject.current?.key === `${dieId}:${moduleName}`
                  ? regenerateRnl
                  : undefined
              }
            />
          ) : rightView === "lvs" ? (
            <N2NComparePanel
              dieId={dieId}
              layoutNetlist={netlist.data?.source ?? null}
              dialect={dialect}
              moduleName={moduleName}
              deviceToHighlight={selectedInstance}
            />
          ) : renderWorkspace(rightView)}
        </section>
      </main>

      <StatusBar items={statusItems} />
    </AppShell>
  );
}

// ── Instance Outline (left panel) ─────────────────────────────────

function InstanceOutline({
  outline,
  selectedLine,
  onGoToLine,
  onSelectDevice,
  onSelectInstance,
  blocks,
  onOpenBlock,
}: {
  outline: import("../api/analogNetlist").AnalogNetlistGroup[];
  selectedLine?: number;
  onGoToLine: (line: number) => void;
  onSelectDevice: (instanceName: string, cellId: string, line: number) => void;
  onSelectInstance: (instanceName: string | null) => void;
  blocks?: FloorplanRegion[];
  onOpenBlock: (id: string) => void;
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [renamingLeaf, setRenamingLeaf] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [renameErr, setRenameErr] = useState("");
  const [query, setQuery] = useState("");
  const search = query.trim().toLowerCase();
  const groups = search
    ? outline.map(group => ({ ...group, leaves: group.leaves.filter(leaf => leaf.label.toLowerCase().includes(search)) }))
        .filter(group => group.leaves.length > 0)
    : outline;
  const matchingBlocks = (blocks ?? []).filter(block => (block.name || block.id).toLowerCase().includes(search));

  const commitRename = useCallback((leafUuid: string, oldName: string, newName: string) => {
    const s = newName.trim();
    if (!s || s === oldName) { setRenamingLeaf(null); setRenameErr(""); return; }

    const validationErr = validateDeviceName(leafUuid, s);
    if (validationErr) { setRenameErr(validationErr); return; }

    renameDeviceInstance(leafUuid, s);
    setRenamingLeaf(null);
    setRenameErr("");
  }, []);
  const toggle = (kind: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(kind)) next.delete(kind);
      else next.add(kind);
      return next;
    });
  };

  // Selected leaf = deepest leaf whose `line <= selectedLine`.
  let selectedLeafId: string | null = null;
  if (selectedLine != null) {
    let bestLine = -1;
    for (const g of outline) {
      for (const leaf of g.leaves) {
        if (leaf.line <= selectedLine && leaf.line > bestLine) {
          bestLine = leaf.line;
          selectedLeafId = leaf.id;
        }
      }
    }
  }

  // Color swatches per device kind
  const kindSwatch: Record<string, string> = {
    mos: "#6dd679",
    bjt_npn: "#82d6a6",
    bjt_pnp: "#f5d68a",
    jfet_n: "#68c4d4",
    jfet_p: "#68c4d4",
    resistor: "#e36854",
    capacitor: "#d4a06a",
    diode: "#c87dc8",
    zener: "#c87dc8",
    schottky: "#c87dc8",
    inductor: "#6aadc8",
    unknown: "#999",
  };

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        background: "var(--card)",
      }}
    >
      <div className="ph">
        <input type="search" autoFocus aria-label="Filter devices and blocks" placeholder="Filter by name…"
          value={query} onChange={event => setQuery(event.target.value)} style={{ width: "100%", minWidth: 0 }} />
      </div>
      <div style={{ flex: 1, overflow: "auto" }} onClick={() => onSelectInstance(null)}>
        {matchingBlocks.length > 0 && <div style={{ padding: 6 }}>
          <strong>Blocks</strong>
          {matchingBlocks.map(block => (
            <button type="button" className="btn sm" style={{ display: "block", marginTop: 3, maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} key={block.id}
              title={block.name || block.id}
              onClick={event => { event.stopPropagation(); onOpenBlock(block.id); }}>{block.name || block.id}</button>
          ))}
        </div>}
        {groups.length === 0 ? (
          <div
            style={{
              padding: "16px",
              fontSize: 11,
              color: "var(--ink3)",
              textAlign: "center",
            }}
          >
            {search ? "No matching devices" : "No analog devices found"}
          </div>
        ) : (
          groups.map((g, gi) => {
            const isCollapsed = !search && collapsed.has(g.kind);
            return (
              <div key={g.kind}>
                {gi > 0 && <TreeSep />}
                <TreeRow
                  expand={isCollapsed ? "closed" : "open"}
                  label={g.title}
                  meta={String(g.leaves.length)}
                  onToggleExpand={() => toggle(g.kind)}
                  onSelect={() => toggle(g.kind)}
                />
                {!isCollapsed &&
                  g.leaves.map((leaf) => {
                    const isRenaming = renamingLeaf === leaf.id;
                    return (
                      <div key={leaf.id}>
                        {isRenaming ? (
                          <div style={{ display: "flex", flexDirection: "column", padding: "2px 12px 2px 32px", gap: 2 }}>
                            <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                              <input
                                type="text"
                                value={renameDraft}
                                onChange={(e: any) => { setRenameDraft(e.target.value); setRenameErr(""); }}
                                onKeyDown={(e: any) => {
                                  if (e.key === "Enter" && leaf.instanceId) commitRename(leaf.instanceId, leaf.label, renameDraft);
                                  if (e.key === "Escape") { setRenamingLeaf(null); setRenameErr(""); }
                                }}
                                autoFocus
                                style={{
                                  flex: 1, height: 20, fontSize: 10, fontFamily: "var(--mono)",
                                  background: "var(--bg1)", border: "1px solid var(--accent)",
                                  borderRadius: 3, color: "var(--ink0)", padding: "0 4px",
                                }}
                              />
                              {leaf.instanceId && (
                                <span onClick={() => commitRename(leaf.instanceId as string, leaf.label, renameDraft)} style={{ cursor: "pointer", fontSize: 11, color: "var(--accent)" }}>✓</span>
                              )}
                              <span onClick={() => { setRenamingLeaf(null); setRenameErr(""); }} style={{ cursor: "pointer", fontSize: 11, color: "var(--ink3)" }}>✕</span>
                            </div>
                            {renameErr && <div style={{ fontSize: 9, color: "var(--err)" }}>{renameErr}</div>}
                          </div>
                        ) : (
                          <div style={{ display: "flex", alignItems: "center" }}>
                            <div style={{ flex: 1 }}>
                              <TreeRow
                                depth={1}
                                swatch={kindSwatch[leaf.deviceKind] ?? "#666"}
                                label={leaf.label}
                                meta={leaf.meta}
                                monoLabel
                                selected={selectedLeafId === leaf.id}
                                onSelect={() => { onGoToLine(leaf.line); onSelectInstance(leaf.label); }}
                                onDoubleClick={leaf.cellId ? () => onSelectDevice(leaf.label, leaf.cellId, leaf.line) : undefined}
                              />
                            </div>
                            {leaf.instanceId && (
                              <span
                                onClick={() => { setRenamingLeaf(leaf.id); setRenameDraft(leaf.label); setRenameErr(""); }}
                                style={{ cursor: "pointer", fontSize: 9, color: "var(--ink3, #666)", padding: "0 6px" }}
                                title="Rename"
                              >✎</span>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

// ── Warnings table ────────────────────────────────────────────────

const WARNINGS_OPEN_KEY = "analog.warningsOpen";

function ProblemsTable({
  warnings,
  onJump,
}: {
  warnings: string[];
  onJump: (line: number) => void;
}) {
  const [open, setOpen] = useState<boolean>(() => {
    try {
      const v = localStorage.getItem(WARNINGS_OPEN_KEY);
      return v === null ? true : v === "1";
    } catch {
      return true;
    }
  });
  const toggle = () => setOpen((v) => {
    const next = !v;
    try {
      localStorage.setItem(WARNINGS_OPEN_KEY, next ? "1" : "0");
    } catch {
      /* storage unavailable */
    }
    return next;
  });
  return (
    <div
      style={{
        borderTop: "2px solid var(--l2)",
        background: "var(--panel)",
        flex: "0 0 auto",
        maxHeight: 320,
        display: "flex",
        flexDirection: "column",
      }}
    >
      <div className="ph" style={{ cursor: "pointer" }} onClick={toggle}>
        <span className="u" style={{ color: "var(--warn)", fontSize: 10, display: "flex", alignItems: "center", gap: 4 }}>
          {Ic.chev}
          {warnings.length} {warnings.length === 1 ? "warning" : "warnings"}
        </span>
      </div>
      {open && (
        <div style={{ flex: 1, overflow: "auto", padding: "4px 10px", fontSize: 11 }}>
          {warnings.map((w, i) => (
            <div
              key={i}
              style={{
                padding: "3px 0",
                color: "var(--ink2)",
                borderBottom: "1px solid var(--l1)",
                lineHeight: 1.4,
              }}
            >
              <span style={{ color: "var(--warn)", marginRight: 4 }}>⚠</span>
              {w}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Placeholders ──────────────────────────────────────────────────

function OutlinePlaceholder({ loading }: { loading: boolean }) {
  return (
    <div
      className="m"
      style={{
        padding: "20px 16px",
        color: "var(--ink3)",
        fontSize: 11,
        lineHeight: 1.5,
      }}
    >
      {loading ? "scanning devices…" : "no analog data"}
    </div>
  );
}

function ViewerPlaceholder({
  loading,
  annotationsLoading,
}: {
  loading: boolean;
  annotationsLoading: boolean;
}) {
  let msg = "";
  if (annotationsLoading) msg = "loading annotations…";
  else if (loading) msg = "generating netlist…";
  else msg = "no source";
  return (
    <div
      className="m"
      style={{
        flex: "1 1 auto",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "var(--card)",
        color: "var(--ink3)",
        fontSize: 12,
      }}
    >
      {msg}
    </div>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return (
    <div
      className="m"
      style={{
        flex: "1 1 auto",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        color: "var(--ink3)",
        fontSize: 12,
      }}
    >
      {children}
    </div>
  );
}

// ── Helpers ───────────────────────────────────────────────────────

function sanitizeModuleName(name: string): string {
  const s = name.replace(/[^A-Za-z0-9_]/g, "_").replace(/_+/g, "_").replace(/^_+|_+$/g, "");
  if (!s) return "die";
  return /^[0-9]/.test(s) ? `_${s}` : s;
}


/**
 * Preview-only source projection for an assistant finding. It retains header
 * directives and every flat instance line whose first token matches the
 * finding's extracted instance name; the persisted generated netlist is never
 * altered. The matching is intentionally exact to avoid accidental substring
 * matches such as M1 selecting M10.
 */
function extractAssistantFragment(source: string, instanceNames: string[]): string {
  const wanted = new Set(instanceNames);
  const lines = source.split(/\r?\n/);
  const header = lines.filter((line) => {
    const trimmed = line.trim().toLowerCase();
    return trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith(".title") || trimmed.startsWith("simulator");
  });
  const matched = lines.filter((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("*") || trimmed.startsWith("//") || trimmed.startsWith(".")) return false;
    return wanted.has(trimmed.split(/\s+/)[0]);
  });
  const missing = instanceNames.filter((name) => !matched.some((line) => line.trim().split(/\s+/)[0] === name));
  const note = [
    "* ── AI analysis: read-only subcircuit fragment ─────────────────",
    `* Selected instances: ${instanceNames.join(", ")}`,
    ...(missing.length > 0 ? [`* Not found in this generated dialect: ${missing.join(", ")}`] : []),
  ];
  return [...header.slice(0, 5), ...note, ...matched, "* ── end AI fragment ─────────────────────────────────────────"].join("\n");
}
