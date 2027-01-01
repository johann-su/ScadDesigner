// The right-hand column: the target, how close the model is, the notes in the code, the parts of the model by source line, where it is off, and the customizer parameters.

import { useMemo, useState } from "react";
import { useApp } from "../store";
import {
  clearTarget, focusRegion, loadExampleTarget, openTargetFile, placeTargetAtOrigin, placeTargetOnBed, selectTags, setParam, setSection, setTolerance,
} from "../actions";
import { Section, Segmented } from "../ui";
import { NotesSection } from "./NotesSection";
import { bounds } from "@/core/mesh/mesh";
import { sectionToScad } from "@/core/analysis/section-scad";
import type { LoopShape } from "@/core/analysis/section";
import { rgbHex, tagColor } from "@/core/colormap";
import { triangleAreas } from "@/core/mesh/mesh";
import type { CustomizerParam } from "@/engine/pipeline";

export function Inspector() {
  return (
    <aside className="inspector" aria-label="Inspector">
      <TargetSection />
      <FitSection />
      <NotesSection />
      <PartsSection />
      <HotspotsSection />
      <SectionSection />
      <ParamsSection />
    </aside>
  );
}

function pickMesh() {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".stl,.3mf,.obj";
  input.onchange = () => {
    const f = input.files?.[0];
    if (f) void openTargetFile(f);
  };
  input.click();
}

function TargetSection() {
  const target = useApp((s) => s.target);
  const engineReady = useApp((s) => !!s.engine);
  if (!target) {
    return (
      <Section title="Target">
        <p className="muted">The mesh you want to recreate: a scan, a download, an old STL. Open one, or drop it on the view.</p>
        <div className="button-row">
          <button className="button" onClick={pickMesh}>
            Open target…
          </button>
          <button className="button is-quiet" onClick={() => void loadExampleTarget()} disabled={!engineReady}>
            Try an example
          </button>
        </div>
      </Section>
    );
  }
  const [x, y, z] = target.info.size;
  return (
    <Section title="Target" aside={<button className="link" onClick={clearTarget}>Remove</button>}>
      <div className="target-name" title={target.name}>
        <span className="target-dot" aria-hidden />
        {target.name}
      </div>
      <dl className="facts">
        <dt>Size</dt>
        <dd>
          {x.toFixed(2)} × {y.toFixed(2)} × {z.toFixed(2)} mm
        </dd>
        <dt>Triangles</dt>
        <dd>{target.info.triangles.toLocaleString()}</dd>
      </dl>
      {!target.info.closed && <p className="note is-warning">The mesh has holes, so inside and outside are guesses near its open edges and no volume is compared.</p>}
      <div className="button-row">
        <button className="button" onClick={() => void placeTargetOnBed()} title="Centre on X/Y and stand on Z = 0">
          Centre on bed
        </button>
        <button className="button" onClick={() => void placeTargetAtOrigin()} title="Move the lowest corner to the origin, where cube() starts">
          Corner to origin
        </button>
      </div>
    </Section>
  );
}

function FitSection() {
  const comparison = useApp((s) => s.comparison);
  const tolerance = useApp((s) => s.tolerance);
  const target = useApp((s) => s.target);
  const comparing = useApp((s) => s.comparing);
  if (!target) return null;
  const r = comparison?.result;
  return (
    <Section
      title="Fit"
      aside={
        <label className="tolerance">
          ±
          <input
            type="number"
            min={0.005}
            step={0.05}
            value={tolerance}
            onChange={(e) => setTolerance(Number(e.target.value))}
            aria-label="Tolerance in millimetres"
          />
          mm
        </label>
      }
    >
      {!r ? (
        <p className="muted">{comparing ? "Measuring…" : "Render the model to measure it against the target."}</p>
      ) : (
        <>
          <div className="fit-figure">
            <span className="fit-number">{r.target.withinPct.toFixed(1)}%</span>
            <span className="fit-caption">of the target is within ±{tolerance} mm of the model</span>
          </div>
          <div className="fit-bar" aria-hidden>
            <span className="excess" style={{ width: `${r.target.excessPct}%` }} />
            <span className="within" style={{ width: `${r.target.withinPct}%` }} />
            <span className="missing" style={{ width: `${r.target.missingPct}%` }} />
          </div>
          <dl className="facts">
            <dt>Model surface on target</dt>
            <dd>{r.model.withinPct.toFixed(1)}%</dd>
            <dt>RMS deviation</dt>
            <dd>{r.target.rms.toFixed(3)} mm</dd>
            {comparison.volume && (
              <>
                <dt>Material missing</dt>
                <dd>{comparison.volume.missing.toFixed(0)} mm³</dd>
                <dt>Material in excess</dt>
                <dd>{comparison.volume.excess.toFixed(0)} mm³</dd>
              </>
            )}
          </dl>
        </>
      )}
    </Section>
  );
}

function PartsSection() {
  const render = useApp((s) => s.render);
  const comparison = useApp((s) => s.comparison);
  const selected = useApp((s) => s.selected);
  const cursorTags = useApp((s) => s.cursorTags);
  const tolerance = useApp((s) => s.tolerance);

  const parts = useMemo(() => {
    if (!render?.ok || !render.mesh || !render.triTags) return [];
    const areas = triangleAreas(render.mesh);
    const acc = new Map<number, number>();
    render.triTags.forEach((tag, f) => acc.set(tag, (acc.get(tag) ?? 0) + areas[f]));
    return [...acc.entries()].filter(([tag]) => tag > 0).sort((a, b) => a[1] === b[1] ? a[0] - b[0] : b[1] - a[1]).map(([tag, area]) => ({ tag, area, site: render.tags[tag - 1] }));
  }, [render]);

  const fits = useMemo(() => new Map((comparison?.result.tags ?? []).map((t) => [t.tag, t])), [comparison]);
  if (!render?.ok) return null;

  return (
    <Section title="Parts" aside={<span className="muted small">{parts.length} from the code</span>}>
      {render.traceNote && <p className="note">{render.traceNote}</p>}
      <ul className="parts" role="list">
        {parts.map(({ tag, area, site }) => {
          const fit = fits.get(tag);
          const off = fit && Math.abs(fit.worst) > tolerance;
          return (
            <li key={tag}>
              <button
                className={`part${selected.includes(tag) ? " is-selected" : ""}${cursorTags.includes(tag) ? " is-cursor" : ""}`}
                onClick={() => selectTags(selected.length === 1 && selected[0] === tag ? [] : [tag])}
              >
                <span className="part-swatch" style={{ background: rgbHex(tagColor(tag)) }} aria-hidden />
                <span className="part-line">{site?.line}</span>
                <code className="part-code">{site?.snippet}</code>
                {fit ? (
                  <span className={`part-fit ${off ? "is-off" : "is-on"}`} title={`RMS ${fit.rms.toFixed(3)} mm, worst ${fit.worst.toFixed(3)} mm`}>
                    {off ? `${fit.worst > 0 ? "+" : "−"}${Math.abs(fit.worst).toFixed(2)}` : "ok"}
                  </span>
                ) : (
                  <span className="part-fit is-none">{area.toFixed(0)} mm²</span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

function HotspotsSection() {
  const comparison = useApp((s) => s.comparison);
  const render = useApp((s) => s.render);
  const hotspots = comparison?.result.hotspots ?? [];
  if (!comparison) return null;
  return (
    <Section title="Where it is off">
      {hotspots.length === 0 ? (
        <p className="muted">Nowhere past the tolerance.</p>
      ) : (
        <ul className="hotspots" role="list">
          {hotspots.map((h, i) => {
            const near = h.tags[0] ? render?.tags[h.tags[0].tag - 1] : undefined;
            return (
              <li key={i}>
                <button
                  className={`hotspot is-${h.kind}`}
                  onClick={() => {
                    focusRegion(h.min, h.max);
                    selectTags(h.tags.map((t) => t.tag).slice(0, 1));
                  }}
                >
                  <span className="hotspot-kind">{h.kind === "missing" ? "Missing material" : "Excess material"}</span>
                  <span className="hotspot-size">
                    {h.area.toFixed(0)} mm², up to {Math.abs(h.peak).toFixed(2)} mm
                  </span>
                  {near && (
                    <span className="hotspot-near">
                      near line {near.line} <code>{near.snippet}</code>
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}

function ParamsSection() {
  const params = useApp((s) => s.params);
  const values = useApp((s) => s.paramValues);
  if (params.length === 0) return null;
  const groups = new Map<string, CustomizerParam[]>();
  for (const p of params) {
    const g = p.group && p.group !== "Parameters" ? p.group : "";
    groups.set(g, [...(groups.get(g) ?? []), p]);
  }
  return (
    <Section title="Parameters" aside={Object.keys(values).length ? <button className="link" onClick={() => params.forEach((p) => setParam(p.name, undefined))}>Reset</button> : undefined}>
      {[...groups.entries()].map(([group, list]) => (
        <div key={group} className="param-group">
          {group && <h3>{group}</h3>}
          {list.map((p) => (
            <ParamInput key={p.name} param={p} value={values[p.name] ?? p.initial} changed={p.name in values} />
          ))}
        </div>
      ))}
    </Section>
  );
}

function ParamInput({ param: p, value, changed }: { param: CustomizerParam; value: unknown; changed: boolean }) {
  const id = `param-${p.name}`;
  const label = (
    <label htmlFor={id} title={p.caption}>
      {p.name}
      {changed && <span className="changed-dot" aria-label="changed" />}
    </label>
  );
  if (p.options?.length) {
    return (
      <div className="param">
        {label}
        <select id={id} value={String(value)} onChange={(e) => setParam(p.name, p.type === "number" ? Number(e.target.value) : e.target.value)}>
          {p.options.map((o) => (
            <option key={String(o.value)} value={String(o.value)}>
              {o.name}
            </option>
          ))}
        </select>
      </div>
    );
  }
  if (p.type === "boolean") {
    return (
      <div className="param">
        {label}
        <input id={id} type="checkbox" checked={Boolean(value)} onChange={(e) => setParam(p.name, e.target.checked)} />
      </div>
    );
  }
  if (p.type === "number") {
    const hasRange = p.min !== undefined && p.max !== undefined;
    return (
      <div className="param">
        {label}
        <div className="param-number">
          {hasRange && <input type="range" min={p.min} max={p.max} step={p.step ?? "any"} value={Number(value)} onChange={(e) => setParam(p.name, Number(e.target.value))} aria-label={p.name} />}
          <input id={id} type="number" step={p.step ?? "any"} value={Number(value)} onChange={(e) => e.target.value !== "" && setParam(p.name, Number(e.target.value))} />
        </div>
      </div>
    );
  }
  return (
    <div className="param">
      {label}
      <input
        id={id}
        type="text"
        defaultValue={Array.isArray(value) ? JSON.stringify(value) : String(value)}
        onBlur={(e) => {
          const raw = e.target.value;
          if (p.type === "vector") {
            try {
              setParam(p.name, JSON.parse(raw));
            } catch {
              // Leave the value as it was until it parses.
            }
          } else setParam(p.name, raw);
        }}
      />
    </div>
  );
}

const AXES = [
  { value: "z" as const, label: "Z", title: "Cut across Z: the view from the top" },
  { value: "y" as const, label: "Y", title: "Cut across Y: the view from the front" },
  { value: "x" as const, label: "X", title: "Cut across X: the view from the right" },
];
const PLANE_AXES = { z: ["x", "y"], y: ["x", "z"], x: ["y", "z"] } as const;

function describeShape(shape: LoopShape, hole: boolean): string {
  const n = (v: number) => (Math.round(v * 100) / 100).toString();
  if (shape.kind === "circle") return `${hole ? "Hole" : "Round"} ⌀${n(2 * shape.r)} at (${n(shape.center[0])}, ${n(shape.center[1])})`;
  if (shape.kind === "rectangle") return `${hole ? "Rectangular hole" : "Rectangle"} ${n(shape.max[0] - shape.min[0])} × ${n(shape.max[1] - shape.min[1])} from (${n(shape.min[0])}, ${n(shape.min[1])})`;
  return `${hole ? "Hole" : "Outline"}, ${shape.points.length} points`;
}

function SectionSection() {
  const section = useApp((s) => s.section);
  const result = useApp((s) => s.sectionResult);
  const target = useApp((s) => s.target);
  const render = useApp((s) => s.render);
  const [copied, setCopied] = useState(false);

  const range = useMemo(() => {
    const list = [target?.mesh, render?.ok ? render.mesh : null].filter((m): m is NonNullable<typeof m> => !!m).map((m) => bounds(m));
    if (list.length === 0) return null;
    const axis = { x: 0, y: 1, z: 2 }[section?.axis ?? "z"];
    return { min: Math.min(...list.map((b) => b.min[axis])), max: Math.max(...list.map((b) => b.max[axis])) };
  }, [target, render, section?.axis]);

  if (!range) return null;
  const mid = Math.round(((range.min + range.max) / 2) * 100) / 100;
  if (!section) {
    return (
      <Section title="Section">
        <p className="muted">Cut through the target and the model to read outlines and hole sizes, and copy them as OpenSCAD.</p>
        <button className="button" onClick={() => setSection({ axis: "z", at: mid })}>
          Cut a section
        </button>
      </Section>
    );
  }
  const loops = result?.target?.loops ?? [];
  const [a, b] = PLANE_AXES[section.axis];
  const step = Math.max(0.01, Math.round(((range.max - range.min) / 400) * 100) / 100);
  return (
    <Section title="Section" aside={<button className="link" onClick={() => setSection(null)}>Close</button>}>
      <div className="section-controls">
        <Segmented
          label="Across"
          value={section.axis}
          options={AXES}
          onChange={(axis) => {
            const ax = { x: 0, y: 1, z: 2 }[axis];
            const list = [target?.mesh, render?.ok ? render.mesh : null].filter((m): m is NonNullable<typeof m> => !!m).map((m) => bounds(m));
            const lo = Math.min(...list.map((bb) => bb.min[ax])), hi = Math.max(...list.map((bb) => bb.max[ax]));
            setSection({ axis, at: Math.round(((lo + hi) / 2) * 100) / 100 });
          }}
        />
        <div className="param-number">
          <input type="range" min={range.min} max={range.max} step={step} value={section.at} onChange={(e) => setSection({ ...section, at: Number(e.target.value) })} aria-label={`${section.axis} position`} />
          <input type="number" step={step} value={section.at} onChange={(e) => e.target.value !== "" && setSection({ ...section, at: Number(e.target.value) })} aria-label={`${section.axis} in millimetres`} />
        </div>
      </div>
      {target ? (
        loops.length === 0 ? (
          <p className="muted">The plane misses the target.</p>
        ) : (
          <>
            <p className="note">
              Target at {section.axis} = {section.at}, in ({a}, {b}):
            </p>
            <ul className="loops" role="list">
              {loops.slice(0, 12).map((l, i) => (
                <li key={i} className={l.area < 0 ? "is-hole" : undefined}>
                  {describeShape(l.shape, l.area < 0)}
                </li>
              ))}
              {loops.length > 12 && <li className="muted">and {loops.length - 12} more</li>}
            </ul>
            <button
              className="button"
              onClick={() => {
                void navigator.clipboard.writeText(sectionToScad(result!.target!)).then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                });
              }}
            >
              {copied ? "Copied" : "Copy as OpenSCAD"}
            </button>
          </>
        )
      ) : (
        <p className="muted">Open a target to read its outline here.</p>
      )}
    </Section>
  );
}
