import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { DieAnnotations, DieMetadata, MetalStack } from "shared";
import { buildGdsExport, collectGdsGeometry, serializeGdsExport } from "../../lib/export/gdsExport";
import { readGdsLayerMap, resolveGdsLayerMap, withGdsSources, type GdsLayerMap, type GdsLayerMapping } from "../../lib/export/gdsLayerMap";
import { selectNetWidth, usePreferences } from "../../state/preferences";

interface Props {
  die: DieMetadata;
  annotations: DieAnnotations;
  stack: MetalStack;
  cellScale: number;
  libraryLoading: boolean;
  onClose: () => void;
}

function download(data: Blob, name: string): void {
  const url = URL.createObjectURL(data);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function filename(input: string): string {
  return input.trim().replace(/\.gds$/i, "").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/, "");
}

export function GdsExportDialog({ die, annotations, stack, cellScale, libraryLoading, onClose }: Props) {
  const profiles = usePreferences((s) => s.gdsLayerMaps);
  const selectedProfile = usePreferences((s) => s.gdsLayerMapByDie[die.id]);
  const saveProfile = usePreferences((s) => s.saveGdsLayerMap);
  const selectProfile = usePreferences((s) => s.selectGdsLayerMap);
  const wireColors = usePreferences((s) => s.wireLayerColors);
  const viaColors = usePreferences((s) => s.viaLayerColors);
  const wirePx = usePreferences(selectNetWidth(die.id));
  const viaPx = usePreferences((s) => s.viaSize);
  const geometry = useMemo(() => collectGdsGeometry(annotations, stack, {
    wire: wireColors, via: viaColors
  }), [annotations, stack, wireColors, viaColors]);
  const sourceById = useMemo(() => new Map(geometry.sources.map((row) => [row.id, row])), [geometry.sources]);
  const [profile, setProfile] = useState<GdsLayerMap>(() =>
    profiles.find((map) => map.name === selectedProfile) ?? { version: 1, name: "", layers: [] }
  );
  const draft = useMemo(() => withGdsSources(profile, geometry.sources), [profile, geometry.sources]);
  const [file, setFile] = useState(die.name);
  const [scale, setScale] = useState(annotations.umPerPx ? String(annotations.umPerPx) : "");
  const [dbu, setDbu] = useState("0.001");
  const [originX, setOriginX] = useState("0");
  const [originY, setOriginY] = useState("0");
  const [wireWidth, setWireWidth] = useState("");
  const [viaRadius, setViaRadius] = useState("");
  const [sizesConfirmed, setSizesConfirmed] = useState(false);
  const [includeLyp, setIncludeLyp] = useState(true);
  const [shared, setShared] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [prepared, setPrepared] = useState<{
    data: ReturnType<typeof serializeGdsExport>;
    result: ReturnType<typeof buildGdsExport>;
    name: string;
  } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const drafts = useMemo(() => draft.layers.filter((row) => sourceById.has(row.source)), [draft, sourceById]);
  const mapping = useMemo(() => resolveGdsLayerMap(draft, geometry.sources), [draft, geometry.sources]);
  const active = new Set(mapping.rows.map((row) => row.source));
  const hasWires = geometry.top.some((object) => object.kind === "wire" && active.has(object.source));
  const hasPointVias = geometry.top.some((object) => object.kind === "via" && active.has(object.source));
  const proposedWire = Number(scale) * wirePx;
  const proposedVia = Number(scale) * (annotations.mlConfig?.pointViaSize ?? viaPx);

  useEffect(() => { dialog.current?.focus(); }, []);
  useEffect(() => {
    setPrepared(null);
    setError("");
  }, [geometry, draft, file, scale, dbu, originX, originY, wireWidth, viaRadius,
    sizesConfirmed, includeLyp, shared, cellScale, libraryLoading]);

  const editRow = (id: string, change: Partial<GdsLayerMapping>) => {
    setShared(false);
    setProfile({ ...draft, layers: draft.layers.map((row) => row.source === id ? { ...row, ...change } : row) });
  };
  const moveRow = (row: GdsLayerMapping, offset: number) => {
    const neighbor = drafts[drafts.indexOf(row) + offset];
    if (!neighbor) return;
    const layers = [...draft.layers];
    const a = layers.indexOf(row);
    const b = layers.indexOf(neighbor);
    [layers[a], layers[b]] = [layers[b], layers[a]];
    setProfile({ ...draft, layers });
  };
  const loadProfile = (name: string) => {
    const saved = profiles.find((map) => map.name === name);
    setProfile(saved ?? { version: 1, name: "", layers: [] });
    selectProfile(die.id, name);
    setShared(false);
    setMessage("");
  };
  const validatedProfile = () => readGdsLayerMap(JSON.stringify(draft));

  const prepare = () => {
    setError("");
    setPrepared(null);
    try {
      if (libraryLoading) throw new Error("Wait for cell library definitions to load");
      const name = filename(file);
      if (!name) throw new Error("Enter an output file name");
      if ((hasWires || hasPointVias) && !sizesConfirmed) throw new Error("Confirm the physical wire width and point via radius");
      const result = buildGdsExport(geometry, {
        map: draft,
        umPerPx: Number(scale),
        dbuUm: Number(dbu),
        origin: { x: Number(originX), y: Number(originY) },
        wireWidthUm: wireWidth === "" ? proposedWire : Number(wireWidth),
        viaRadiusUm: viaRadius === "" ? proposedVia : Number(viaRadius),
        cellScale,
        allowSharedLayers: shared
      });
      setPrepared({ data: serializeGdsExport(result, includeLyp), result, name });
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : String(issue));
    }
  };

  const numberInput = (
    label: string, value: string, change: (value: string) => void, placeholder?: string
  ) => (
    <label className="m" style={{ display: "grid", gap: 2 }}>
      {label}
      <input aria-label={label} type="number" step="any" value={value} placeholder={placeholder}
        onChange={(e) => change(e.target.value)} />
    </label>
  );

  return createPortal(
    <div className="dark dialog-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div
        className="popover"
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="gds-export-title"
        tabIndex={-1}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") { e.preventDefault(); onClose(); }
        }}
        style={{ width: "min(1000px, 94vw)", maxHeight: "90vh", overflow: "auto", padding: 14, display: "grid", gap: 10 }}
      >
        <div className="row" style={{ justifyContent: "space-between" }}>
          <strong id="gds-export-title">Export GDSII</strong>
          <button type="button" className="btn ghost" onClick={onClose}>Close</button>
        </div>
        <p className="m" style={{ margin: 0, color: "var(--ink3)" }}>
          Exports annotated geometry with TOP and cell references. Photos, UI guides and electrical-only devices are omitted.
          Geometry is not certified by DRC or LVS.
        </p>
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          <label className="m" style={{ display: "grid", gap: 2 }}>
            Output file name
            <input value={file} onChange={(e) => setFile(e.target.value)} />
          </label>
          {numberInput("µm per image pixel", scale, (v) => { setScale(v); setSizesConfirmed(false); })}
          {numberInput("Database unit (µm)", dbu, setDbu)}
          {numberInput("Origin X (image px)", originX, setOriginX)}
          {numberInput("Origin Y (image px)", originY, setOriginY)}
        </div>
        {!annotations.umPerPx && <div className="m">No project calibration. Enter a scale to export.</div>}
        <div className="m" style={{ color: "var(--ink3)" }}>User unit: 1 µm · GDS Y points up from the specified origin.</div>
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          <label>
            Layer Map{" "}
            <select aria-label="Saved Layer Map" value={profiles.some((map) => map.name === selectedProfile) ? selectedProfile : ""} onChange={(e) => loadProfile(e.target.value)}>
              <option value="">New map</option>
              {profiles.map((map) => <option key={map.name}>{map.name}</option>)}
            </select>
          </label>
          <input aria-label="Layer Map name" placeholder="Layer Map name" value={draft.name} onChange={(e) => setProfile({ ...draft, name: e.target.value })} />
          <button type="button" className="btn ghost" onClick={() => {
            try {
              const map = validatedProfile();
              saveProfile(die.id, map);
              setMessage(`Saved ${map.name}`);
              setError("");
            } catch (issue) { setError(String(issue)); }
          }}>Save map</button>
          <button type="button" className="btn ghost" onClick={() => fileInput.current?.click()}>Import map</button>
          <input ref={fileInput} hidden type="file" accept=".json,application/json" onChange={async (e) => {
            const input = e.currentTarget;
            const selected = input.files?.[0];
            input.value = "";
            if (!selected) return;
            try {
              setProfile(readGdsLayerMap(await selected.text()));
              selectProfile(die.id, "");
              setShared(false);
              setMessage(`Imported ${selected.name}`);
            } catch (issue) { setError(String(issue)); }
          }} />
          <button type="button" className="btn ghost" onClick={() => {
            try {
              const map = validatedProfile();
              download(new Blob([JSON.stringify(map, null, 2)], { type: "application/json" }), `${filename(map.name) || "layer-map"}.json`);
              setError("");
            } catch (issue) { setError(String(issue)); }
          }}>Download map JSON</button>
          {message && <span role="status" className="m">{message}</span>}
        </div>
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", textAlign: "left", borderSpacing: 4 }}>
            <thead className="u">
              <tr><th>Source</th><th>Target name</th><th>Layer</th><th>Datatype</th><th>Fill</th><th>Frame</th><th>Show</th><th>Exclude</th><th>Order</th></tr>
            </thead>
            <tbody>
              {drafts.map((row, i) => {
                const source = sourceById.get(row.source)!;
                return (
                  <tr key={row.source} style={{ opacity: row.excluded ? 0.6 : 1 }}>
                    <td title={row.source} style={{ whiteSpace: "nowrap" }}>
                      {source.name} · {source.count}
                      {!row.excluded && (row.layer === null || row.datatype === null) && <small style={{ display: "block", color: "var(--warn)" }}>Unmapped</small>}
                    </td>
                    <td><input aria-label={`${source.id} target name`} size={13} value={row.name} onChange={(e) => editRow(row.source, { name: e.target.value })} /></td>
                    <td><input aria-label={`${source.id} GDS layer`} type="number" min={0} max={255} style={{ width: 58 }} value={row.layer ?? ""} onChange={(e) => editRow(row.source, { layer: e.target.value === "" ? null : e.target.valueAsNumber })} /></td>
                    <td><input aria-label={`${source.id} datatype`} type="number" min={0} max={255} style={{ width: 58 }} value={row.datatype ?? ""} onChange={(e) => editRow(row.source, { datatype: e.target.value === "" ? null : e.target.valueAsNumber })} /></td>
                    <td><input aria-label={`${source.id} fill color`} type="color" value={row.fill} onChange={(e) => editRow(row.source, { fill: e.target.value })} /></td>
                    <td><input aria-label={`${source.id} frame color`} type="color" value={row.frame} onChange={(e) => editRow(row.source, { frame: e.target.value })} /></td>
                    <td><input aria-label={`${source.id} visible`} type="checkbox" checked={row.visible} onChange={(e) => editRow(row.source, { visible: e.target.checked })} /></td>
                    <td><input aria-label={`${source.id} excluded`} type="checkbox" checked={row.excluded} onChange={(e) => editRow(row.source, { excluded: e.target.checked })} /></td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      <button type="button" className="btn ghost" aria-label={`Move ${source.id} up`} disabled={i === 0} onClick={() => moveRow(row, -1)}>↑</button>
                      <button type="button" className="btn ghost" aria-label={`Move ${source.id} down`} disabled={i === drafts.length - 1} onClick={() => moveRow(row, 1)}>↓</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {mapping.conflicts.length > 0 && (
          <label className="check" style={{ color: "var(--warn)" }}>
            <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} />
            Merge geometry onto the shared targets ({mapping.conflicts.join("; ")}). KLayout may display multiple entries for the same pair.
          </label>
        )}
        {(hasWires || hasPointVias) && (
          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            {hasWires && numberInput("Wire width (µm)", wireWidth, (v) => { setWireWidth(v); setSizesConfirmed(false); }, proposedWire > 0 ? String(proposedWire) : undefined)}
            {hasPointVias && numberInput("Point via radius (µm)", viaRadius, (v) => { setViaRadius(v); setSizesConfirmed(false); }, proposedVia > 0 ? String(proposedVia) : undefined)}
            <label className="check">
              <input type="checkbox" checked={sizesConfirmed} onChange={(e) => setSizesConfirmed(e.target.checked)} />
              Use these sizes for objects without drawn dimensions
            </label>
          </div>
        )}
        {libraryLoading && <div className="m">Loading cell library definitions…</div>}
        {mapping.errors.length > 0 && (
          <div className="m" style={{ color: "var(--warn)" }}>{mapping.errors.join(" · ")}</div>
        )}
        {!libraryLoading && geometry.errors.length > 0 && (
          <div className="m" style={{ color: "var(--err)" }}>{geometry.errors.join(" · ")}</div>
        )}
        {(prepared?.result.warnings ?? geometry.warnings).map((text) => <div key={text} className="m" style={{ color: "var(--ink3)" }}>{text}</div>)}
        <div className="row" style={{ gap: 8, flexWrap: "wrap", justifyContent: "space-between" }}>
          <label className="check"><input type="checkbox" checked={includeLyp} onChange={(e) => setIncludeLyp(e.target.checked)} /> Generate KLayout .lyp</label>
          <button type="button" className="btn" disabled={libraryLoading || !drafts.length || !!mapping.errors.length || !!geometry.errors.length || (!shared && !!mapping.conflicts.length)} onClick={prepare}>Prepare export</button>
        </div>
        {error && <div role="alert" style={{ color: "var(--err)", whiteSpace: "pre-line" }}>{error}</div>}
        {prepared && (
          <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
            <span className="m" role="status">
              Ready: {prepared.result.counts.structures} structures, {prepared.result.counts.references} references,
              {" "}{prepared.result.counts.boundaries} polygons, {prepared.result.counts.paths} paths,
              {" "}{prepared.result.counts.texts} texts.
            </span>
            <button type="button" className="btn" onClick={() => download(
              new Blob([new Uint8Array(prepared.data.gds)], { type: "application/octet-stream" }), `${prepared.name}.gds`
            )}>Download GDSII</button>
            {prepared.data.lyp !== null && <button type="button" className="btn ghost" onClick={() => download(
              new Blob([prepared.data.lyp!], { type: "application/xml" }), `${prepared.name}.lyp`
            )}>Download .lyp</button>}
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
