---
name: export
description: >-
  Export a doc-canvas document to offline HTML (with a review round trip), PDF, Word or Markdown,
  after running the pre-export check. Use when the person types /doc-canvas:export.
argument-hint: '[path.md] [html|pdf|docx|md]'
disable-model-invocation: true
---

# Export

Arguments: `$ARGUMENTS`

## 1. Read the arguments

- The doc: the path given, or the doc the person has open. If several are open and none is named,
  ask which one.
- The format: `html` (the default), `pdf`, `docx` or `md`. The HTML copy is a single offline file
  that shows the doc with its comments and lets a reviewer without the plugin add comments, which
  come back with `/doc-canvas:review`.

## 2. Check first

Always call `check {path}` before exporting. Show what it finds as a short list grouped like this:

- **Blockers**: secrets such as tokens, keys or absolute local paths, broken links, images without
  alt text.
- **Open suggestions**: they are left out of the export (the text is as on disk) unless the person
  wants them in. For Word, `suggestions: "accepted"` applies them and `suggestions: "tracked"` makes
  them tracked changes to accept or reject in Word. The HTML copy marks them by default
  (`suggestions: "tracked"`), so reviewers see what is proposed.
- **Notes**: anything else it reports.

If there are no blockers, say so in one line and go on.

## 3. Ask before exporting past a blocker

If there is any blocker, stop and ask the person what to do. Offer to fix what you can: add alt text
(as suggestions), fix a relative link, or remove a secret. Open suggestions are the person's to
accept or reject; point them to the canvas, or use `settle` only if they ask you to.

Never export past a secret without the person saying so plainly in this session, because exports are
easy to forward. Export past other blockers only when they say to.

## 4. Export

Call `export {path, format}`, with `anyway: true` only once the person has said to export past the
blockers. The export runs the checks again and refuses blockers without it, and never exports a doc
with git conflict markers. The tool writes `docx` and `html`. For `pdf`, export `html` and tell the
person to open it and print to PDF. For `md`, the doc is already a Markdown file; point them to it,
or to Copy as Markdown in the canvas.

Exports go to the doc's `<name>.canvas/exports/` folder, which git ignores, so they are not
committed. Give
the person the file path it returns on its own line, and one line on what to do with it, such as
"Send this HTML file to reviewers; their comments come back with /doc-canvas:review."
