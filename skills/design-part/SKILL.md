---
name: design-part
description: Design a new part in OpenSCAD from a description (dimensions in words, a sketch, a photo, "something that holds X") with the scad-designer tools, or change an existing design, and check it with renders, pictures, sections and measurements before calling it done. Use for "make/design/model/create a bracket, holder, enclosure, adapter, spacer, lid, clip…", for changing a .scad to new requirements, and whenever a part has to be built without a mesh to copy.
---

# Design a part from a description

The loop is: pin down the requirements, write parametric code, render, look at it from several sides, measure it against the requirements, fix, repeat. There is no target mesh to compare against, so the checking is yours: pictures show what you built, sections and `inspect` tell you its sizes.

## 1. Pin down what is asked

- List every dimension that matters and where it comes from: the object it fits (a 32 mm can needs a bore of about 32.6 mm), the fasteners (M3: 3.4 mm clearance hole, 5.5–6 mm head; M4: 4.5 mm, 7–8 mm head; countersinks 90°), the printer's bed.
- Where a missing dimension changes the design, choose a sensible value, say that you did, and make it a parameter. Ask only when a wrong guess would waste a print (which side mounts to the wall, inside or outside dimensions).
- Fits for printed parts: 0.2–0.3 mm per side for a sliding fit, about 0.1 mm for a press fit; small vertical holes print 0.1–0.2 mm undersize. Parts printed already assembled (a print-in-place hinge, a captive wheel) need 0.3–0.5 mm between them in every direction, under and over as well as around.
- Decide the frame: the part stands on Z = 0 in its print orientation, centred on X/Y or from a corner, whichever makes the numbers round.

## 2. Write the code

- Parameters first, with customizer comments and units: `bore = 32.6; // [20:0.1:60] inner diameter, mm`. Put derived values after `/* [Hidden] */`.
- Build with the operations a person would: `cube()`/`cylinder()` and `difference()` for plates and blocks, `linear_extrude()` of a 2D profile, `rotate_extrude()` for round parts, `hull()` for rounded plates and slots, modules for repeated features and `for` loops for patterns.
- Make cutters overshoot what they cut (start at -1, add 2 to the height), so no paper-thin skins are left.
- Set `$fn` on round features (48–96 for visible curves, at least 32 on holes) or `$fa = 2; $fs = 0.4;` at the top. The tools read a cylinder with fewer than 11 sides as a prism.
- Keep the code readable for the person who changes it later: one feature per module or block, named after what it is.
- Parts that go together (a box and its lid, a hinge's two leaves): one top-level statement per part, in its assembled place, with a comment above it naming the part (`// Lid`). Then each can be rendered and measured on its own.

Writing the code: with file tools of your own, write the .scad and call `render { path }`. Without them, send the first version as `render { source }` (or `write_file` a new file in an open project), then change it with `edit_file`: exact replacements of text you have read, each checked by OpenSCAD on the spot, so a syntax error comes back with its line before you render. `render {}` renders the change. `read_file` gives the final code to hand over.

## 3. Render and look

- A target left open from an earlier task shows as an orange ghost in every picture: `close_target` first (`status` says whether one is open).
- `render`: fix every error first (they come with their line). Then check `bounds.size` against the overall size you meant, `watertight: true`, and `parts`: every feature you wrote should be there. A cutter missing from `parts` cut nothing, usually because it is misplaced or too short.
- `view` from `iso`, then the sides that show the features: `top` for holes in a plate, `front` or `right` for a profile, `bottom` to see the print surface. `view { view: [x, y, z] }` looks from any direction (the vector points from the part to the eye), for example `[1, -1, -0.4]` to look up into an overhang.
- Colours are per line of code: `legend.model` maps each colour to its line, so you can tell which code made which feature. `highlight_lines` dims everything else.
- Inside a hollow part or a mechanism: `view { cut: { axis: "y", at: 0 } }` cuts the picture open (everything past y = 0 is removed) and hatches the cut faces; `keep: "above"` keeps the other side, and `{ origin, normal }` cuts at any plane.
- Pictures are orthographic and have no scale. Judge shape and arrangement from them; read sizes from numbers.

## 4. Measure against the requirements

Check each requirement against the geometry, not against the code, because a value in the code can be overridden, transformed or cut away.

- `section { axis: "z", at: … }` across a plate gives its outline and every hole as a circle with centre and radius. A vertical cut (`axis: "x"` or `"y"`) through the middle of a feature shows wall thicknesses, counterbores, countersinks and cavities that no picture shows. Pass `max_points: 40` on complicated parts to keep the answer short.
- `inspect { point }` on a face tells you what it is ("hole Ø4.5 × 8, axis Z at (22, 15)"), `thickness` (the material behind it) and `across` (the gap in front of it, such as a slot's width or the clearance to the next wall). Measure a wall where nothing joins it, or the reading includes what is behind (a rib, a web). Take points from `bounds`, sections or `trace`.
- `trace { line }` gives the bounds of what one line makes; `trace { point }` says which line made a surface.

## 5. Check that it prints, at every size

- Model it in the orientation it prints, standing on Z = 0: that is the orientation the checks judge.
- `check_print` checks the part as it stands: a closed mesh, fits the printer, nothing starting in mid-air, enough contact with the bed, overhangs past 45° from vertical, walls under two extrusion lines and skins under two layers. Each problem comes with where it is and the code that made it, and `view { issues: true }` shows them. Fix the errors. Fix or explain the warnings: a 45° chamfer under an overhang, a teardrop or flat-topped horizontal hole, another orientation. Give it the person's printer (`build_volume`, `nozzle`, `layer_height`) when you know it.
- `check_parameters` renders the design across its customizer parameters and says which values break it, and which parameters do nothing. A range is a promise to whoever uses the customizer: fix the geometry or narrow the range. Remove or wire up a parameter with no effect, unless it only matters together with another. Give a range to each number it couldn't check.
- Walls of at least 1.2 mm are stronger than the 0.8 mm minimum the check allows; holes and pins that must fit need the clearances from step 1.
- Parts that move or fit together: `clearance` measures the room between the render's separate pieces (print-in-place), `clearance { parts: [12, 30] }` between the top-level statements on those lines (an assembly: rendered together, parts that overlap would merge into one), and `clearance { target: true }` against the part it must fit. Give `min_gap` the fit from step 1. Fix every pair that interferes or will fuse (under 0.1 mm), and every spot tighter than the fit: each comes with the code that made it and a `view` that shows it cut open, with overlaps in red.
- Fasteners can be reached: `inspect` on the face a screw head sits on; `across: null` means nothing is in front of it, so a screwdriver has a straight path.

## 6. Hand over

Report what you built and how it meets each requirement, with numbers measured from the geometry (section, inspect, bounds). List the parameters (name, default, what it changes), the assumptions you made, and anything to check on the first print. Give the final code, or its path. `export_model { path }` writes an STL when one is wanted.

## Notes from the person

The person may pin notes on the part as comments in the code (`// @note 3 at [x, y, z]: …`). `render` returns them under `notes`, placed on the geometry, and `view { focus: { note: 3 } }` shows one with what it is on lit up. Work on them when asked (the `work-on-notes` guide has the steps) and close each with `note { action: "done", id: 3, text: "…" }`. When you are unsure of something that has a place on the part, ask there instead of guessing silently: `note { action: "ask", at: [x, y, z], text: "6 or 6.35 thick? Assuming 6." }`.
