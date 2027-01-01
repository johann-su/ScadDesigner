// Small shared controls.

import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { inkOn, noteColor, rgbHex } from "@/core/colormap";

export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
  disabledValues = [],
}: {
  label: string;
  value: T;
  options: { value: T; label: string; title?: string }[];
  onChange(v: T): void;
  disabled?: boolean;
  disabledValues?: T[];
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label} data-disabled={disabled || undefined}>
      <span className="segmented-label">{label}</span>
      {options.map((o) => (
        <button
          key={o.value}
          role="radio"
          aria-checked={o.value === value}
          className={o.value === value ? "is-on" : undefined}
          title={o.title}
          disabled={disabled || disabledValues.includes(o.value)}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="panel-section">
      <header className="panel-section-head">
        <h2>{title}</h2>
        {aside}
      </header>
      {children}
    </section>
  );
}

export function mm(v: number, digits = 2): string {
  return `${v.toFixed(digits)} mm`;
}

/** A note's colour, for its pins and badges (a done note is grey instead, by its class). */
export function noteStyle(id: number): CSSProperties {
  const c = noteColor(id);
  return { "--pin": rgbHex(c), "--pin-ink": rgbHex(inkOn(c)) } as CSSProperties;
}

const SPLIT_STEP = 16;

function readSize(key: string): number | null {
  try {
    const saved = Number(localStorage.getItem(key));
    return saved > 0 ? saved : null;
  } catch {
    return null;
  }
}

function keepSize(key: string, size: number | null) {
  try {
    if (size === null) localStorage.removeItem(key);
    else localStorage.setItem(key, String(Math.round(size)));
  } catch {
    // Private mode or quota: the size just isn't remembered.
  }
}

/**
 * A drag handle on the right or top edge of its parent (which must be positioned) that sets the parent's width or height. Dragging it, or the arrow keys toward and away from the parent (Shift for bigger steps), set `variable` to a size in px on the grid the parent sits in; the stylesheet clamps it. The size it lands on is what is kept, in localStorage under `storageKey`, so a drag past the limit leaves no slack to drag back through. A remembered size is applied as saved, so a small window on load doesn't shrink it for later. Double-click goes back to the stylesheet's default.
 */
export function Splitter({ edge, variable, storageKey, label }: { edge: "right" | "top"; variable: string; storageKey: string; label: string }) {
  const handle = useRef<HTMLDivElement>(null);
  const size = useRef<number | null>(null);
  const drag = useRef<{ grab: number; at: number; moved: boolean } | null>(null);
  const frame = useRef(0);
  const [dragging, setDragging] = useState(false);
  const [share, setShare] = useState<number>();

  const horizontal = edge === "right";
  const along = (r: DOMRect) => (horizontal ? r.width : r.height);
  const pointer = (e: PointerEvent) => (horizontal ? e.clientX : e.clientY);
  // Read from the DOM, not refs: the parent's ref isn't attached yet when this mounts.
  const pane = () => handle.current?.parentElement ?? null;
  const grid = () => pane()?.parentElement ?? null;

  const resize = (next: number | null, settle: boolean) => {
    const root = grid();
    const el = pane();
    if (!root || !el) return;
    if (next === null) root.style.removeProperty(variable);
    else root.style.setProperty(variable, `${Math.round(next)}px`);
    const landed = along(el.getBoundingClientRect());
    if (next !== null && settle && Math.abs(landed - next) >= 1) root.style.setProperty(variable, `${Math.round(landed)}px`);
    size.current = next === null ? null : settle ? landed : next;
  };

  useLayoutEffect(() => {
    resize(readSize(storageKey), false);
    // The share the handle announces follows drags and window resizes alike.
    const el = pane();
    const root = grid();
    if (!el || !root) return;
    const measure = () => setShare(Math.round((along(el.getBoundingClientRect()) / along(root.getBoundingClientRect())) * 100));
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    watch.observe(root);
    return () => {
      watch.disconnect();
      cancelAnimationFrame(frame.current);
    };
  }, []);

  const follow = () => {
    frame.current = 0;
    const d = drag.current;
    const el = pane();
    if (!d || !el) return;
    const r = el.getBoundingClientRect();
    resize(horizontal ? d.at - d.grab - r.left : r.bottom - (d.at - d.grab), true);
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    const el = pane();
    if (e.button !== 0 || !el) return;
    // No text selection or focus change in the editor while dragging.
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    // Where on the handle it was grabbed, so the edge doesn't jump to the pointer.
    const r = el.getBoundingClientRect();
    drag.current = { grab: pointer(e) - (horizontal ? r.right : r.top), at: pointer(e), moved: false };
    setDragging(true);
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    d.at = pointer(e);
    d.moved = true;
    frame.current ||= requestAnimationFrame(follow);
  };

  // Fires on pointerup and pointercancel alike.
  const onLostPointerCapture = () => {
    const d = drag.current;
    if (!d) return;
    cancelAnimationFrame(frame.current);
    if (d.moved) {
      follow();
      keepSize(storageKey, size.current);
    }
    drag.current = null;
    setDragging(false);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const grow = horizontal ? { ArrowRight: 1, ArrowLeft: -1 } : { ArrowUp: 1, ArrowDown: -1 };
    const dir = grow[e.key as keyof typeof grow] ?? 0;
    const el = pane();
    if (!dir || !el) return;
    e.preventDefault();
    resize(along(el.getBoundingClientRect()) + dir * SPLIT_STEP * (e.shiftKey ? 4 : 1), true);
    keepSize(storageKey, size.current);
  };

  const onDoubleClick = () => {
    resize(null, false);
    keepSize(storageKey, null);
  };

  return (
    <div
      ref={handle}
      className={`splitter is-${edge}${dragging ? " is-dragging" : ""}`}
      role="separator"
      aria-orientation={horizontal ? "vertical" : "horizontal"}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={share}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onLostPointerCapture={onLostPointerCapture}
      onKeyDown={onKeyDown}
      onDoubleClick={onDoubleClick}
    />
  );
}
