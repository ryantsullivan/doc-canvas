---
name: review
description: >-
  Work through review feedback on a doc-canvas document: fold reviewers' comments into the doc as
  suggestions with reasons, answer threads, import an offline review file or a Word copy that came back, and list what needs the
  owner's decision. Use for /doc-canvas:review, or when the person asks to address, apply or respond
  to review comments on a doc open in the canvas.
argument-hint: '[path.md] [review-file]'
---

# Review

Arguments: `$ARGUMENTS`

Follow the core `doc-canvas` skill for how to read and edit. The doc is the one given, or the doc
the person has open (`list_docs` and `.doc-canvas/studio.json` show which). If several are open and
none is named, ask which one.

## 1. Optional: an independent read first

If the person asks for it, or the doc is about to go to reviewers and has had no review yet, offer
to run the `doc-reviewer` agent first. It reads the doc cold and returns a ranked list of issues
without editing. To try the doc on one kind of reader, use the `read-as` skill. Treat its findings like a reviewer's comments below, and say which ones came from
it.

## 2. Bring in offline reviews

A reviewer without the plugin comments in the offline HTML copy and sends back the
`<name>.review.json` its Download review button saves. If the arguments or the person name such a
file, it must be in the repo; ask the person to put it there if it is not. Then call
`import_review {path, file}`. It adds the reviewer's new comments and replies, and applies threads
they resolved or reopened. Importing the same file again adds nothing. Say how many came in and from
whom, and anything it left out.

A Word copy (`.docx`) comes in with the same call. What reviewers changed is then on the page as
suggestions under their names, for the person to decide: do not accept or repeat them. The answer lists
the changes that no longer fit. Read each passage, and suggest what still counts with a reason that
names the reviewer.

## 3. Gather the feedback

Call `get_feedback`, then `read_doc` with the outline and the blocks the threads sit on. Group the
threads:

- Clear changes: a typo, a missing word, a sentence to tighten, a fact the reviewer supplied.
- Changes that need judgement: restructure a section, cut or add scope, change tone.
- Questions to answer.
- Decisions only the owner can make: scope, dates, owners, trade-offs, anything two reviewers
  disagree on.

## 4. Fold comments into the doc

For each clear change and each judgement call you can make well:

- Make it with `propose_edit`, one suggestion per comment where you can, with a one-line reason that
  names the comment, such as "From review: lead with the cost". When several comments are about the
  same passage, make one suggestion that answers all of them and name each in the reason, so
  suggestions never overlap.
- Pass `mode: "suggest"` so reviewer-driven edits arrive as suggestions even if the doc is in direct
  mode, unless the person told you to apply them directly.
- Then `reply` in the thread: what you changed, in one or two sentences.
- Never invent the fact a reviewer asks for. Reply that it needs a source or an owner, and leave the
  thread open.

For questions, `reply` with the answer, citing the section or source. If you do not know, say so.

## 5. Resolve carefully

`resolve` a thread only when the person asks you to, or when it was your own note and it is done. A
reviewer's thread stays open so they can see the suggestion and close it. Never accept or reject
suggestions unless the person asks in this session.

## 6. Report

End with a short summary in the terminal:

1. What you suggested, as a count and the main changes.
2. Threads you answered.
3. **Needs the owner's decision**: each item in one line, with the reviewer and the section, and the
   options if there are clear ones.

If every thread is handled and the owner agrees, offer to set the review state with
`set_review_state` (for example back to draft for another round, or approved). Do not change it
without asking. Remind the person to commit the doc and its `name.canvas/` folder.
