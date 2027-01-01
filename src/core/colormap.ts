// Colours shared by the 3D viewport and the headless images, so an agent's picture and the person's screen agree.

export type RGB = [number, number, number];

/**
 * Deviation colour: green inside ±tolerance, warming through yellow to red as the model falls short of the target (missing material, positive) and cooling through cyan to blue where it overshoots (excess, negative). `range` is the deviation shown at full red/blue.
 */
export function deviationColor(value: number, tolerance: number, range: number): RGB {
  const r = Math.max(range, tolerance * 1.01);
  if (Math.abs(value) <= tolerance) return [0.36, 0.74, 0.42];
  const t = Math.min(1, (Math.abs(value) - tolerance) / (r - tolerance));
  if (value > 0) return mix([0.95, 0.83, 0.3], [0.86, 0.2, 0.18], t);
  return mix([0.35, 0.78, 0.86], [0.18, 0.3, 0.85], t);
}

/** Distinct, readable colours for source tags (golden-angle hues); tag 0 (untraced) is grey. */
export function tagColor(tag: number): RGB {
  if (!tag) return [0.62, 0.63, 0.66];
  const hue = ((tag * 137.508) % 360) / 360;
  const sat = tag % 2 === 0 ? 0.55 : 0.68;
  const light = tag % 3 === 0 ? 0.52 : 0.6;
  return hslToRgb(hue, sat, light);
}

export function rgbHex([r, g, b]: RGB): string {
  const h = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0");
  return `#${h(r)}${h(g)}${h(b)}`;
}

/** One colour per note, by its number, the same at every place it is pinned: the Okabe–Ito palette (without its black), whose colours stay apart for colour-blind eyes, in an order that puts contrasting colours on neighbouring numbers. Shared by the viewport and the headless pictures, so the person and the agent see a note in the same colour. */
export const NOTE_PALETTE: RGB[] = ["#e69f00", "#0072b2", "#009e73", "#d55e00", "#cc79a7", "#56b4e9", "#f0e442"].map(
  (h) => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255] as RGB,
);

export function noteColor(id: number): RGB {
  const n = NOTE_PALETTE.length;
  return NOTE_PALETTE[(((Math.round(id) - 1) % n) + n) % n];
}

/** Dark or white, whichever reads on the colour (the headless pins choose the same way). */
export function inkOn([r, g, b]: RGB): RGB {
  return 0.3 * r + 0.59 * g + 0.11 * b > 0.55 ? [0.11, 0.13, 0.16] : [1, 1, 1];
}

export const MODEL_COLOR: RGB = [0.78, 0.79, 0.82];
export const TARGET_COLOR: RGB = [0.95, 0.55, 0.22];

function mix(a: RGB, b: RGB, t: number): RGB {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function hslToRgb(h: number, s: number, l: number): RGB {
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const ch = (t: number) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [ch(h + 1 / 3), ch(h), ch(h - 1 / 3)];
}
