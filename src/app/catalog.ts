// Wiring for a catalog launch (print-vault's apps): read the launch link, load the file it hands over, and save back. The rules live in src/core/catalog; this file only connects them to the store and the page.

import { useApp, type CatalogState } from "./store";
import { loadScadFile, openTargetFile, saveScad } from "./actions";
import { fileNameFromUrl, readLaunch, roleForFile } from "@/core/catalog/launch";
import { describe, saveWithRecovery, type CatalogError, type CatalogSession, type SaveMode } from "@/core/catalog/client";
import { afterSave, filenameForTitle, saveChoices } from "@/core/catalog/session";

const set = useApp.setState;
const get = useApp.getState;

// Per tab, so a reload keeps the connection. The link is a credential for one catalog session; sessionStorage dies with the tab, and the link itself expires within hours.
const SESSION_KEY = "scad-designer:catalog";

const fetchFn = (url: string, init?: RequestInit) => fetch(url, init);

function patch(update: Partial<CatalogState>) {
  const current = get().catalog ?? { session: null, status: "connecting" as const, message: null, savedAt: null, dialog: false };
  set({ catalog: { ...current, ...update } });
}

function remember(session: CatalogSession | null) {
  try {
    if (session) sessionStorage.setItem(SESSION_KEY, session.returnUrl);
    else sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // Storage off: the connection just doesn't survive a reload.
  }
}

function recall(): string | null {
  try {
    return sessionStorage.getItem(SESSION_KEY);
  } catch {
    return null;
  }
}

function explain(error: CatalogError): Partial<CatalogState> {
  if (error.status === 401) {
    return { status: "expired", message: "The catalog link has expired. Open ScadDesigner from the catalog again to keep saving there." };
  }
  if (error.status === 403) return { status: "expired", message: error.message };
  return { status: "error", message: error.message };
}

let started = false;

/** Called once on load. A launch link replaces any connection this tab had; without one, the tab's last connection is picked up again. */
export async function initCatalog(): Promise<void> {
  if (started) return;
  started = true;

  const { launch, hash, search } = readLaunch(window.location);
  const launched = launch.openUrl !== null || launch.returnUrl !== null;
  if (launched) history.replaceState(history.state, "", `${location.pathname}${search}${hash}`);
  const returnUrl = launched ? launch.returnUrl : recall();
  if (launched && !launch.returnUrl) remember(null);

  if (launch.openUrl) await openFromCatalog(launch.openUrl);
  if (returnUrl) await connect(returnUrl);
}

async function openFromCatalog(url: string): Promise<void> {
  let res: Response;
  try {
    res = await fetch(url, { credentials: "omit", cache: "no-store" });
  } catch {
    return patch({ status: "error", message: "Couldn't fetch the file from the catalog" });
  }
  if (!res.ok) {
    return patch({ status: "error", message: `Couldn't open the file from the catalog (${res.status}). Its link works for 10 minutes: open it from the catalog again.` });
  }
  const name = fileNameFromUrl(res.url || url);
  const role = roleForFile(name);
  if (role === "source") await loadScadFile(new File([await res.text()], name));
  else if (role === "target") await openTargetFile(new File([await res.arrayBuffer()], name));
  else patch({ status: "error", message: `ScadDesigner can't open ${name}: it reads .scad sources and STL, 3MF or OBJ meshes` });
}

async function connect(returnUrl: string): Promise<void> {
  patch({ status: "connecting", message: null });
  const result = await describe(returnUrl, fetchFn);
  if ("status" in result) {
    remember(null);
    return patch({ session: null, ...explain(result) });
  }
  remember(result);
  // A file that failed to open keeps its message; the connection itself is fine.
  patch({ session: result, status: "ready", message: get().catalog?.status === "error" ? get().catalog!.message : null });
}

export function openSaveDialog(open = true) {
  if (get().catalog) patch({ dialog: open });
}

/** Saves the main source to the catalog. `mode` defaults to the first of saveChoices. */
export async function saveToCatalog(mode?: SaveMode, title?: string): Promise<void> {
  const { catalog, files, main } = get();
  const session = catalog?.session;
  if (!session || catalog.status === "saving") return;
  const choice = mode ?? saveChoices(session)[0];
  if (!choice) return;

  // A new version keeps the catalog file's name; a new model is named after its title; an added file after the workspace's file.
  const filename =
    choice === "replace" && session.file ? session.file.filename : choice === "new" ? filenameForTitle(title ?? "", main) : main;
  patch({ status: "saving", message: null, dialog: false });
  const result = await saveWithRecovery(session, { filename, body: files[main] ?? "", mode: choice, title }, fetchFn);
  if ("status" in result) return patch(explain(result));

  const next = afterSave(session, result);
  remember(next);
  set({ unsaved: false });
  patch({ session: next, status: "ready", savedAt: Date.now() });
  // The catalog is the authority on what the next save may do; refresh quietly, keeping what we have if it can't be reached.
  const fresh = await describe(next.returnUrl, fetchFn);
  if (!("status" in fresh) && get().catalog?.session?.returnUrl === next.returnUrl) patch({ session: fresh });
}

/** Ctrl/Cmd+S: with a catalog connection, save there (asking first unless it's a plain new version); otherwise save to disk as before. */
export function saveShortcut(): void {
  const session = get().catalog?.session;
  if (!session) return void saveScad();
  const choices = saveChoices(session);
  if (choices.length === 1 && choices[0] !== "new") return void saveToCatalog(choices[0]);
  if (choices[0] === "replace") return void saveToCatalog("replace");
  openSaveDialog();
}
