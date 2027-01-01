// What a slicer made of a part, read back from its G-code: every extrusion as a segment with its feature type (OrcaSlicer's `;TYPE:` — outer wall, bridge, overhang wall, brim…), its layer and line width. Used to check the printability checks against a real slicer (src/node/orca.ts).
//
// Reads what OrcaSlicer, PrusaSlicer and Bambu Studio write: absolute X/Y (G90), relative or absolute E (M83/M82, G92 resets), `;Z:` for the height a layer prints at (the G1 Z moves include z-hops), `;HEIGHT:` and `;WIDTH:` for its thickness and line width. Arcs (G2/G3) are not read: slice with arc fitting off.

export interface Extrusion {
  type: string;
  /** Top of the layer it is in, mm. */
  z: number;
  /** Layer thickness, mm. */
  height: number;
  width: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Filament pushed, mm. */
  e: number;
}

export interface SlicedPrint {
  extrusions: Extrusion[];
  /** Layer tops, in print order. */
  layers: number[];
  /** Filament per feature type, mm. */
  byType: Record<string, number>;
}

/** Feature types that are not the part: what a slicer adds around or under it. */
export const NOT_THE_PART = /^(skirt|brim|support|support interface|support transition|prime tower|wipe tower|custom|wipe|tree support)/i;

export function parseGcode(text: string): SlicedPrint {
  const extrusions: Extrusion[] = [];
  const layers: number[] = [];
  const byType: Record<string, number> = {};
  let relativeE = false;
  let x = 0, y = 0, e = 0;
  let z = 0, height = 0, width = 0.4, type = "";
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith(";")) {
      if (line.startsWith(";TYPE:")) type = line.slice(6).trim();
      else if (line.startsWith(";Z:")) {
        z = Number(line.slice(3));
        if (layers[layers.length - 1] !== z) layers.push(z);
      } else if (line.startsWith(";HEIGHT:")) height = Number(line.slice(8));
      else if (line.startsWith(";WIDTH:")) width = Number(line.slice(7));
      continue;
    }
    const code = line.split(/[\s;]/, 1)[0];
    if (code === "M83") relativeE = true;
    else if (code === "M82") relativeE = false;
    else if (code === "G92") {
      const ev = word(line, "E");
      if (ev !== null) e = ev;
    } else if (code === "G1" || code === "G0") {
      const nx = word(line, "X") ?? x;
      const ny = word(line, "Y") ?? y;
      const ev = word(line, "E");
      const pushed = ev === null ? 0 : relativeE ? ev : ev - e;
      if (ev !== null && !relativeE) e = ev;
      if (pushed > 0 && (nx !== x || ny !== y)) {
        extrusions.push({ type, z, height: height || z, width, x0: x, y0: y, x1: nx, y1: ny, e: pushed });
        byType[type] = (byType[type] ?? 0) + pushed;
      }
      x = nx;
      y = ny;
    }
  }
  return { extrusions, layers, byType };
}

function word(line: string, letter: string): number | null {
  const m = line.match(new RegExp(`(?:^|\\s)${letter}(-?\\d*\\.?\\d+)`));
  return m ? Number(m[1]) : null;
}
