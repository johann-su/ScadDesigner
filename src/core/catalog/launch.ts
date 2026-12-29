// How a catalog launches ScadDesigner: a link with `#open=<fileUrl>` (a file to load) and/or `#save=<returnUrl>` (where to save back), as a print-vault admin registers it under Settings → Apps:
//
//   start URL  https://<scad-designer>/#save={returnUrl}
//   open URL   https://<scad-designer>/#open={fileUrl}&save={returnUrl}
//
// The fragment keeps both links out of server access logs; a query string works too. Pure, so the rules are unit-tested; src/app/catalog.ts wires it to the page.

import { MESH_EXTENSIONS } from "../mesh/load";

export interface Launch {
  /** A file to fetch: `.scad` becomes the source, a mesh the target. Its link works for a few minutes. */
  openUrl: string | null;
  /** The catalog's save-back endpoint for this session. */
  returnUrl: string | null;
}

const PARAMS = ["open", "save"] as const;

function httpUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

/** Reads the launch parameters and returns the fragment and query with them removed, so the links (the save link is a credential) don't linger in the address bar, history or bookmarks. Other parameters are kept. */
export function readLaunch(location: { hash: string; search: string }): {
  launch: Launch;
  hash: string;
  search: string;
} {
  const hash = new URLSearchParams(location.hash.replace(/^#/, ""));
  const search = new URLSearchParams(location.search.replace(/^\?/, ""));
  const pick = (name: (typeof PARAMS)[number]) => httpUrl(hash.get(name) ?? search.get(name));
  const launch = { openUrl: pick("open"), returnUrl: pick("save") };
  for (const name of PARAMS) {
    hash.delete(name);
    search.delete(name);
  }
  const rest = (p: URLSearchParams, prefix: string) => (p.size ? `${prefix}${p}` : "");
  return { launch, hash: rest(hash, "#"), search: rest(search, "?") };
}

/** The opened file's name: the catalog's file links end in the filename. */
export function fileNameFromUrl(url: string): string {
  const last = new URL(url).pathname.split("/").filter(Boolean).pop() ?? "";
  try {
    return decodeURIComponent(last) || "file";
  } catch {
    return last || "file";
  }
}

/** What an opened file becomes in the workspace; null when ScadDesigner can't read it (STEP, say). */
export function roleForFile(name: string): "source" | "target" | null {
  const lower = name.toLowerCase();
  if (lower.endsWith(".scad")) return "source";
  if (MESH_EXTENSIONS.some((ext) => lower.endsWith(ext))) return "target";
  return null;
}
