// A section as OpenSCAD 2D code: outlines unioned, holes subtracted, each loop written the way a person would — circle(d = …) for round holes, square() for rectangles, polygon() for the rest. Coordinates are the section's in-plane (u, v), which for a Z cut are plain X and Y, so the result drops into linear_extrude() as it is.

import type { LoopShape, Section } from "./section";

const num = (v: number) => {
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? "0" : String(r);
};

export function loopToScad(shape: LoopShape): string {
  switch (shape.kind) {
    case "circle": {
      const [x, y] = shape.center;
      const c = `circle(d = ${num(2 * shape.r)});`;
      return x === 0 && y === 0 ? c : `translate([${num(x)}, ${num(y)}]) ${c}`;
    }
    case "rectangle": {
      const [x0, y0] = shape.min;
      const [x1, y1] = shape.max;
      const sq = `square([${num(x1 - x0)}, ${num(y1 - y0)}]);`;
      return x0 === 0 && y0 === 0 ? sq : `translate([${num(x0)}, ${num(y0)}]) ${sq}`;
    }
    case "polygon":
      return `polygon([${shape.points.map(([x, y]) => `[${num(x)}, ${num(y)}]`).join(", ")}]);`;
  }
}

/** The whole section as one 2D expression. Nested islands inside holes are rare in a single cut and are listed as outlines. */
export function sectionToScad(section: Section): string {
  const outlines = section.loops.filter((l) => l.area >= 0 && l.closed);
  const holes = section.loops.filter((l) => l.area < 0 && l.closed);
  if (outlines.length === 0) return "// nothing cut";
  const body = outlines.length === 1 ? loopToScad(outlines[0].shape) : `union() {\n${outlines.map((l) => `    ${loopToScad(l.shape)}`).join("\n")}\n  }`;
  if (holes.length === 0) return body;
  return `difference() {\n  ${body}\n${holes.map((l) => `  ${loopToScad(l.shape)}`).join("\n")}\n}`;
}
