// The catalog connection in the top bar: where the design is saved, a Save button, and the dialog for the first save of a new model (or a choice between kinds of save). Shown only when a catalog launched ScadDesigner.

import { useEffect, useRef, useState } from "react";
import { useApp } from "../store";
import { openSaveDialog, saveToCatalog } from "../catalog";
import { saveChoices } from "@/core/catalog/session";
import type { CatalogSession, SaveMode } from "@/core/catalog/client";

function choiceLabel(mode: SaveMode, session: CatalogSession): string {
  if (mode === "replace") return `Save as a new version of ${session.file?.filename ?? "the file"}`;
  if (mode === "add") return `Add to “${session.model?.title ?? "the model"}”`;
  return "Save as a new model";
}

// Owns its title field; mounted only while the dialog is open, so it starts from a fresh default each time.
function SaveDialog({ session, main }: { session: CatalogSession; main: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const choices = saveChoices(session);
  const [title, setTitle] = useState(() => session.model?.title ?? main.replace(/\.scad$/i, "").replace(/[-_]+/g, " "));

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  return (
    <dialog ref={ref} className="catalog-dialog" onClose={() => openSaveDialog(false)} aria-labelledby="catalog-dialog-title">
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          void saveToCatalog(choices[0], title);
        }}
      >
        <h2 id="catalog-dialog-title">Save to the catalog</h2>
        {choices.includes("new") && (
          <label className="catalog-field">
            <span>Title for a new model</span>
            <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} autoFocus required={choices[0] === "new"} />
          </label>
        )}
        <div className="catalog-choices">
          {choices.map((mode, i) => (
            <button
              key={mode}
              type={i === 0 ? "submit" : "button"}
              className={i === 0 ? "button is-primary" : "button"}
              disabled={mode === "new" && !title.trim()}
              onClick={i === 0 ? undefined : () => void saveToCatalog(mode, title)}
            >
              {choiceLabel(mode, session)}
            </button>
          ))}
          <button type="button" className="button is-quiet" onClick={() => openSaveDialog(false)}>
            Cancel
          </button>
        </div>
      </form>
    </dialog>
  );
}

export function CatalogControls() {
  const catalog = useApp((s) => s.catalog);
  const main = useApp((s) => s.main);
  if (!catalog) return null;
  const { session, status, message, savedAt, dialog } = catalog;
  const choices = session ? saveChoices(session) : [];

  // The plain case saves straight away; a first save (it needs a title) or a choice opens the dialog.
  const onSave = () => {
    if (!session) return;
    if (choices[0] === "replace" || (choices.length === 1 && choices[0] === "add")) void saveToCatalog(choices[0]);
    else openSaveDialog();
  };

  return (
    <div className="catalog" aria-live="polite">
      <span className={`catalog-chip${status === "error" || status === "expired" ? " is-error" : ""}`} title={message ?? undefined}>
        {status === "connecting"
          ? "Connecting to the catalog…"
          : status === "saving"
            ? "Saving to the catalog…"
            : message
              ? message
              : session?.model
                ? (
                    <>
                      Catalog:{" "}
                      {session.model.url ? (
                        <a href={session.model.url} target="_blank" rel="noopener noreferrer">
                          {session.model.title} ↗
                        </a>
                      ) : (
                        session.model.title
                      )}
                      {savedAt && <span className="catalog-saved"> · saved {new Date(savedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>}
                    </>
                  )
                : session
                  ? "Catalog: not saved yet"
                  : "Not connected to the catalog"}
      </span>
      {session && choices.length > 0 && (
        <>
          <button className="button is-primary" onClick={onSave} disabled={status === "saving" || status === "connecting"} title="Save to the catalog (Ctrl/Cmd+S)">
            Save to catalog
          </button>
          {choices.length > 1 && choices[0] === "replace" && (
            <button className="button is-quiet" onClick={() => openSaveDialog()} disabled={status === "saving"} title="Save as a separate model instead">
              Save as…
            </button>
          )}
        </>
      )}
      {dialog && session && <SaveDialog session={session} main={main} />}
    </div>
  );
}
