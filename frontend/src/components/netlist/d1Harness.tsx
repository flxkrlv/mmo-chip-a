/**
 * Browser test harness for the D1 interactive analog layout guard.
 *
 * Mounts the REAL InteractiveAnalogSchematic (and therefore the shared
 * NetlistDraw canvas + MMO store/guard) on p19. Test input is injected via
 * window.__D1_TEXT_A__ / __D1_TEXT_B__ before the module runs, so the test can
 * exercise real drags, real Lock toolbar clicks, Strict row-limit failures,
 * DUT switches and reloads without mocking the canvas.
 */
import { StrictMode, useCallback, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { loadCircuit, type LayoutDiagnostics, type VerticalPlacementOptions } from "netlistdraw";
import { InteractiveAnalogSchematic } from "./InteractiveAnalogSchematic";
import { useInteractiveSchematic } from "../../state/interactiveSchematic";

declare global {
  interface Window {
    __D1_TEXT_A__?: string;
    __D1_TEXT_B__?: string;
    __D1__?: {
      ready: boolean;
      scopeKey: string;
      setText: (key: "A" | "B") => void;
      setTextRaw: (text: string) => void;
      setVerticalPlacement: (vp: VerticalPlacementOptions | undefined) => void;
      store: typeof useInteractiveSchematic;
      getState: () => {
        textName: string;
        text: string;
        verticalPlacement: VerticalPlacementOptions | undefined;
        diagnostics: LayoutDiagnostics | null;
        preview: boolean;
        notice: string | null;
        deviceKeys: string[];
      };
      layoutShape: "analog";
    };
  }
}

function textFor(key: "A" | "B"): string {
  if (key === "A") return window.__D1_TEXT_A__ ?? "R1 VDD 0 1k\nR2 VDD 0 2k";
  return window.__D1_TEXT_B__ ?? "R1 VDD 0 1k\nR2 VDD 0 3k\nR3 VDD 0 4k";
}

function Harness() {
  const [textName, setTextName] = useState("A");
  const [text, setText] = useState(() => textFor("A"));
  const [verticalPlacement, setVerticalPlacement] =
    useState<VerticalPlacementOptions | undefined>(undefined);
  const [diagnostics, setDiagnostics] = useState<LayoutDiagnostics | null>(null);

  const circuit = useMemo(() => loadCircuit(text), [text]);
  const devices = circuit.devices;
  const namedNets = circuit.namedNets;
  // MUST be stable: the adapter's layout effect depends on this callback.
  const onDiagnostics = useCallback((d: LayoutDiagnostics | null) => {
    setDiagnostics(d);
  }, []);

  useEffect(() => {
    window.__D1__ = {
      ready: true,
      scopeKey: "d1-scope",
      setText: (key) => {
        setTextName(key);
        setText(textFor(key));
      },
      setTextRaw: (next) => {
        setTextName("raw");
        setText(next);
      },
      setVerticalPlacement: (vp) => {
        setVerticalPlacement(vp);
      },
      store: useInteractiveSchematic,
      getState: () => {
        const root = document.getElementById("root");
        return {
          textName,
          text,
          verticalPlacement,
          diagnostics,
          preview: !!root?.querySelector("[data-layout-preview]"),
          notice: root?.querySelector('[role="status"]')?.textContent ?? null,
          deviceKeys: devices.map((d) => d.instanceName ?? d.id),
        };
      },
      layoutShape: "analog",
    };
  }, [textName, text, verticalPlacement, diagnostics, devices]);

  return (
    <div style={{ flex: "1 1 auto", minHeight: 0, display: "flex" }}>
      <div style={{ flex: "1 1 auto", minHeight: 0, minWidth: 0, display: "flex", flexDirection: "column" }}>
        <InteractiveAnalogSchematic
          devices={devices}
          namedNets={namedNets}
          scopeKey="d1-scope"
          vdd="VDD"
          gnd="GND"
          engine="semantic"
          rails="continuous"
          layoutShape="analog"
          verticalPlacement={verticalPlacement}
          showMosBulk
          onDiagnostics={onDiagnostics}
        />
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Harness />
  </StrictMode>,
);
