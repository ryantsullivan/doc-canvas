---
name: doc-canvas
description: >-
  How to work on a doc-canvas document: a Markdown file open in the live canvas served by the
  doc-canvas studio, or one with a `name.canvas/` sidecar folder. Load it whenever the person opens,
  drafts, edits, reviews, comments on or asks about a doc in the canvas, shares a 127.0.0.1 canvas
  link, says "this" about a passage they selected there, or when any
  `mcp__plugin_doc-canvas_studio__` tool is about to be called. Not for ordinary Markdown files such
  as a README or a changelog that are not open in the canvas.
---

# Working in doc-canvas

A doc-canvas doc is a plain Markdown file in the repo. The studio holds a live copy that the person
edits in the browser while you edit it through the tools, and both sets of changes land on the same
page within a second. Comments and open suggestions live in a sidecar folder beside the file
(`docs/prd.md` keeps them in `docs/prd.canvas/`). Runtime state is in the git-ignored `.doc-canvas/`
folder; `.doc-canvas/studio.json` holds the canvas url and the docs that are open.

The tools come from the plugin's `studio` server, so their full names are
`mcp__plugin_doc-canvas_studio__<tool>`. This skill and the others name them by the short name.

## Edit through the tools

- While a doc is open in the canvas, change it with the studio tools, not with Edit or Write. Tool
  edits show your presence, arrive as suggestions when they should, and undo in one step. A file
  edit is merged too, but it skips the suggestion flow and the person sees no reason.
- Files that are not docs (code, CSV data, templates, kit tokens) are still edited with the usual
  tools.
- Never write into a `name.canvas/` sidecar folder by hand.
- If you do not know the canvas link, `open_doc` returns it. Give the person the link when you open
  a doc for them.

## Read outline first

1. `read_doc {path}` with the default `range: outline` gives headings and block ids. Start there.
   A long doc lists the blocks between headings in runs, such as `[b1..b9] 25 blocks`. Block ids
   change when the studio restarts, so read the outline again in a new session.
2. Read only the blocks you need with `range: [blockId, ...]`, or a run with `range: ["b1..b9"]`.
   Use `range: all` only for a short doc or a whole-doc task such as a review.
3. The outline and `range: all` show the file as it is on disk. Open suggestions are listed after
   the text, and a block that is only a proposal is marked `proposed`. A comment whose text has
   changed or is gone says so: re-read the blocks around it before answering.
4. `search_docs {query}` finds text across the workspace; `list_docs` lists every doc.
5. When the person says "this", "here" or "the selected part", call `get_selection {path}` first
   instead of asking them to quote it.

## The first draft

A new doc starts with a draft of yours that the person could nearly send: aim for nine tenths of it to stay as
you wrote it. Editing by hand is for the rest.

1. **Look before you ask.** Read the files that the person gave or named, then look in the project for more: notes,
   data, and earlier docs of the same kind, for their shape and tone (`search_docs`, Grep).
2. **Ask at most once**, and only what would change the whole doc and is nowhere to be found, such as who reads
   it and what they have to decide. Otherwise take the most likely reading, and say which one you took.
3. **Write all of it in one go**, section by section, without stopping for a go-ahead. Keep the title that the
   person typed. In a template, keep the headings that this doc needs, write over every hint, the lines above
   the first heading too, and take out the sections that have nothing to say. Leave no "TBD" and no empty table.
4. **Mark what you do not have** with a comment on its passage, as below. Few and precise: each is work for the person.
5. **Read it as its reader** with `look`, then fix what is weak, too long, said twice or missing.
6. **End with the link** and at most three things that the person should check or decide.

## Write

- Write a section with `write_section {path, heading, markdown, after?}`. It streams into the page, so the
  person can read along. When they say something meanwhile, take it in and go on.
- For a long draft whose sections each need reading of their own, or when the person asks for speed or for
  several writers, read `several.md`, beside this file: subagents then write the sections at the same time.
- Change existing text with `propose_edit {path, find | blockId, replace, reason}`. Keep `find` to
  the smallest exact quote that is unique. The `reason` is one plain line shown in the margin, such
  as "Shorter, and leads with the decision". Longer reasoning goes in the terminal, not the reason.
- For a change of the whole doc, such as cutting it to two pages or a new order, use one
  `reshape {path, draft, reason}` rather than many edits. Read the doc with `range: all` first. Blocks that stay
  are named by their ids and not written again.
- To join or split paragraphs, give `propose_edit` their block ids and the text as it should read. To put
  blocks or a whole section elsewhere, use `move_blocks {path, blockId, after, reason}`: a heading's id takes
  its section along. Both keep the comments, which writing the text anew does not.
- Add tables, callouts, charts, code, math and embeds with `add_block {path, after?, kind, ...}`;
  `after` is a block id or `"end"`. A chart takes `rows` (CSV text) or `src` (a CSV in the repo),
  with `chartType`, `x` and `y`. Its `title` says the finding and `subtitle` what is measured;
  `highlight`, `zones`, `notes` and `lines` make its point plain: use them.
  A callout written as Markdown has `> [!NOTE]` alone on its first line; with a title behind it, it is a plain quote.
- To show a live part of another canvas's file, use `kind: "embed"` with `canvas` (`deck`, `sheet`,
  `design`, `motion` or `doc`), `src` (the path of the file in the repo) and `view` (a slide id, a range
  such as `Costs!A1:D9`, an artboard id, or the slug of a heading). Prefer it to a copy of the numbers or a
  picture: it stays up to date.

## Suggestion and direct mode

Each doc has a Claude mode that the person sets in the canvas:

- `auto` (the default): your edits apply directly while the doc is empty or has only a title or an untouched template,
  while it is only your own draft from this session, and when you draft a new section. They arrive as suggestions once the person has
  edited it or commented on it, and in a doc that had content or is in review. So improve a draft in place, with
  `write_section`, `propose_edit` and `edit_drawing`: never start again in a new file.
- `suggest`: every edit is a suggestion.
- `direct`: edits apply directly. Use it only because the person chose it.

Never pass `mode: "direct"` to `propose_edit` to get around the doc's setting; `mode: "suggest"` is
always allowed. Accepting or rejecting a suggestion is the person's act on the page. Two tools exist
for when the person asks you in this session, in so many words, and never on your own initiative:
`settle {path, action, ids?, author?}` accepts or rejects suggestions, and
`set_claude_mode {path, mode}` switches the doc's mode.

An open suggestion of your own can still be improved: quote the words of it that you want to change, or edit
the same passage or drawing again. It stays one suggestion. `take_back {path, suggestionId?}` withdraws one,
or undoes your last change to the doc. Do not touch someone else's; reply in its thread or wait for a decision.

## Be honest about what you could not check

Never invent a fact, a number, a name, a date or a quote. When the doc needs something you do not
have, write the sentence without it and leave a comment on that passage with
`comment {path, find, body}`, such as "Needs a source for the 40% figure" or "Owner to confirm the
launch date". The same goes for anything you inferred: say it is inferred.

Once a draft that states facts is written, call `cite {path, facts}` once, with every figure, date, name and
quote that a reader could question. Quote as few words as are unique, and give the file with its line
(`data/visits.csv:4`), the link, or who said it. Leave `source` out for one that you have no source for. The page
shows the source under the words and flags it when the source changes; `read_doc` lists those that changed, so
correct the text and cite it again. Do not write sources into the text unless the person wants them there.

## Diagrams and charts

Read `visuals.md`, beside this file, before the first drawing or chart of a session: how to choose the
picture, and what the page and the tools need. When you draft a document, decide early what its reader has to
see, not only read. Think of what people in the reader's line of work use to show it, and start there: any
kind of chart, or the thing itself. A process, a change or a comparison usually earns a picture on the first
page; a point that a sentence makes does not.

- `draw {path, id, module, alt?, after?}` writes a diagram as a small React module that returns SVG.
  Use the design system's colour tokens only (no hex or rgb values), give every label a fixed id
  written in the code, keep the frame width fixed, and give alt: one sentence on what it shows. The
  studio rejects a module that breaks these rules and returns the errors by line. Drawing with an id
  the doc already has redraws that diagram.
- Before you say that a draft is ready, call `look {path}` once. It shows the page as its reader sees it.
  Is the point on the first screen, and is there a picture where one would help? Is anything crowded, or
  a long stretch of nothing but text? Then fix it.
- Numbers come from rows, never typed one by one into the drawing: a chart block has them inline or from a CSV in
  the repo, and a drawing in its `export const data`. The person can change them in the page.
- After drawing, call `look {path, blockId}` and check the PNG for labels that overflow, arrows that
  cross text and boxes that collide. Fix with `edit_drawing {path, id, find, replace}`, quoting the
  module exactly as `read_doc` shows it for the diagram's block id; redraw only for a new layout. Small
  edits keep the person's label changes and comment anchors.

## Comments and requests

- `get_feedback` returns comments and Ask AI requests addressed to you. Handle each one, then
  answer in its thread with `reply {path, threadId, body}`: say what you changed, or why you did
  not.
- `resolve {path, threadId}` only when the person asked you to, or the thread was your own note and
  it is done. A reviewer's thread is theirs to close.
- Listening is on by default. Once a doc is open, the plugin waits in the background after each turn
  and wakes you when the person comments to you or uses Ask AI. End your turn as usual; never ask
  the person to run a command so you can hear them.
- When you are woken by a request, handle it straight away, answer in its thread, and keep the
  terminal to one short line. The person is looking at the page, not the terminal.
- `/doc-canvas:watch` is only for a session the canvas says comments cannot wake, such as one where
  hooks are turned off. If the person asks why comments do not wake you, say that hooks may be turned
  off in Claude Code's settings, and offer that command.

## Write well

- Plain, calm sentences. Short words over long ones; no hype and no exclamation marks.
- Headings that tell the story: "Approvals take four days because of manual checks", not
  "Background". A reader who skims only the headings should get the argument.
- Nothing only for show: no words strung together with dots ("Draft · May · 3 pages"), no small line in capitals
  over a heading, no "01" and "02" before headings, no emoji as decoration.
- One idea per paragraph, the point first. Lists for parallel items, tables for comparisons.
- Say who does what by when. Name the owner and the date, or leave a comment asking for them.
- Define jargon and acronyms on first use, or replace them.
- Follow the rules of `writing-style.md`, which `open_doc` gives you when the repo has one. They come before
  the advice here.
- `read_doc` names the suggestions that the person rejected. When they, or what the person says, show a preference
  that holds beyond the passage, offer it once with `offer_rule {path, rule, why}`. Offer few: a single rejection
  is seldom a rule. Only the person adds to that file, by agreeing on the page.
- Follow the doc's own template and frontmatter; do not change frontmatter unless asked.

## End of session

Cloud dev environments are often ephemeral. The studio saves to disk half a second after each change, but
nothing is safe until it is committed. When the work winds down, remind the person to commit the
`.md` and its `name.canvas/` folder, and offer the commands. Do not commit unless they ask.
