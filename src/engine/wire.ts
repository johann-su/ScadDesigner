// The render service's wire format, and the check that keeps it from being more than a renderer: a job may only pass the arguments the pipeline itself builds (main file, one output, the backend, a parameter file and set, an export format), and every path must stay inside the job's working directory. Without this, `-o ../../somewhere` would let any page that can reach the service write files on the host.

import type { EngineJob, EngineResult } from "./types";

export interface WireJob {
  files: Record<string, { text: string } | { base64: string }>;
  args: string[];
  outputs: string[];
  libraries?: string[];
}

export interface WireResult {
  exitCode: number;
  log: string;
  ms: number;
  outputs: Record<string, string>;
}

const SAFE_PATH = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[\p{L}\p{N}_.\- /()+]+$/u;
const FLAG_VALUES = new Set(["--backend=Manifold", "--backend=manifold"]);

export function isSafeRelativePath(p: string): boolean {
  return SAFE_PATH.test(p) && !p.includes("\\") && p.length < 512;
}

/** Throws unless every argument is one the pipeline would produce. */
export function validateJob(job: EngineJob): void {
  for (const p of [...Object.keys(job.files), ...job.outputs]) {
    if (!isSafeRelativePath(p)) throw new Error(`unsafe path: ${p}`);
  }
  const args = job.args;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (FLAG_VALUES.has(a)) continue;
    if (a === "-o") {
      const out = args[++i];
      if (!out || !job.outputs.includes(out)) throw new Error("-o must name one of the job's outputs");
      continue;
    }
    if (a === "-p") {
      const file = args[++i];
      if (!file || !(file in job.files)) throw new Error("-p must name one of the job's files");
      continue;
    }
    if (a === "-P") {
      if (!/^[\w-]+$/.test(args[++i] ?? "")) throw new Error("bad parameter set name");
      continue;
    }
    if (a === "--export-format") {
      if (!/^(3mf|binstl|asciistl|stl|off|param|png|echo)$/.test(args[++i] ?? "")) throw new Error("bad export format");
      continue;
    }
    if (!a.startsWith("-") && a in job.files) continue;
    throw new Error(`argument not allowed: ${a}`);
  }
}

export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromBase64(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function jobToWire(job: EngineJob): WireJob {
  const files: WireJob["files"] = {};
  for (const [p, c] of Object.entries(job.files)) files[p] = typeof c === "string" ? { text: c } : { base64: toBase64(c) };
  return { files, args: job.args, outputs: job.outputs, ...(job.libraries ? { libraries: job.libraries } : {}) };
}

export function jobFromWire(w: WireJob): EngineJob {
  if (!w || typeof w !== "object" || typeof w.files !== "object" || !Array.isArray(w.args) || !Array.isArray(w.outputs)) {
    throw new Error("malformed job");
  }
  const files: EngineJob["files"] = {};
  for (const [p, c] of Object.entries(w.files)) {
    if ("text" in c && typeof c.text === "string") files[p] = c.text;
    else if ("base64" in c && typeof c.base64 === "string") files[p] = fromBase64(c.base64);
    else throw new Error(`malformed file ${p}`);
  }
  const job: EngineJob = { files, args: w.args.map(String), outputs: w.outputs.map(String) };
  validateJob(job);
  return job;
}

export function resultToWire(r: EngineResult): WireResult {
  return { exitCode: r.exitCode, log: r.log, ms: r.ms, outputs: Object.fromEntries(Object.entries(r.outputs).map(([p, b]) => [p, toBase64(b)])) };
}

export function resultFromWire(w: WireResult): EngineResult {
  return { exitCode: w.exitCode, log: w.log, ms: w.ms, outputs: Object.fromEntries(Object.entries(w.outputs).map(([p, b]) => [p, fromBase64(b)])) };
}

