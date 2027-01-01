// Which parameter values to try, to find out whether a design is really parametric: every number with a range at its ends, every option of a dropdown, every switch flipped — one at a time, against the file's own values — then all at their minimum, all at their maximum, and a few random mixes (seeded, so a check repeats). A number without a range can't be checked, and that is worth saying: the person using the customizer won't know what is safe either.

import type { CustomizerParam, ParamValue } from "@/engine/pipeline";
import { mulberry32 } from "@/core/analysis/sample";

export interface ParamVariant {
  /** Values set, by parameter name; the rest keep the file's values. */
  set: Record<string, ParamValue>;
  /** "width = 100", "all at their maximum". */
  label: string;
}

export function parameterVariants(params: readonly CustomizerParam[], opts: { only?: readonly string[]; combinations?: number; seed?: number; max?: number } = {}): { variants: ParamVariant[]; notChecked: { name: string; why: string }[] } {
  const chosen = opts.only ? params.filter((p) => opts.only!.includes(p.name)) : params;
  const choices = new Map<string, ParamValue[]>();
  const notChecked: { name: string; why: string }[] = [];
  for (const p of chosen) {
    const values = valuesOf(p);
    if (values === null) notChecked.push({ name: p.name, why: whyNot(p) });
    else if (values.length) choices.set(p.name, values);
  }
  const variants: ParamVariant[] = [];
  for (const [name, values] of choices) for (const v of values) variants.push({ set: { [name]: v }, label: `${name} = ${show(v)}` });
  const ranged = chosen.filter((p) => p.type === "number" && p.min !== undefined && p.max !== undefined && !p.options);
  if (ranged.length > 1) {
    variants.push({ set: Object.fromEntries(ranged.map((p) => [p.name, p.min!])), label: "all ranged numbers at their minimum" });
    variants.push({ set: Object.fromEntries(ranged.map((p) => [p.name, p.max!])), label: "all ranged numbers at their maximum" });
  }
  const rand = mulberry32(opts.seed ?? 1);
  const pool = [...choices.keys()];
  for (let i = 0; i < (opts.combinations ?? 3) && pool.length > 1; i++) {
    const set: Record<string, ParamValue> = {};
    for (const name of pool) {
      const p = chosen.find((q) => q.name === name)!;
      set[name] = randomValue(p, choices.get(name)!, rand);
    }
    variants.push({ set, label: `mix ${i + 1}: ${Object.entries(set).map(([k, v]) => `${k} = ${show(v)}`).join(", ")}` });
  }
  return { variants: opts.max !== undefined ? variants.slice(0, opts.max) : variants, notChecked };
}

/** The values to try one at a time, [] when there is nothing else to try, null when it can't be checked. */
function valuesOf(p: CustomizerParam): ParamValue[] | null {
  if (p.options?.length) return p.options.map((o) => o.value).filter((v) => !same(v, p.initial)).slice(0, 6);
  if (p.type === "boolean") return [!p.initial];
  if (p.type === "number" && typeof p.initial === "number" && p.min !== undefined && p.max !== undefined) return [p.min, p.max].filter((v) => v !== p.initial);
  return null;
}

function whyNot(p: CustomizerParam): string {
  if (p.type === "number" && !Array.isArray(p.initial)) return "a number without a range: add one (// [min:step:max]) so it can be checked, and so people know what is safe";
  if (p.type === "string") return "free text";
  return "a vector without a range";
}

/** A value from anywhere in the range, on its step; an option; a switch either way. */
function randomValue(p: CustomizerParam, tried: ParamValue[], rand: () => number): ParamValue {
  if (p.type === "number" && p.min !== undefined && p.max !== undefined && !p.options) {
    const step = p.step && p.step > 0 ? p.step : (p.max - p.min) / 100;
    const n = Math.floor(rand() * (Math.round((p.max - p.min) / step) + 1));
    return Math.round((p.min + n * step) * 1e6) / 1e6;
  }
  const all = [p.initial, ...tried];
  return all[Math.floor(rand() * all.length)];
}

function same(a: ParamValue, b: ParamValue): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function show(v: ParamValue): string {
  return typeof v === "string" ? JSON.stringify(v) : JSON.stringify(v);
}
