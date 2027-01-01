// What every OpenSCAD engine — the WebAssembly build in a browser worker, the native binary on a server, a remote render service — has to offer: run the OpenSCAD command line once over a set of files and hand back the files it wrote.

export interface EngineJob {
  /** Files to place in the working directory, by relative path. */
  files: Record<string, string | Uint8Array>;
  /** OpenSCAD command-line arguments; paths are relative to the working directory. */
  args: string[];
  /** Relative paths to read back after the run (missing ones are simply absent from the result). */
  outputs: string[];
  /** Bundled libraries the sources include (e.g. "BOSL2"): the WebAssembly engine mounts their zips, the native one unpacks the same zips onto its OPENSCADPATH. */
  libraries?: string[];
}

export interface EngineResult {
  exitCode: number;
  /** stdout and stderr, interleaved as OpenSCAD printed them. */
  log: string;
  outputs: Record<string, Uint8Array>;
  ms: number;
}

export interface EngineInfo {
  name: string;
  version?: string;
  /** The bundled libraries it can mount, with their versions ("BOSL2 v2.0.747"); when BOSL2 isn't among them, code that includes it finds nothing. */
  libraries?: string[];
}

export interface Engine {
  readonly name: string;
  run(job: EngineJob, signal?: AbortSignal): Promise<EngineResult>;
  info?(): Promise<EngineInfo>;
}

export class EngineError extends Error {}
