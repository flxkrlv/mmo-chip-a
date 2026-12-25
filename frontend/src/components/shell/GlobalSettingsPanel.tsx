import { useEffect, useState } from "react";
import { SettingsPanel } from "../dieViewer/SettingsPanel";
import { usePreferences } from "../../state/preferences";

/** App-wide entry point for the shared settings dialog. */
export function GlobalSettingsPanel() {
  const [open, setOpen] = useState(false);
  const prefs = usePreferences();
  useEffect(() => {
    const toggle = () => setOpen(value => !value);
    const close = () => setOpen(false);
    window.addEventListener("toggle-global-settings", toggle);
    window.addEventListener("close-global-settings", close);
    return () => {
      window.removeEventListener("toggle-global-settings", toggle);
      window.removeEventListener("close-global-settings", close);
    };
  }, []);
  return <SettingsPanel
    open={open}
    onClose={() => setOpen(false)}
    deviceOverlayOn={prefs.deviceOverlayOn}
    setDeviceOverlayOn={prefs.setDeviceOverlayOn}
    perfHudOn={prefs.perfHudOn}
    setPerfHudOn={prefs.setPerfHudOn}
    cellsLocked={prefs.cellsLocked}
    setCellsLocked={prefs.setCellsLocked}
    showTermNetIds={prefs.showTermNetIds}
    setShowTermNetIds={prefs.setShowTermNetIds}
    showCellRelations={prefs.showCellRelations}
    setShowCellRelations={prefs.setShowCellRelations}
    viaLabelsVisible={prefs.viaLabelsVisible}
    setViaLabelsVisible={prefs.setViaLabelsVisible}
    floorplanOverlayOn={prefs.floorplanOverlayOn}
    setFloorplanOverlayOn={prefs.setFloorplanOverlayOn}
    showFloorplanIO={prefs.showFloorplanIO}
    setShowFloorplanIO={prefs.setShowFloorplanIO}
    llmProvider={prefs.llmProvider}
    setLlmProvider={prefs.setLlmProvider}
    assistantDataFlags={prefs.assistantDataFlags}
    setAssistantDataFlags={prefs.setAssistantDataFlags}
    assistantMaxHypotheses={prefs.assistantMaxHypotheses}
    setAssistantMaxHypotheses={prefs.setAssistantMaxHypotheses}
    ngspiceMode={prefs.ngspiceMode}
    setNgspiceMode={prefs.setNgspiceMode}
    ngspicePath={prefs.ngspicePath}
    setNgspicePath={prefs.setNgspicePath}
  />;
}
