---
name: new
description: >-
  Create a new doc-canvas document, open it in the canvas and write its first draft, in the shape of one of
  the team's templates in `.doc-canvas-templates/` where one fits. Use when the person
  types /doc-canvas:new.
argument-hint: '[template] "<title>" [what it should say] | <path.md>'
disable-model-invocation: true
---

# New doc

Arguments: `$ARGUMENTS`

The person wants a new doc open in the canvas, with a first draft in it. Follow the core `doc-canvas` skill for how to edit
it.

## 1. Read the arguments

- A path ending in `.md` (for example `docs/adr/0007-cache.md`): use that path. If the file already
  exists, say so and open it instead of overwriting it.
- A template name and a quoted title (for example `prd "Expense approvals"`): use that template.
- A title alone: use the template that fits what it names, or the blank one.
- What it should say, or files to use: that is the brief for the draft.
- The word `blank`: open it as it is and stop after step 4. The person writes it.
- Nothing: ask in one line what the doc is about and who it is for.

## 2. Pick the template

Templates are Markdown files with a `title` and `description` in their frontmatter. The team's own
are committed in `.doc-canvas-templates/<name>.md`; the plugin ships `memo`, `meeting-notes`,
`project-plan`, `prd`, `design-doc`, `adr` and `runbook` in `${CLAUDE_PLUGIN_ROOT}/templates/`, and a team template with the same name wins. Blank
is the default and needs no file.

- List both folders with Glob and read each frontmatter.
- If the named template does not exist, show the available ones as a short list (name, then
  description) and ask which to use. Match an obvious near miss, such as `PRD` for `prd`, without
  asking.

## 3. Choose the path

- Use the path given, or build one from the title: lowercase, words joined by `-`, ASCII only, for
  example `Expense approvals` becomes `expense-approvals.md`.
- Put it where docs of that kind already live. Look for an existing folder that matches the template
  (`docs/prd/`, `docs/adr/`, `docs/runbooks/`) and follow its naming, including any number prefix
  such as `0007-`. Otherwise use `docs/`.
- Never overwrite an existing file. If the path is taken, add a short suffix or ask.
- Say the path you chose in one line; the person can ask you to move it.

## 4. Open it

Call `open_doc {path, template}` (leave `template` out for blank). It creates the file, opens it in
the canvas and returns the link and an outline. Put the title in the frontmatter `title` and the
first heading if the template leaves a placeholder for it.

Give the person the canvas link on its own line so it is easy to open.

## 5. Draft it

Go on with the first draft right away, as "The first draft" in the core skill says. Do not offer it and wait. When the
title and the project tell you too little to begin, ask one question first, for all that you need at once: who
reads it, what they should know or decide, and where the facts are.
