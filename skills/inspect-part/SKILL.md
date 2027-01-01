---
name: inspect-part
description: Measure, inspect and compare parts with the scad-designer tools — overall size, hole diameters and positions, wall and floor thickness, gaps and clearances between parts, volume, the inside of mechanisms — and find what changed between two versions of a mesh, how a printed or scanned part differs from its model, or how far a .scad is from a reference. Use for "how thick/wide/big is…", "what size are the holes", "will these parts fit / move", "what changed between v1 and v2", "does this STL match my design", "check this model" and other questions answered with numbers and pictures rather than new code.
---

# Inspect, measure and compare parts

Answer with numbers you measured, each with how you measured it, and a picture where it helps. Don't estimate sizes from pictures: they are orthographic and have no scale.

## 1. Open what you're looking at

- A mesh: `open_target { path }` (STL, 3MF, OBJ). It returns the size, area, volume (closed meshes only) and whether it is watertight. Leave it where it is (no `place`) when the person's coordinates matter or when you will compare it with another file; `place: "bed"` gives a tidy frame for a part on its own.
- A .scad design: `render { path }` (or `render { source }`) makes it the model, with its size, volume and which line made what. `outline` lists its parameters, modules and what each file makes; `read_file` and `search` read the code.
- Two meshes (two versions, a scan and its CAD file): open the reference as the target and load the other as the model through OpenSCAD: `render { source: "import(\"/absolute/path/v2.stl\");" }`. Both stay in their file coordinates, so they line up as they were exported. Placing each one on its own would centre them on their own bounds, which shifts them apart as soon as their sizes differ.

## 2. Measure

- Overall size: `bounds` from `open_target` or `render`. Volume and area are there too; volume needs a closed mesh.
- Holes, outlines and steps: `section` through the feature. `section { axis: "z", at }` across a plate gives each round hole as a circle (diameter = 2 × r) with its centre, rectangles with their min/max, and other loops as polygons with their min/max. Cut just above a chamfer or countersink, or you measure the wrong diameter. A vertical section through a hole's axis shows counterbore and countersink depths. Pass `max_points: 40` on complicated parts.
- Any face: `inspect { point, on: "target" }` (or on the model) reads it as a shape: a plane with its normal and offset, a hole or boss with diameter, axis and length, or freeform. It also gives `thickness` (material behind the face, measured against its normal: a wall, a floor) and `across` (empty space in front of it, as across a hole or a slot or the gap to the next wall). With `element: "edge"` or `"corner"` it reads the nearest edge (straight or round, with its length or diameter) or corner.
- Gaps and interference between parts: `clearance` for the separate pieces of a render (a print-in-place mechanism), `clearance { parts: [12, 30] }` for an assembly's top-level statements, each rendered on its own, `clearance { target: true }` for a model against the mesh it must fit. Per pair: the smallest gap and where, the overlap's volume and extent if they interfere, and the spots tighter than `min_gap` (default 0.3 mm).
- The inside: `view { cut: { axis: "x", at: 12 } }` cuts the picture open at a plane and hatches the cut faces; `view { model: "parts", cut }` shows the parts `clearance` measured, each in its colour, with overlaps red. A `section` at the same plane gives the numbers.
- Whether it prints with filament (FDM): `check_print { on: "target" }` for a mesh (the model by default after a render): fits the printer, nothing floating, overhangs past 60°, walls too thin to print, a mesh that isn't closed, each with where it is.
- Get points to inspect from `bounds`, from section coordinates (for an axis cut, u and v are the two other axes in order: x-cut → (y, z), y-cut → (x, z), z-cut → (x, y)) or from a compare hotspot.
- Confirm a measurement a second way when it matters (a section and `inspect` should agree), and measure repeated features once each if they could differ.
- Round sensibly and say the precision. CAD exports and OpenSCAD renders put vertices on the true circle, so fitted diameters are nominal; a print or a scan carries its own error, often ±0.1–0.3 mm.

## 3. Compare

- `compare { tolerance }` measures the model against the target both ways: `onTarget` / `onModel` statistics, the volume missing and in excess (closed meshes), and `hotspots`, connected regions past the tolerance with their centre, extent, area, mean and peak deviation. Pick the tolerance from the data: 0.01–0.05 mm between two CAD versions, 0.2–0.3 mm for a print against its model.
- Sign, with the reference as the target and the newer version as the model: **positive / missing = the model lacks material the target has** (a hole added or enlarged, a wall thinned, a feature removed); **negative / excess = the model has material the target lacks** (a boss added, a hole filled or shrunk, a wall thickened). A missing/excess pair side by side is a feature that moved.
- Turn each hotspot into a described change: cut a section or `inspect` at its `center` in both the target and the model, and give the before and after numbers ("hole at (20, 20): Ø5.3 → Ø6.0").
- `view { target: "deviation", model: "hidden" }` colours the target by deviation (green within tolerance, yellow→red missing, cyan→blue excess); `focus: { min, max }` with a hotspot's extent zooms to it.
- If `compare` warns that the two hardly overlap, they are in different frames: fix the placement before reading anything else.

## 4. Report

Lead with the answer. Give the measurements as a short table (feature, value, how measured — "section z = 1: circle r 2.65 → Ø5.3"). For a comparison, list the changes, each with where it is and how big it is, then the overall numbers (within-tolerance share, volume difference). Say what you could not measure and why (an open mesh has no volume; a freeform surface has no single diameter).
