// The native OpenSCAD command line as an engine: each run in a fresh temporary directory, with a hard timeout (OpenSCAD will recurse or $fn-explode forever if asked to) and kill on abort, and the bundled libraries a job uses (BOSL2) first on OPENSCADPATH. Used by the render server, the MCP tools and the integration tests.

import { spawn, execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, normalize } from "node:path";
import type { Engine, EngineInfo, EngineJob, EngineResult } from "@/engine/types";
import { bundledLibraries, libraryPaths, LIBRARY_ZIPS } from "./libraries";

export interface NativeEngineOptions {
  /** The openscad binary (default: $OPENSCAD_BIN or "openscad" on the PATH). */
  binary?: string;
  timeoutMs?: number;
  /** Extra library directories, prepended to OPENSCADPATH. */
  libraryPaths?: string[];
  /** Folder of bundled library zips to unpack for the libraries a job uses (default public/libraries; null for none): the same BOSL2 the browser mounts, ahead of whatever the machine has. */
  bundled?: string | null;
}

export class NativeEngine implements Engine {
  readonly name = "native";
  private readonly binary: string;
  private readonly timeoutMs: number;
  private readonly libraryPaths: string[];
  private readonly bundled: string | null;

  constructor(opts: NativeEngineOptions = {}) {
    this.binary = opts.binary ?? process.env.OPENSCAD_BIN ?? "openscad";
    this.timeoutMs = opts.timeoutMs ?? Number(process.env.RENDER_TIMEOUT_MS ?? 120_000);
    this.libraryPaths = opts.libraryPaths ?? [];
    this.bundled = opts.bundled === undefined ? LIBRARY_ZIPS : opts.bundled;
  }

  async info(): Promise<EngineInfo> {
    const version = await new Promise<string | undefined>((resolve) => {
      execFile(this.binary, ["--version"], { timeout: 10_000 }, (err, stdout, stderr) => {
        if (err) return resolve(undefined);
        resolve(`${stdout}${stderr}`.trim().replace(/^OpenSCAD version\s*/i, ""));
      });
    });
    const libraries = this.bundled ? bundledLibraries(this.bundled).map((l) => (l.tag ? `${l.name} ${l.tag}` : l.name)) : [];
    return { name: this.name, ...(version ? { version } : {}), libraries };
  }

  async available(): Promise<boolean> {
    return (await this.info()).version !== undefined;
  }

  async run(job: EngineJob, signal?: AbortSignal): Promise<EngineResult> {
    const dir = await mkdtemp(join(tmpdir(), "scad-designer-"));
    const started = performance.now();
    try {
      for (const [path, content] of Object.entries(job.files)) {
        const target = safeJoin(dir, path);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, content);
      }
      const env = { ...process.env };
      const bundled = this.bundled && job.libraries?.length ? await libraryPaths(job.libraries, this.bundled) : [];
      const libs = [...bundled, ...this.libraryPaths, ...(env.OPENSCADPATH ? [env.OPENSCADPATH] : [])];
      if (libs.length > 0) env.OPENSCADPATH = libs.join(process.platform === "win32" ? ";" : ":");

      const { code, log } = await new Promise<{ code: number; log: string }>((resolve) => {
        const child = spawn(this.binary, job.args, { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"] });
        let log = "";
        const collect = (chunk: Buffer) => {
          if (log.length < 256 * 1024) log += chunk.toString();
        };
        child.stdout.on("data", collect);
        child.stderr.on("data", collect);
        const kill = (why: string) => {
          log += `\nERROR: ${why}`;
          child.kill("SIGKILL");
        };
        const timer = setTimeout(() => kill(`rendering timed out after ${this.timeoutMs / 1000} s`), this.timeoutMs);
        const onAbort = () => kill("rendering cancelled");
        signal?.addEventListener("abort", onAbort, { once: true });
        child.on("error", (err) => {
          clearTimeout(timer);
          resolve({ code: -1, log: `${log}\nERROR: could not start ${this.binary}: ${err.message}` });
        });
        child.on("close", (code) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          resolve({ code: code ?? -1, log });
        });
      });

      const outputs: Record<string, Uint8Array> = {};
      for (const path of job.outputs) {
        try {
          outputs[path] = new Uint8Array(await readFile(safeJoin(dir, path)));
        } catch {
          // Not written: the log says why.
        }
      }
      // OpenSCAD prints absolute paths, sometimes through the symlink-resolved temp dir (/private/var on macOS).
      const real = await realpath(dir);
      const clean = log.replaceAll(`${real}/`, "").replaceAll(`${dir}/`, "");
      return { exitCode: code, log: clean, outputs, ms: performance.now() - started };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

/** Join a project-relative path under `dir`, refusing anything that would climb out of it. */
function safeJoin(dir: string, path: string): string {
  const clean = normalize(path);
  if (isAbsolute(clean) || clean.split(/[\\/]/).includes("..")) {
    throw new Error(`refusing path outside the work directory: ${path}`);
  }
  return join(dir, clean);
}
