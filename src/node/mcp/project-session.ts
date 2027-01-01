// The project the agent works on, for the MCP tools that read and edit its code: the .scad file rendered from disk (and its folder, where the files it includes live), or the code passed to render as source, kept in memory. Files are named relative to the project folder.
//
// What it guards, as coding tools do: reads and writes stay inside the project folder (no "..", no symlink out of it), only .scad files are written, and a file is edited only when the agent has read it and it has not changed since — the person may be editing the same file in the browser, and an edit on top of text the agent never saw would undo theirs.

import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { loadProjectFromDisk } from "@/node/project-files";
import type { Project } from "@/engine/pipeline";

export class SessionError extends Error {}

const READABLE = /\.(scad|json|csv|dat|txt|svg|dxf)$/i;
const WRITABLE = /\.scad$/i;
const MAX_LIST = 300;

export class ProjectSession {
  private disk: { main: string; root: string } | null = null;
  private inline: Project | null = null;
  /** Per file, the text the agent last read or wrote. */
  private seenText = new Map<string, string>();

  /** The main .scad file on disk, if the project is on disk. */
  get mainPath(): string | null {
    return this.disk?.main ?? null;
  }

  get root(): string | null {
    return this.disk?.root ?? null;
  }

  get inMemory(): boolean {
    return this.inline !== null;
  }

  hasProject(): boolean {
    return this.disk !== null || this.inline !== null;
  }

  /** A file on disk becomes the project (render { path }, or reading a file when there is none yet). */
  openDisk(main: string, root: string) {
    if (this.disk?.root !== root || this.inline) this.seenText.clear();
    this.disk = { main, root };
    this.inline = null;
  }

  /** Code passed as source becomes the project. The agent wrote it, so it counts as read. */
  openInline(project: Project) {
    this.disk = null;
    this.inline = project;
    this.seenText = new Map(Object.entries(project.files));
  }

  /** Open the project of a .scad file on disk without rendering it. */
  async openPath(path: string): Promise<void> {
    const loaded = await loadProjectFromDisk(resolve(path)).catch((err: Error) => {
      throw new SessionError(err.message);
    });
    this.openDisk(resolve(path), loaded.root);
  }

  /** The project as it is now, for render and the OpenSCAD check: read again from disk, or the code in memory. */
  async current(): Promise<Project> {
    if (this.inline) return this.inline;
    if (!this.disk) throw new SessionError("No project yet: render a .scad file (path) or code (source), or read a .scad file by its absolute path.");
    return loadProjectFromDisk(this.disk.main).catch((err: Error) => {
      throw new SessionError(err.message);
    });
  }

  /** A file argument as a project-relative name: the main file when none is given; an absolute path must be inside the project folder. */
  name(file?: string): string {
    if (this.inline) {
      const name = file ?? this.inline.main;
      if (isAbsolute(name) || name.split("/").includes("..")) throw new SessionError(`${name}: the project is code passed as source; its files are ${Object.keys(this.inline.files).join(", ")}.`);
      return name;
    }
    if (!this.disk) throw new SessionError("No project yet: render a .scad file (path) or code (source), or read a .scad file by its absolute path.");
    const { root, main } = this.disk;
    const abs = file === undefined ? main : isAbsolute(file) ? resolve(file) : resolve(root, file);
    if (abs !== root && !abs.startsWith(root + sep)) throw new SessionError(`${file} is outside the project folder ${root}. Render it to make it the project.`);
    return relative(root, abs).split(sep).join("/");
  }

  /** How to show a file to the agent: its absolute path on disk, its name in memory. */
  shown(name: string): string {
    return this.disk ? join(this.disk.root, name) : name;
  }

  async list(): Promise<string[]> {
    if (this.inline) return Object.keys(this.inline.files).sort();
    if (!this.disk) return [];
    const out: string[] = [];
    const walk = async (dir: string, depth: number) => {
      if (out.length >= MAX_LIST || depth > 5) return;
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (e.name.startsWith(".") || e.name === "node_modules") continue;
        const p = join(dir, e.name);
        if (e.isDirectory()) await walk(p, depth + 1);
        else if (e.isFile() && /\.scad$/i.test(e.name) && out.length < MAX_LIST) out.push(relative(this.disk!.root, p).split(sep).join("/"));
      }
    };
    await walk(this.disk.root, 0);
    return out;
  }

  /** A file's text; null when it doesn't exist. */
  async read(name: string): Promise<string | null> {
    if (!READABLE.test(name)) throw new SessionError(`${name}: only .scad and text data files (.json, .csv, .dat, .txt, .svg, .dxf) can be read.`);
    if (this.inline) return this.inline.files[name] ?? null;
    const path = await this.inside(name);
    if (!existsSync(path)) return null;
    const st = await stat(path);
    if (!st.isFile()) throw new SessionError(`${name} is not a file.`);
    return readFile(path, "utf8");
  }

  async write(name: string, text: string): Promise<void> {
    if (!WRITABLE.test(name)) throw new SessionError(`${name}: only .scad files can be written.`);
    if (this.inline) {
      this.inline = { ...this.inline, files: { ...this.inline.files, [name]: text } };
    } else {
      const path = await this.inside(name);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, text);
    }
    this.seenText.set(name, text);
  }

  /** The agent has now seen this text of the file. */
  seen(name: string, text: string) {
    this.seenText.set(name, text);
  }

  /** The agent no longer knows this file's text (it was changed by something it didn't read). */
  forget(name: string) {
    this.seenText.delete(name);
  }

  /** The text the agent last saw of the file, if any. */
  lastSeen(name: string): string | undefined {
    return this.seenText.get(name);
  }

  /** Refuse to change a file the agent hasn't read, or one that changed since it did. */
  assertFresh(name: string, now: string) {
    const seen = this.seenText.get(name);
    if (seen === undefined) throw new SessionError(`Read ${name} with read_file before changing it, so the change is made on the text as it is.`);
    if (seen !== now) throw new SessionError(`${name} changed since you last read it (the person may have edited it in the app, or a note was added): read it again, then make the change.`);
  }

  /** The absolute path of a project file, checked to resolve inside the project folder, symlinks included. */
  private async inside(name: string): Promise<string> {
    const root = await realpath(this.disk!.root);
    const path = resolve(this.disk!.root, name);
    // The nearest part of the path that exists decides where it really points.
    let probe = path;
    while (!existsSync(probe)) probe = dirname(probe);
    const real = await realpath(probe);
    if (real !== root && !real.startsWith(root + sep)) throw new SessionError(`${name} leads outside the project folder.`);
    return path;
  }
}
