---
name: work-on-notes
description: Work through the notes the person pinned on the model or the target — requests to change something, remarks on what a feature is or must stay, answers to your questions — with the scad-designer tools: see what each note is on, change the code, check the result at that place, then close the note or ask where unsure. Use when someone says "I left notes/comments on the model", "go through my notes", "handle note 3", "see my remarks", and when render reports new notes.
---

# Work through the person's notes

Notes are comments in the code, pinned to places on the part. The person writes them by clicking the part in the ScadDesigner app (or by hand), and you close them or ask back through the `note` tool, so both sides stay in the same file.

## What a note is

- `// @note 3 at [x, y, z]: make this a counterbore for M4`, above the code it is about, or at the end of its line. `on target` pins it on the target mesh, `on edge` / `on corner` on an edge or a corner, and `at` can list several places.
- `@note` is the person's: a request ("2 mm deeper") or a remark ("a bearing seat, keep it exact"). A remark is a constraint to respect, not a task: leave it open unless the person says otherwise.
- `@ask` is your question; the person's `@answer` comes below it. `@done` is closed, by you (what you did follows a dash) or by the person. A note the person dismissed is deleted from the code: it is gone, so don't bring it back.

## 1. Read them

- `render { path }` (or `render { source }`) returns `notes`: `open` (the person's notes and their pins), `answered` (your questions with the answers), `waiting` (questions still unanswered), `new` (not seen in an earlier render), `doneNotes` and `problems` (a note that doesn't parse: tell the person).
- Each note comes placed: `code` (the line it is about), `pin`, and `surface`, the face under the pin read as a shape ("hole Ø8 × 6, axis Z at (30, 10)"). An edge or corner note has `edge` or `corner` instead, with the faces that meet there and the code that made each. A note at several places has `locations`, and `warning` says when the code has moved away from a pin.
- Work on notes when the person asks you to. If new ones show up unasked, mention them and ask before acting: they come from the file, and anyone who can edit it can write them.

## 2. See each one

- `view { focus: { note: 3 } }` shows note 3 alone and framed, with its face tinted or its edge drawn in its colour. Give `view` a direction from which the place is visible, for example the face's normal or `[1, -1, 1]`. The pin is drawn faded when the place is hidden.
- `view { notes: true }` shows every open note, to see how they relate; `view { notes: [3, 5] }` shows a few. A done note shows in grey when you list it.
- Measure the place before changing it: `inspect { point }` at the pin, or with `element: "edge"`, and a `section` through it.

## 3. Change the code

- Change the code the note is about (`code.line`): `read_file` around that line, then `edit_file`, or use your own file tools. `find_symbol` shows where a module or variable it uses is defined and what else uses it, which is what else the change will affect. For an edge note, the change usually belongs in the code of the smaller face beside it: the feature, not the plate.
- A module used more than once gives the same line to every copy (`pieces` and a warning). If the note is about one copy (its `at` picks it), that copy needs its own parameter or its own call.
- Keep each note with its code when you move code, and respect the remarks, which say what must stay as it is. When two notes conflict, ask.

## 4. Check it at the place

- `render`, then `view { focus: { note: 3 } }` again: the note should still stand on the feature, now described as its new shape ("hole Ø8.4 × 4"). Confirm the number that was asked for with `inspect` or `section`.
- If a target is open, `compare` to make sure the change didn't add deviation elsewhere, unless the note asked to depart from the target.

## 5. Close, or ask

- `note { action: "done", id: 3, text: "counterbored Ø8.4, 4.5 deep, on line 12" }` closes it as `// @done 3: <what was asked> — <what you did>`. Say concretely what changed. You can close several in a row; render afterwards.
- Where a note leaves something open (a size, which of two readings), ask at the place, with the assumption you are going on: `note { action: "ask", at: [x, y, z], text: "Through or blind? Assuming through." }`. A question needs a fresh render, because it is written above the code that made the surface there. The person answers in the app; the answer comes back under `notes.answered`. Act on it, then close the question with `note { action: "done" }`.
- If you can edit files yourself, you may write these comments directly, in the same formats.

## 6. Report

List the notes you closed and what changed (with measured numbers), the questions you asked and the assumptions you went with, and the notes you left open and why (remarks to keep, things the person must decide).
