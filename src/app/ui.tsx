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

function readWidth(key: string): number | null {
  try {
    const saved = Number(localStorage.getItem(key));
    return saved > 0 ? saved : null;
  } catch {
    return null;
  }
}

function keepWidth(key: string, width: number | null) {
  try {
    if (width === null) localStorage.removeItem(key);
    else localStorage.setItem(key, String(Math.round(width)));
  } catch {
    // Private mode or quota: the width just isn't remembered.
  }
}

/**
 * A drag handle on the right edge of its parent (which must be positioned) that sets the parent's width. Dragging it, or the arrow keys (Shift for bigger steps), set `variable` to a width in px on the grid the parent sits in; the stylesheet clamps it. The width it lands on is what is kept, in localStorage under `storageKey`, so a drag past the limit leaves no slack to drag back through. A remembered width is applied as saved, so a narrow window on load doesn't shrink it for later. Double-click goes back to the stylesheet's default.
 */
export function Splitter({ variable, storageKey, label }: { variable: string; storageKey: string; label: string }) {
  const handle = useRef<HTMLDivElement>(null);
  const width = useRef<number | null>(null);
  const drag = useRef<{ grab: number; x: number; moved: boolean } | null>(null);
  const frame = useRef(0);
  const [dragging, setDragging] = useState(false);
  const [share, setShare] = useState<number>();

  // Read from the DOM, not refs: the parent's ref isn't attached yet when this mounts.
  const pane = () => handle.current?.parentElement ?? null;
  const grid = () => pane()?.parentElement ?? null;

  const resize = (next: number | null, settle: boolean) => {
    const root = grid();
    const el = pane();
    if (!root || !el) return;
    if (next === null) root.style.removeProperty(variable);
    else root.style.setProperty(variable, `${Math.round(next)}px`);
    const landed = el.getBoundingClientRect().width;
    if (next !== null && settle && Math.abs(landed - next) >= 1) root.style.setProperty(variable, `${Math.round(landed)}px`);
    width.current = next === null ? null : settle ? landed : next;
  };

  useLayoutEffect(() => {
    resize(readWidth(storageKey), false);
    // The share the handle announces follows drags and window resizes alike.
    const el = pane();
    const root = grid();
    if (!el || !root) return;
    const measure = () => setShare(Math.round((el.getBoundingClientRect().width / root.getBoundingClientRect().width) * 100));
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
    if (d && el) resize(d.x - d.grab - el.getBoundingClientRect().left, true);
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    const el = pane();
    if (e.button !== 0 || !el) return;
    // No text selection or focus change in the editor while dragging.
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    // Where on the handle it was grabbed, so the edge doesn't jump to the pointer.
    drag.current = { grab: e.clientX - el.getBoundingClientRect().right, x: e.clientX, moved: false };
    setDragging(true);
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    d.x = e.clientX;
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
      keepWidth(storageKey, width.current);
    }
    drag.current = null;
    setDragging(false);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const dir = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
    const el = pane();
    if (!dir || !el) return;
    e.preventDefault();
    resize(el.getBoundingClientRect().width + dir * SPLIT_STEP * (e.shiftKey ? 4 : 1), true);
    keepWidth(storageKey, width.current);
  };

  const onDoubleClick = () => {
    resize(null, false);
    keepWidth(storageKey, null);
  };

  return (
    <div
      ref={handle}
      className={`splitter${dragging ? " is-dragging" : ""}`}
      role="separator"
      aria-orientation="vertical"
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
