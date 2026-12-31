import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { NetlistSettingsPanel, type OperatingPointPanelProps } from "./NetlistSettingsPanel";
import type { OperatingPointLayoutResolution } from "../../lib/simulation/operatingPoint/layoutState";
import { translate } from "../../i18n";

function makeResolution(
  overrides: Partial<OperatingPointLayoutResolution> = {},
): OperatingPointLayoutResolution {
  return {
    status: "disabled",
    statusKey: "operatingPoint:status.disabled",
    reason: null,
    reasonKey: null,
    canApplyHints: false,
    snapshotFresh: false,
    staleReasons: [],
    configured: false,
    diagnostics: [],
    mappedCount: 0,
    totalCount: 0,
    running: false,
    ...overrides,
  };
}

function makeOperatingPoint(
  overrides: Partial<OperatingPointPanelProps> = {},
): OperatingPointPanelProps {
  return {
    enabled: false,
    setEnabled: () => {},
    voltageInfluence: "balanced",
    setVoltageInfluence: () => {},
    showNodeVoltages: false,
    setShowNodeVoltages: () => {},
    showOperatingRegions: false,
    setShowOperatingRegions: () => {},
    colorByOperatingRegion: false,
    setColorByOperatingRegion: () => {},
    resolution: makeResolution(),
    scopeLabel: "DUT: bandgap",
    runError: null,
    onRunOp: () => {},
    onCancelRun: () => {},
    onConfigure: () => {},
    ...overrides,
  };
}

function renderPanel(overrides: {
  layoutShape?: "legacy" | "analog" | "compact" | "wide" | "custom";
  maxDeviceRows?: number | null;
  rowLimitMode?: "soft" | "strict";
  separateIndependentGroups?: boolean;
  experimentalV4?: boolean;
  groupingPending?: boolean;
  operatingPoint?: Partial<OperatingPointPanelProps>;
} = {}) {
  return renderToStaticMarkup(
      <NetlistSettingsPanel
        open
        onClose={() => {}}
        layoutStrategy="BRANDES_KOEPF"
        setLayoutStrategy={() => {}}
        layoutDirection="DOWN"
        setLayoutDirection={() => {}}
        compactionLevel={2}
        setCompactionLevel={() => {}}
        layoutEngine="auto"
        setLayoutEngine={() => {}}
        layoutShape={overrides.layoutShape ?? "legacy"}
        setLayoutShape={() => {}}
        separateIndependentGroups={overrides.separateIndependentGroups ?? false}
        setSeparateIndependentGroups={() => {}}
        experimentalV4={overrides.experimentalV4 ?? false}
        setExperimentalV4={() => {}}
        groupingPending={overrides.groupingPending ?? false}
        rails="auto"
        setRails={() => {}}
        maxDeviceRows={overrides.maxDeviceRows ?? null}
        setMaxDeviceRows={() => {}}
        rowLimitMode={overrides.rowLimitMode ?? "soft"}
        setRowLimitMode={() => {}}
        operatingPoint={makeOperatingPoint(overrides.operatingPoint)}
        nodeNode={undefined}
        setNodeNode={() => {}}
        betweenLayers={undefined}
        setBetweenLayers={() => {}}
        edgeEdge={undefined}
        setEdgeEdge={() => {}}
        edgeNode={undefined}
        setEdgeNode={() => {}}
        favorStraightEdges={false}
        setFavorStraightEdges={() => {}}
        showIoPins
        setShowIoPins={() => {}}
        showMosBulk={false}
        setShowMosBulk={() => {}}
        showHierarchy
        setShowHierarchy={() => {}}
        showLegacyStatic={false}
        setShowLegacyStatic={() => {}}
        dragMode="surgical"
        setDragMode={() => {}}
      />,
    );
}

describe("NetlistSettingsPanel — operating-point and vertical placement groups", () => {
  test("renders independent Vertical placement and DC operating point groups in English", () => {
    const markup = renderPanel();
    expect(markup).toContain('data-testid="vertical-placement-section"');
    expect(markup).toContain('data-testid="operating-point-section"');
    expect(markup).toContain("Vertical placement");
    expect(markup).toContain("Maximum device rows");
    expect(markup).toContain("Prefer limit");
    expect(markup).toContain("Strict limit");
    expect(markup).toContain("DC operating point");
    expect(markup).toContain("Experimental");
    expect(markup).toContain("Use node voltages for placement");
    expect(markup).toContain("Configure in Spice Sim");
    expect(markup).toContain("Run .op");
    expect(markup).toContain("Show DC voltages on schematic");
    expect(markup).toContain("Voltage influence");
    // Disabled layout shows Disabled and no fallback banner.
    expect(markup).toContain(">Disabled<");
    expect(markup).not.toContain('data-testid="operating-point-fallback"');
    // Row options: Auto, 2..12, Custom.
    for (const value of ["auto", ...Array.from({ length: 11 }, (_, i) => String(i + 2)), "custom"]) {
      expect(markup).toContain(`<option value="${value}"`);
    }
  });

  test("Russian translations exist for every panel label and reason key", () => {
    const keys = [
      ["layout.verticalPlacement", "Вертикальное размещение"],
      ["layout.maxDeviceRows", "Максимум строк устройств"],
      ["layout.modeSoft", "Предпочтительный лимит"],
      ["layout.modeStrict", "Строгий лимит"],
      ["layout.opSection", "Рабочая точка DC"],
      ["layout.experimental", "Экспериментально"],
      ["layout.useOperatingPoint", "Использовать напряжения узлов для размещения"],
      ["layout.showNodeVoltages", "Показывать напряжения DC на схеме"],
      ["layout.configureInSpice", "Настроить в Spice Sim ↗"],
      ["layout.runOp", "Запустить .op"],
      ["layout.reasonModelsRequired", "Требуются модели устройств."],
      ["layout.reasonExcitationRequired", "Требуются условия DC."],
      ["layout.reasonOutdated", "Рабочая точка устарела."],
      ["layout.reasonSimulationFailed", "Моделирование завершилось ошибкой."],
      ["layout.reasonInsufficientMapping", "Недостаточное сопоставление узлов."],
      ["layout.reasonOtherBlock", "Рабочая точка относится к другому блоку."],
      ["layout.fallback", "Откат: {{reason}} Обычный Arrange по-прежнему доступен."],
      ["layout.voltageInfluence", "Влияние напряжения"],
      ["layout.influenceLow", "Низкое"],
      ["layout.influenceBalanced", "Сбалансированное"],
      ["layout.influenceHigh", "Высокое"],
    ] as const;
    for (const [key, expected] of keys) {
      expect(translate("ru", `operatingPoint:${key}`), key).toBe(expected);
    }
    for (const status of ["disabled", "notConfigured", "readyToRun", "running", "valid", "partial", "stale", "failed", "unavailable"]) {
      expect(translate("ru", `operatingPoint:status.${status}`), status).not.toBe(`operatingPoint:status.${status}`);
    }
    expect(translate("ru", "operatingPoint:layout.fallback", { reason: "x" })).toBe(
      "Откат: x Обычный Arrange по-прежнему доступен.",
    );
  });

  test("shows exact reasons and explicit fallback for every missing-data state", () => {
    const cases: Array<[OperatingPointLayoutResolution["status"], string, string]> = [
      ["notConfigured", "modelsRequired", "Device models required."],
      ["notConfigured", "excitationRequired", "DC excitation required."],
      ["readyToRun", "noOperatingPoint", "No operating point available."],
      ["stale", "outdated", "Operating point is outdated."],
      ["failed", "simulationFailed", "Simulation failed."],
      ["unavailable", "insufficientMapping", "Insufficient node mapping."],
      ["unavailable", "otherBlock", "Operating point belongs to another block."],
    ];
    for (const [status, reason, text] of cases) {
      const markup = renderPanel({
        operatingPoint: {
          enabled: true,
          resolution: makeResolution({
            status,
            statusKey: `operatingPoint:status.${status}`,
            reason: reason as OperatingPointLayoutResolution["reason"],
            reasonKey: `operatingPoint:layout.reason${reason.charAt(0).toUpperCase()}${reason.slice(1)}`,
          }),
        },
      });
      expect(markup, `${status}:${reason}`).toContain(text);
      expect(markup, `${status}:${reason}`).toContain('data-testid="operating-point-fallback"');
      expect(markup, `${status}:${reason}`).toContain("Operating point is not applied to placement");
      expect(markup, `${status}:${reason}`).toContain("Arrange is still available");
    }
  });

  test("valid/partial snapshots show status, mapped nets and no fallback; overlay toggle stays independent", () => {
    const valid = renderPanel({
      operatingPoint: {
        enabled: true,
        resolution: makeResolution({
          status: "valid",
          statusKey: "operatingPoint:status.valid",
          canApplyHints: true,
          mappedCount: 23,
          totalCount: 23,
          snapshotFresh: true,
          configured: true,
          deckResult: {
            valid: true,
            diagnostics: {
              modelValidation: {
                models: [{ name: "nmos" }],
                missingModels: [],
              },
            },
          } as never,
          config: {
            mode: "dcSetup",
            excitations: [
              { terminal: "GND", kind: "reference" },
              { terminal: "VDD", kind: "dc_voltage", value: 5 },
            ],
          },
        }),
      },
    });
    expect(valid).toContain(">Valid<");
    expect(valid).toContain("23 / 23");
    expect(valid).toContain("VDD = 5 V");
    expect(valid).not.toContain('data-testid="operating-point-fallback"');
    // Run .op is enabled with a valid config and deck.
    const runTag = /<button[^>]*data-testid="op-run-button"[^>]*>/.exec(valid)?.[0] ?? "";
    expect(runTag).not.toContain("disabled");

    const unchecked = renderPanel({
      operatingPoint: {
        enabled: false,
        showNodeVoltages: false,
        resolution: makeResolution({
          status: "valid",
          statusKey: "operatingPoint:status.valid",
          mappedCount: 23,
          totalCount: 23,
        }),
      },
    });
    // Overlay checkbox exists and is unchecked when placement is disabled.
    const overlayLabel = /<label[^>]*>(?:(?!<\/label>).)*Show DC voltages on schematic(?:(?!<\/label>).)*<\/label>/s.exec(unchecked)?.[0] ?? "";
    expect(overlayLabel).toContain('type="checkbox"');
    expect(overlayLabel).not.toContain("checked");
  });

  test("Run .op is disabled when config or deck is not available and Run error is shown", () => {
    const markup = renderPanel({
      operatingPoint: {
        enabled: true,
        runError: "ngspice failed",
        resolution: makeResolution({
          status: "readyToRun",
          statusKey: "operatingPoint:status.readyToRun",
        }),
      },
    });
    const runTag = /<button[^>]*data-testid="op-run-button"[^>]*>/.exec(markup)?.[0] ?? "";
    expect(runTag).toContain("disabled");
    expect(markup).toContain("ngspice failed");
  });

  test("running state exposes cancel and disables Run .op", () => {
    const markup = renderPanel({
      operatingPoint: {
        enabled: true,
        resolution: makeResolution({
          status: "running",
          statusKey: "operatingPoint:status.running",
          running: true,
        }),
      },
    });
    expect(markup).toContain(">Running<");
    expect(markup).toContain("Cancel");
    expect(markup).toContain("Running .op");
    const runTag = /<button[^>]*data-testid="op-run-button"[^>]*>/.exec(markup)?.[0] ?? "";
    expect(runTag).toContain("disabled");
  });

  test("maxDeviceRows presets and custom mode, strict/soft radio selection", () => {
    const preset = renderPanel({ maxDeviceRows: 6, rowLimitMode: "strict" });
    expect(preset).toContain('data-testid="max-device-rows-select"');
    expect(preset).not.toContain('data-testid="max-device-rows-custom"');
    const strictRadio = /<input[^>]*type="radio"[^>]*checked=""[^>]*>/g.exec(preset);
    expect(strictRadio).not.toBeNull();
    expect(preset).toContain("Strict mode treats the limit as mandatory");

    const custom = renderPanel({ maxDeviceRows: 15, rowLimitMode: "soft" });
    expect(custom).toContain('data-testid="max-device-rows-custom"');
    expect(custom).toContain('value="15"');
    expect(custom).toContain("Soft mode allows exceeding the limit");
  });

  test("offers Layout shape choices and shows row controls only in Custom or Advanced", () => {
    const legacy = renderPanel({ layoutShape: "legacy" });
    for (const value of ["legacy", "analog", "compact", "wide", "custom"]) {
      expect(legacy).toContain(`<option value="${value}"`);
    }
    expect(legacy).toContain("Analog (Auto)");
    expect(legacy).toContain("Power rails");
    const beforeAdvanced = legacy.split('<summary')[0];
    expect(beforeAdvanced).not.toContain('data-testid="vertical-placement-section"');

    const custom = renderPanel({ layoutShape: "custom", maxDeviceRows: 8 });
    expect(custom.split('<summary')[0]).toContain('data-testid="vertical-placement-section"');
    expect(custom.split('<details')[0]).toContain('data-testid="vertical-placement-section"');
  });

  test("shows diagnostics with heuristic labels and confidence range", () => {
    const markup = renderPanel({
      operatingPoint: {
        enabled: true,
        resolution: makeResolution({
          status: "partial",
          statusKey: "operatingPoint:status.partial",
          staleReasons: ["netlist changed"],
          mappedCount: 2,
          totalCount: 3,
          nodeMapping: {
            hints: {},
            deviceCurrents: {},
            entries: [
              { mmoNetId: "1", mmoNetName: "VDD", status: "mapped", confidence: 0.82, warnings: [] },
              { mmoNetId: "2", mmoNetName: "OUT", status: "mapped", confidence: 1, warnings: [] },
            ],
            mappedCount: 2,
            totalCount: 3,
            warnings: [],
            ignored: [],
          },
          diagnostics: [
            { code: "h1", severity: "warning", message: "Supply looks floating", heuristic: true },
          ],
        }),
      },
    });
    expect(markup).toContain("Operating point diagnostics");
    expect(markup).toContain("Supply looks floating (heuristic)");
    expect(markup).toContain("Hint confidence");
    expect(markup).toContain("0.82–1.00");
  });

  test("operating-region toggles are independent, default off and next to DC voltages", () => {
    const off = renderPanel({ operatingPoint: { enabled: false, showNodeVoltages: false } });
    expect(off).toContain("Show DC voltages on schematic");
    expect(off).toContain("Show operating region");
    expect(off).toContain("Color by operating region");
    const regionInput = /<input[^>]*data-testid="toggle-show-operating-region"[^>]*>/.exec(off)?.[0] ?? "";
    const colorInput = /<input[^>]*data-testid="toggle-color-by-operating-region"[^>]*>/.exec(off)?.[0] ?? "";
    expect(regionInput).not.toContain("checked");
    expect(colorInput).not.toContain("checked");
    // Toggles do not depend on OP-guided placement (enabled=false, voltages=false).
    expect(off).not.toContain('data-testid="region-no-data-hint"');

    const on = renderPanel({
      operatingPoint: {
        enabled: false,
        showNodeVoltages: false,
        showOperatingRegions: true,
        colorByOperatingRegion: true,
        resolution: makeResolution({ status: "disabled", regionPoints: [] }),
      },
    });
    const regionOn = /<input[^>]*data-testid="toggle-show-operating-region"[^>]*>/.exec(on)?.[0] ?? "";
    const colorOn = /<input[^>]*data-testid="toggle-color-by-operating-region"[^>]*>/.exec(on)?.[0] ?? "";
    expect(regionOn).toContain("checked");
    expect(colorOn).toContain("checked");
    expect(on).toContain('data-testid="region-no-data-hint"');
    expect(on).toContain("No fresh operating point data");
  });

  test("independent-groups toggle, explanation, v4 toggle and pending Arrange notice", () => {
    const idle = renderPanel({
      layoutShape: "analog",
      separateIndependentGroups: true,
      experimentalV4: true,
    });
    expect(idle).toContain('data-testid="independent-groups-section"');
    expect(idle).toContain("Separate independent groups");
    expect(idle).toContain("Group by connections without shared power rails");
    expect(idle).toContain("No subcircuits, cells or net aliases are created");
    expect(idle).toContain("Experimental Analog v4 placement");
    expect(idle).toContain("applies on the next explicit Arrange");
    expect(idle).not.toContain('data-testid="grouping-pending-notice"');
    const groupInput = /<input[^>]*data-testid="toggle-separate-independent-groups"[^>]*>/.exec(idle)?.[0] ?? "";
    expect(groupInput).toContain("checked");
    const pending = renderPanel({
      layoutShape: "analog",
      separateIndependentGroups: true,
      groupingPending: true,
    });
    expect(pending).toContain('data-testid="grouping-pending-notice"');
    expect(pending).toContain("Grouping will apply on the next explicit Arrange.");
  });
});
