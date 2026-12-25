import { useState } from "react";
import {
  WORKSPACE_MAX_SCALE, WORKSPACE_MIN_SCALE, WORKSPACE_MAX_SOURCES,
  type WorkspaceSource, type WorkspaceStitchConfig, type WorkspaceTransform
} from "shared/imageWorkspace";
import { useI18n } from "../i18n/useI18n";
import { gridItems } from "../lib/stitchEditor";
import { NumberField } from "./NumberField";

interface Props {
  sources: WorkspaceSource[];
  stitch: WorkspaceStitchConfig;
  update: (patch: Partial<WorkspaceStitchConfig>) => void;
  run: (action: "auto" | "refine" | "render") => void;
  busy: boolean;
  active?: WorkspaceSource;
  transform?: WorkspaceTransform;
  edit: (id: string, patch: Partial<WorkspaceTransform>) => void;
  select: (id: string) => void;
  opacity: number;
  setOpacity: (value: number) => void;
  output: { ok: true; width: number; height: number } | { ok: false; error: string };
}

export function StitchPanel({ sources, stitch, update, run, busy, active, transform, edit, select, opacity, setOpacity, output }: Props) {
  const { t } = useI18n();
  const [method, setMethod] = useState<"names" | "order" | null>(null);
  const named = gridItems(sources, stitch, true);
  const byName = method ? method === "names" : named.ok;
  const grid = byName ? named : gridItems(sources, stitch, false);
  const canRefine = !stitch.items?.some(({ transform: tr }) =>
    tr && (tr.rotationDeg !== 0 || tr.scale !== 1 || tr.flipX || tr.flipY));
  const pair = { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 };
  const note = { color: "var(--ink2)", lineHeight: 1.5, fontSize: 11 };
  const title = { fontSize: 13, fontWeight: 600, color: "var(--ink)", marginTop: 4 };
  return (
    <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0, minWidth: 0, display: "grid", gap: 9 }}>
      <div style={title}>{t("workspace:stitch.place")}</div>
      <button className="btn accent" disabled={sources.length < 2} onClick={() => run("auto")}>
        {t("workspace:stitch.auto")}
      </button>
      <div style={note}>{t("workspace:stitch.autoHint")}</div>
      <div style={pair}>
        <button className={"btn sm" + (byName ? " on" : "")} onClick={() => setMethod("names")}>
          {t("workspace:stitch.byName")}
        </button>
        <button className={"btn sm" + (!byName ? " on" : "")} onClick={() => setMethod("order")}>
          {t("workspace:stitch.byOrder")}
        </button>
      </div>
      {byName ? (
        <>
          <label style={note}>
            {t("workspace:stitch.pattern")}
            <input className="input m" style={{ width: "100%", marginTop: 4 }} value={stitch.pattern}
              onChange={event => { setMethod("names"); update({ pattern: event.target.value }); }} maxLength={200} />
          </label>
          <div style={note}>{t("workspace:stitch.patternHint")}</div>
        </>
      ) : (
        <>
          <NumberField label={t("workspace:stitch.columns")} min={1} max={WORKSPACE_MAX_SOURCES}
            value={stitch.columns ?? 4} onChange={columns => update({ columns })} />
          <div style={note}>{t("workspace:stitch.orderHint")}</div>
        </>
      )}
      <div style={pair}>
        <NumberField stacked label={t("workspace:stitch.horizontal")} min={0} max={95}
          value={stitch.overlapX ?? 0} onChange={overlapX => update({ overlapX })} />
        <NumberField stacked label={t("workspace:stitch.vertical")} min={0} max={95}
          value={stitch.overlapY ?? 0} onChange={overlapY => update({ overlapY })} />
      </div>
      {!grid.ok && sources.length > 0 && (
        <div role="alert" style={{ ...note, color: "var(--warn)", overflowWrap: "anywhere" }}>
          {t(`workspace:stitch.${grid.error}`, { name: grid.name ?? "" })}
        </div>
      )}
      <button className="btn" disabled={!grid.ok || !sources.length}
        onClick={() => grid.ok && update({ layout: "manual", items: grid.items })}>
        {t("workspace:stitch.applyGrid")}
      </button>
      <div style={title}>{t("workspace:stitch.adjust")}</div>
      <div style={note}>{t("workspace:stitch.dragHint")}</div>
      <button className="btn" disabled={sources.length < 2 || !canRefine} onClick={() => run("refine")}>
        {t("workspace:stitch.refine")}
      </button>
      {!canRefine && <div style={note}>{t("workspace:stitch.translationOnly")}</div>}
      {active && transform && (
        <>
          <select className="input" aria-label={t("workspace:stitch.selected")} value={active.id}
            style={{ width: "100%", minWidth: 0 }} onChange={event => select(event.target.value)}>
            {sources.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <label className="row" style={{ ...note, gap: 6 }}>
            {t("workspace:stitch.opacity")}
            <input type="range" min={0.1} max={1} step={0.05} value={opacity} style={{ width: 90 }}
              onChange={event => setOpacity(Number(event.target.value))} />
            {Math.round(opacity * 100)}%
          </label>
          <div style={pair}>
            {(["dx", "dy"] as const).map(key => (
              <NumberField key={key} stacked label={key === "dx" ? "X, px" : "Y, px"} value={transform[key]}
                commitOnChange={false} onChange={value => edit(active.id, { [key]: value })} width={110} />
            ))}
          </div>
          <details>
            <summary style={{ ...note, cursor: "pointer" }}>{t("workspace:stitch.more")}</summary>
            <div style={pair}>
              {(["rotationDeg", "scale", "pivotX", "pivotY"] as const).map(key => (
                <NumberField key={key} stacked commitOnChange={false} width={110}
                  label={key === "rotationDeg" ? t("workspace:stitch.rotationDeg") : t(`workspace:registration.${key}`)}
                  min={key === "scale" ? WORKSPACE_MIN_SCALE : undefined}
                  max={key === "scale" ? WORKSPACE_MAX_SCALE : undefined}
                  value={transform[key]} onChange={value => edit(active.id, { [key]: value })} />
              ))}
            </div>
          </details>
        </>
      )}
      <div style={title}>{t("workspace:stitch.export")}</div>
      <div style={pair}>
        <NumberField stacked label={t("workspace:stitch.featherPx")} value={stitch.featherPx}
          onChange={featherPx => update({ featherPx })} min={0} max={1024} />
        <label style={note}>
          {t("workspace:stitch.bg")}
          <input type="color" value={stitch.background} style={{ display: "block", height: 24 }}
            onChange={event => update({ background: event.target.value })} />
        </label>
      </div>
      <select className="input" aria-label={t("workspace:stitch.resolution")} value={stitch.fullResolution ? "native" : "small"}
        onChange={event => update({ fullResolution: event.target.value === "native" })}>
        <option value="native">{t("workspace:stitch.fullResolution")}</option>
        <option value="small">{t("workspace:stitch.reduced")}</option>
      </select>
      <div style={note}>{t("workspace:stitch.jobNote")}</div>
      {output.ok ? (
        <button className="btn accent" disabled={sources.length < 2} onClick={() => run("render")}>
          {t("workspace:preview.runStitch")} · {output.width} × {output.height}
        </button>
      ) : sources.length > 0 && <div style={{ ...note, color: "var(--warn)" }}>{t("workspace:stitch.limits")}</div>}
    </fieldset>
  );
}
