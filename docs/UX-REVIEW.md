# UX review

Standard: canvas-design at 39aa9ca. Build: ef0fcf3. Round 2, 2026-12-28. Result: passes.

A fresh reviewer used the built plugin on the released engine: no blocker, no major, three minors. The same
reviewer did the last three rounds and four short checks after them, each on the fixes of the one before. The
comparisons come from knowing the best document editors; those were not run beside this one.

Fixed after ef0fcf3, and checked by tests but not by the reviewer: N8 and F1 below, and four remarks from the list
of what can wait (the arrow of a toggle was 2 px out of line, `import_review` refused a full path in the repo, a
damaged install answered with an error of the system, and at 400% zoom the selection toolbar could start above the
window).

## Tasks

| Task                                               | Finished without help | Against the best apps | Notes                                                                        |
| -------------------------------------------------- | --------------------- | --------------------- | ---------------------------------------------------------------------------- |
| Read the install steps in the README               | Read only             | As good               | Clear, but not run with a real session                                       |
| Make a first file, by title or by asking Claude    | Yes                   | Better                | The cursor waits under the title, and the file is plain text in the repo     |
| Write a memo with every kind of block              | Yes                   | As good               | All kinds draw right                                                         |
| Write and format with the keyboard                 | Yes                   | As good               | Headings, lists, bold, tables, moving blocks                                 |
| Move blocks                                        | Yes                   | As good               | Every kind can be dragged, tables too, and typing goes on in the moved block |
| Change a table's rows and columns                  | Yes                   | As good               | The cursor goes to the new cell                                              |
| Use the `/` and Insert menus                       | Yes                   | As good               | N8, F1                                                                       |
| Use the right-click menu                           | Partly tried          | As good               | A row, renaming and deleting                                                 |
| Find and replace, and the command menu             | Yes                   | As good               | Three replaced, one undo                                                     |
| Accept and reject suggestions, one by one and all  | Yes                   | Better                | N5. Words typed in between stay                                              |
| Undo what Claude did                               | Yes                   | As good               | N10                                                                          |
| Comment, reply, resolve, ask Claude                | Yes                   | Better                | Also at 400% zoom. Escape keeps a draft                                      |
| Look at versions, restore one, undo that           | Yes                   | As good               | List items are marked one by one                                             |
| Stop and start, a change on disk, a git conflict   | Yes                   | Better                | Nothing lost                                                                 |
| Export to Word, a review copy and back, print      | Yes                   | As good               |                                                                              |
| Search, rename, delete and undo in all files       | Yes                   | As good               | With 1,200 files                                                             |
| Open a long document, a bad link, an empty project | Yes                   | As good               | 3,000 paragraphs open in under half a second                                 |

## Rules

C6 and S8 hold, with the remark in N10. These do not apply or were not tried: the rules for other kinds of canvas,
and touch. All others hold.

## Findings

What was open when the last round ended. The earlier findings of this round are fixed, each with a test.

| Id  | Rank  | What a person sees                                                                                                                                           | Rule   | Fixed in    |
| --- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ | ----------- |
| N5  | Minor | Accepting a plain replacement of a bold word drops the bold                                                                                                  | S8     | Can wait    |
| N8  | Minor | A footnote made with `/` keeps a space before its number                                                                                                     | S6     | This change |
| N10 | Minor | After Undo Claude, typing over the word and undoing that, the next `Ctrl Z` says that Claude's change could not be brought back, though the word is the same | C6     | Can wait    |
| F1  | Major | While suggesting, `/` and a choice did nothing after words typed in the last paragraph. The builder found it after the review                                | K1, S6 | This change |

## Where a text editor's own keys win

`Ctrl K` adds a link while words are picked, as in every text editor, and opens the command menu otherwise.
`Ctrl Shift P` opens the menu always. The menus show `Ctrl K`. On a Mac, Option types letters: there
Comment, Ask Claude and Undo Claude take Command with Option, and the page shows those keys.

## What these tables rest on

The review went on over four builds, and each part was last seen on one of them:

| Build   | What was seen there                                                                                                    |
| ------- | ---------------------------------------------------------------------------------------------------------------------- |
| ef0fcf3 | Undo Claude, undo and redo                                                                                             |
| 65ecfe2 | Suggestions, a comment, and axe on one document                                                                        |
| 00fb676 | Dragging, print, comment fields, N5, and a short pass over find, tables, menus, exports, versions, stopping, conflicts |
| d89f5b3 | The rest: 400% zoom, reduced motion, forced colors, 720 px, all files, a long document, axe on most states             |

Not tried in this round: a real Claude Code session, templates, the whole way through "Start from files", pasting
rows into a chart, clicking the outline, and touch.

## Can wait

Nine minors are open. None loses words or stops a task.

| What                                                                           | Why                                                                                                    |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| N5, the bold that a plain replacement drops                                    | Claude gave the word plain, and guessing what it meant could be wrong too                              |
| N10, the message after typing over a word and undoing that                     | The file is right, and `Ctrl Z` straight after Undo Claude works. The fix that was tried damaged words |
| A block dropped on the lower half of a line can land above it                  | The line that shows where it lands is right                                                            |
| The link field finds no documents by name                                      | `/` and Insert have a link to a document                                                               |
| Reject leaves a heading where the next paragraph was joined to a suggested one | Part of "Suggesting mode tracks everything" in the plan                                                |
| Accepting a deletion across two paragraphs leaves two                          | The same                                                                                               |
| A callout with a list has a broken bar at its left in Word                     | Seen in LibreOffice only; the words are right                                                          |
| The headings in the pictures on file cards are not in the page's font          | Shared with the other canvases, and small                                                              |
| The hints in a template are ordinary text, not real hints                      | The first is selected, so typing replaces it; the others need a change to the document format          |

Decided as they are: the review copy says "Someone" when the reviewer gives no name; a comment that was not sent is
gone after a reload; the top bar has eleven controls; `/` right after a word opens nothing, for dates and "and/or";
at 720 px the page has more room on its left, where the outline's button is.
