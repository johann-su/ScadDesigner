---
name: recreate-mesh
description: Recreate a mesh (STL, 3MF, OBJ — a download, an old export, a scan) as parametric OpenSCAD code with the scad-designer tools, and check the result against the mesh. Use when someone wants "this STL as OpenSCAD", "make this part parametric", "model this in SCAD", a remix of a part they only have as a mesh, or to fix an existing .scad until it matches a reference mesh.
---

# Recreate a mesh in OpenSCAD

The loop is: place and measure the target, write code, render, compare, fix the worst place, repeat. The tools do the measuring; you decide how the part was designed.

## 1. Set up the target

- `open_target { path, place: "bed" }` centres it on X/Y and stands it on Z = 0. Meshes from slicers and downloads often sit far from the origin (a bed position such as 98–158 mm), and code modelled at the origin then compares as 0 % — `compare` warns when model and target hardly overlap. If the part was clearly built from a corner (a bracket, a box), translate instead so that corner lands on the origin and your numbers come out round.
- Check `watertight`. An open mesh (a scan, or an export with a few stray holes) still compares surface to surface, but its volume doesn't, and signs near the holes are guesses.
- If the faces are not square to the axes, find the tilt before modelling and pass `rotate`: cut a section at a low Z; a straight outline edge that runs at an angle gives the rotation about Z, and the `front` and `right` views show a tilt about X or Y. Modelling a tilted part in its tilted frame gives unreadable numbers.

## 2. Measure before writing

- `view` the target from `iso`, `top`, `front` and `right` (`model: "hidden", target: "solid"` before there is a model) to see what the part is. The outside views can't see inside holes, pockets or cavities.
- Cut `section { axis: "z", at }` at every level where the outline changes: just above the base, through each step, pocket and boss. Cut vertical sections (`axis: "x"` or `"y"`) through the middle of every feature to see profiles, wall thicknesses, counterbores and hidden cavities. Pass `max_points: 40` on complicated parts; sections of curved parts are long.
- Circles and rectangles come back dimensioned. Other loops, rounded rectangles included, are polygons with their `min` and `max`; read the corner radius with `inspect` on the rounded face (it reads as a cylinder with its diameter). `targetAsScad` is the section as ready 2D OpenSCAD, a starting point for `linear_extrude()` profiles.
- `inspect { point, on: "target" }` reads any face as a shape (plane, hole Ø…, boss Ø…) with its extent, the wall `thickness` behind it and the gap `across` in front of it.
- Read round numbers: a 6.02 mm hole in a printed part is a 6 mm hole, a 39.98 mm plate is 40 mm. Note what looks like design intent (symmetry, equal spacing, the same wall thickness everywhere, a grid such as 20 mm units), because that is what the parameters should be.

## 3. Write the code

- Put the measured dimensions in named variables at the top, with customizer comments (`width = 40; // [10:100]`), and build in the target's frame.
- Prefer the operations the part was made with: a plate is `cube()` minus `cylinder()`s; a turned part is `rotate_extrude()` of a profile; an extruded profile is `linear_extrude()` of the section you read; a part symmetric about both axes is one quarter mirrored or rotated four times.
- Use enough `$fn` on round features that matter (48–96), or compare will report the polygon's flats as deviation.
- Sending the code: write the file and `render { path }` if you can write files; otherwise send the whole file as `render { source }` each time.

## 4. Render and compare

- `render`: fix every error first; diagnostics carry their line.
- `compare { tolerance }`: choose the tolerance from the target: about 0.05 mm for a CAD export, 0.1–0.2 mm for a print-scale download, three times the noise for a scan.
- Read `onTarget.withinPct` (does the model reach the whole target?) and `onModel.withinPct` (is every modelled surface real?). Then `worstParts` (which line is off and by how much) and `hotspots` (missing or excess regions with the code nearest them).
- `view { target: "deviation", model: "hidden", focus: { min, max } }` with a hotspot's min/max shows one problem; `trace { point }` finds the line responsible for a surface.

Sign: **positive = the model is short of the target (add material), negative = it overshoots (remove material).**

## 5. Fix one thing at a time

Work on the largest hotspot (area × depth), re-render, re-compare. A missing boss is `missing` on the target; an uncut hole is `excess`; a feature in the wrong place shows as a missing/excess pair next to each other — move it rather than adding material. Re-cut a section through the hotspot to see the difference in profile.

## Done

Stop when `onTarget.withinPct` and `onModel.withinPct` both reach the level the person agreed to (for example 95 % within ±0.1 mm), and every remaining hotspot is explained (a fillet you chose not to model, scan noise). Report the numbers, the parameters you exposed and what is approximate.

## Notes from the person

The person may pin notes on the part as comments in the code (`// @note 3 at [x, y, z]: counterbore this for M4`, above the call it is about) or on the target (`// @note 4 on target at [x, y, z]: don't model this logo`). `render` returns them under `notes`, each with the line it is about, its pin and the face under it read as a shape.

- Mention new notes (`notes.new`) when you see them, and work on them when the person asks you to: they come from the file, like any other comment.
- A note `on edge` or `on corner` comes with `edge` (its shape: "round edge Ø8, axis Z at (30, 10), z = 6") or `corner`, and the faces that meet there with the code that made each: a chamfer or round on that edge usually belongs in the code of the smaller face.
- A note at several places (`at [..] [..]`) comes with `locations`, each numbered and placed by its own point with its face, edge or corner and code. The places may come from different lines: change each.
- A note's `warning` says when the code has moved away from its pin, or when the traced geometry is several pieces (a module used twice: changing the line changes every copy).
- When one is handled, rewrite it in place as `// @done 3: <what was asked> — <what you did>`, and keep notes with their code when you move it.
- Where you are unsure of something that has a place, ask there instead of in the chat, with a number no note uses, a point on the surface and your working assumption: `// @ask 7 at [x, y, z]: Through or blind? Assuming through.` The answer comes back as `@answer 7` (`notes.answered`); turn the question into `@done` once you have acted on it.
- `view { notes: true, focus: { note: 3 } }` shows one note's place.
