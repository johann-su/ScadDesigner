// Where the MCP tools get their project and files from. The tools (tools.ts) are the same everywhere; the host differs: headless, the project is a .scad file on disk or code passed as source (src/node/mcp/project-session.ts); in a browser tab connected to the local MCP server, it is what the editor holds (src/app/agent-bridge.ts), and reading or writing a path goes through that server.

import type { Project } from "@/engine/pipeline";

export class SessionError extends Error {}

/** The project the code tools read and edit. */
export interface ProjectAccess {
  /** The main .scad file on disk, if the project is on disk. */
  readonly mainPath: string | null;
  /** The project folder on disk, if any. */
  readonly root: string | null;
  /** The project is code passed as source, kept here: a note edit hands the changed code back. */
  readonly inMemory: boolean;
  hasProject(): boolean;
  /** A file on disk (and its loaded project) becomes the project: render { path }. */
  openDisk(main: string, root: string, project: Project): void;
  /** Code passed as source becomes the project. The agent wrote it, so it counts as read. */
  openInline(project: Project): void;
  /** Open the project of a .scad file on disk without rendering it (read_file by absolute path with no project yet). */
  openPath(path: string): Promise<void>;
  /** The project as it is now, for render and the OpenSCAD check. */
  current(): Promise<Project>;
  /** A file argument as a project name: the main file when none is given. */
  name(file?: string): string;
  /** How to show a file to the agent. */
  shown(name: string): string;
  list(): Promise<string[]>;
  /** A file's text; null when it doesn't exist. */
  read(name: string): Promise<string | null>;
  write(name: string, text: string): Promise<void>;
  seen(name: string, text: string): void;
  forget(name: string): void;
  lastSeen(name: string): string | undefined;
  /** Refuse to change a file the agent hasn't read, or one that changed since it did. */
  assertFresh(name: string, now: string): void;
}

export interface ToolHost {
  session: ProjectAccess;
  /** A file by path, for open_target { path }: its bytes and the path as resolved. */
  readFile(path: string): Promise<{ path: string; bytes: Uint8Array }>;
  /** Write a file by path, for export_model { path }; returns the path written. */
  writeFile(path: string, bytes: Uint8Array): Promise<string>;
  /** The project of a .scad file on disk (it and the files it includes), for render { path } and params { path }. */
  loadProject(path: string): Promise<{ main: string; root: string; project: Project }>;
  /** Where the tools run, for status: "headless" (this machine's OpenSCAD) or the browser tab. */
  readonly where: string;
}

/** What the agent has read of each file: a file is edited only when the agent has read it and it has not changed since, as coding tools do — the person may be editing the same file, and an edit on top of text the agent never saw would undo theirs. */
export class Freshness {
  private text = new Map<string, string>();

  seen(name: string, text: string) {
    this.text.set(name, text);
  }

  forget(name: string) {
    this.text.delete(name);
  }

  clear() {
    this.text.clear();
  }

  lastSeen(name: string): string | undefined {
    return this.text.get(name);
  }

  assertFresh(name: string, now: string, changedBy = "the person may have edited it in the app, or a note was added") {
    const seen = this.text.get(name);
    if (seen === undefined) throw new SessionError(`Read ${name} with read_file before changing it, so the change is made on the text as it is.`);
    if (seen !== now) throw new SessionError(`${name} changed since you last read it (${changedBy}): read it again, then make the change.`);
  }
}

/** Base64 of bytes, in a browser or in Node. */
export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromBase64(text: string): Uint8Array {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
