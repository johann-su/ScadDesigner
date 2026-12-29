// What "Save to catalog" should do, given where the session stands. Pure; the catalog's own rules (which modes it accepts) arrive in `session.modes`.

import type { CatalogSession, SaveMode, SaveResult } from "./client";

const isScad = (name: string) => name.toLowerCase().endsWith(".scad");

/**
 * The save options to offer, the default first:
 * - started from the Apps page and not saved yet → a new model;
 * - the catalog's file is OpenSCAD source (opened from the catalog, or saved earlier this session) → a new version of it, or a separate model;
 * - the catalog's file is something else, typically the mesh opened as the target → add the source next to it, or a separate model. Replacing a scan with code would lose the scan.
 */
export function saveChoices(session: CatalogSession): SaveMode[] {
  const wanted: SaveMode[] = !session.model
    ? ["new"]
    : session.file && isScad(session.file.filename)
      ? ["replace", "new"]
      : ["add", "new"];
  return wanted.filter((mode) => session.modes.includes(mode));
}

/** The session after a save: the catalog's new link, and the source just saved as what the next replace swaps out. Modes are re-read from the catalog afterwards; until then, a saved model accepts add and replace. */
export function afterSave(session: CatalogSession, result: SaveResult): CatalogSession {
  const savedSource = result.file.kind === "model";
  return {
    ...session,
    returnUrl: result.returnUrl,
    model: result.model,
    file: savedSource ? { id: result.file.id, filename: result.file.filename } : session.file,
    modes: ["add", "replace"],
  };
}

/** A filename for the first save of a new model, from its title: the workspace's own name is usually just "main.scad". */
export function filenameForTitle(title: string, fallback: string): string {
  const base = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return base ? `${base}.scad` : fallback;
}
