// A client for a catalog's save-back endpoint (print-vault's "apps" contract, version 1): `GET {returnUrl}` describes where a save would go, `POST {returnUrl}?filename=…&mode=new|add|replace[&title=…]` with the file's bytes saves it. Contract: print-vault's docs/integrations/apps.mdx. Pure apart from the injected fetch, so the rules are unit-tested against stubs.

export const CONTRACT_VERSION = 1;

export type SaveMode = "new" | "add" | "replace";

export interface CatalogModel {
  id: string;
  title: string;
  url?: string;
}

export interface CatalogFile {
  id: string;
  filename: string;
}

/** Where saves go. `returnUrl` changes after every save: the catalog hands back one aimed at the file just saved. */
export interface CatalogSession {
  returnUrl: string;
  appName: string | null;
  /** Null until the first save of a session started from the catalog's Apps page creates the model. */
  model: CatalogModel | null;
  /** What a replace would swap out. */
  file: CatalogFile | null;
  /** The modes the catalog accepts right now. */
  modes: SaveMode[];
  expiresAt: string | null;
}

export interface CatalogError {
  status: number;
  code: string;
  message: string;
  /** On a repeat mode=new: the model this session already created, and the link to keep saving into it. */
  continueWith?: { returnUrl: string; model: CatalogModel };
}

export interface SavedFile {
  id: string;
  filename: string;
  kind: string;
}

export interface SaveResult {
  created: boolean;
  file: SavedFile;
  model: CatalogModel;
  returnUrl: string;
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

const MODES: readonly SaveMode[] = ["new", "add", "replace"];

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

function model(v: unknown): CatalogModel | null {
  if (!isRecord(v) || typeof v.id !== "string") return null;
  return { id: v.id, title: typeof v.title === "string" ? v.title : "Untitled", ...(typeof v.url === "string" ? { url: v.url } : {}) };
}

function file(v: unknown): CatalogFile | null {
  if (!isRecord(v) || typeof v.id !== "string" || typeof v.filename !== "string") return null;
  return { id: v.id, filename: v.filename };
}

async function readBody(res: Response): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await res.json();
    return isRecord(body) ? body : null;
  } catch {
    return null;
  }
}

function errorFrom(res: Response, body: Record<string, unknown> | null): CatalogError {
  const message =
    typeof body?.error === "string"
      ? body.error
      : res.status === 0
        ? "The catalog couldn't be reached"
        : `The catalog answered ${res.status}`;
  const error: CatalogError = { status: res.status, code: typeof body?.code === "string" ? body.code : "error", message };
  const continueModel = model(body?.model);
  if (typeof body?.returnUrl === "string" && continueModel) {
    error.continueWith = { returnUrl: body.returnUrl, model: continueModel };
  }
  return error;
}

// Within version 1 the contract only grows, so unknown fields are ignored. A catalog that answers another version is one this build doesn't know how to talk to.
function versionError(body: Record<string, unknown> | null): CatalogError | null {
  if (body?.version === CONTRACT_VERSION) return null;
  return {
    status: 0,
    code: "unsupported_version",
    message: `This catalog speaks a different save-back version (${String(body?.version ?? "none")}); ScadDesigner speaks ${CONTRACT_VERSION}`,
  };
}

async function call(fetchFn: Fetch, url: string, init?: RequestInit): Promise<Response | CatalogError> {
  try {
    return await fetchFn(url, { ...init, credentials: "omit", cache: "no-store" });
  } catch {
    return { status: 0, code: "network", message: "The catalog couldn't be reached" };
  }
}

export async function describe(returnUrl: string, fetchFn: Fetch): Promise<CatalogSession | CatalogError> {
  const res = await call(fetchFn, returnUrl);
  if (!(res instanceof Response)) return res;
  const body = await readBody(res);
  if (!res.ok) return errorFrom(res, body);
  const unsupported = versionError(body);
  if (unsupported || !body) return unsupported ?? errorFrom(res, body);
  return {
    returnUrl,
    appName: isRecord(body.app) && typeof body.app.name === "string" ? body.app.name : null,
    model: model(body.model),
    file: file(body.file),
    modes: Array.isArray(body.modes) ? MODES.filter((m) => (body.modes as unknown[]).includes(m)) : [],
    expiresAt: typeof body.expiresAt === "string" ? body.expiresAt : null,
  };
}

export interface SaveInput {
  filename: string;
  body: Blob | Uint8Array | string;
  mode: SaveMode;
  /** The new model's title (mode=new). */
  title?: string;
}

export async function save(returnUrl: string, input: SaveInput, fetchFn: Fetch): Promise<SaveResult | CatalogError> {
  const url = new URL(returnUrl);
  url.searchParams.set("filename", input.filename);
  url.searchParams.set("mode", input.mode);
  if (input.mode === "new" && input.title?.trim()) url.searchParams.set("title", input.title.trim());
  const body = typeof input.body === "string" ? new Blob([input.body], { type: "application/octet-stream" }) : input.body;
  const res = await call(fetchFn, url.href, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: body as BodyInit });
  if (!(res instanceof Response)) return res;
  const data = await readBody(res);
  if (!res.ok) return errorFrom(res, data);
  const unsupported = versionError(data);
  const saved = file(data?.file);
  const savedModel = model(data?.model);
  if (unsupported) return unsupported;
  if (!saved || !savedModel || typeof data?.returnUrl !== "string") return errorFrom(res, data);
  return {
    created: data.created === true,
    file: { ...saved, kind: typeof (data.file as Record<string, unknown>).kind === "string" ? String((data.file as Record<string, unknown>).kind) : "model" },
    model: savedModel,
    returnUrl: data.returnUrl,
  };
}

/** Saves, recovering from the one conflict that has a known fix: a repeat mode=new (its first attempt went through but the answer was lost) is answered with the model already created, so the save goes there as a new version instead. */
export async function saveWithRecovery(
  session: CatalogSession,
  input: SaveInput,
  fetchFn: Fetch,
): Promise<SaveResult | CatalogError> {
  const first = await save(session.returnUrl, input, fetchFn);
  if (!("status" in first) || first.status !== 409 || input.mode !== "new" || !first.continueWith) return first;
  return save(first.continueWith.returnUrl, { ...input, mode: "replace" }, fetchFn);
}
