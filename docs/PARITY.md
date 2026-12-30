# Parity checklist

doc-canvas is done when every line below is checked. Each line names the automated check that proves
it: a Vitest or Rust test (`unit:`), a Playwright test (`e2e:`), or a CI step (`ci:`). A line is checked only
when its check exists and passes on `main`. The list covers what Claude Docs offers plus everything the
plan adds for a local, Markdown-first editor.

Status: `[ ]` not started · `[~]` in progress · `[x]` done and checked on `main`.

## 1. Files and format

| ID  | Feature                                                                                        | Check                                       | Status |
| --- | ---------------------------------------------------------------------------------------------- | ------------------------------------------- | ------ |
| F1  | Every doc is a plain Markdown file; frontmatter kept untouched                                 | unit: `markdown.test.ts` frontmatter        | [x]    |
| F2  | Round trip is byte-exact for canonical Markdown and stable for any Markdown                    | unit: `markdown.test.ts` golden + stability | [x]    |
| F3  | Markdown the editor does not model is kept byte for byte                                       | unit: `markdown.test.ts` keeps raw          | [x]    |
| F4  | Callouts are GitHub alerts, toggles are `<details>`, diagrams show as an image in the git host | unit: `markdown.test.ts`                    | [x]    |
| F5  | Open suggestions are not written into the `.md`; they live in `name.canvas/suggestions/`       | unit: `saving.test.ts`                      | [x]    |
| F6  | One file per comment in `name.canvas/comments/`, anchored by quote and context                 | unit: `saving.test.ts`                      | [x]    |
| F7  | On first open, any normalisation of an existing file is shown before it is saved               | e2e: `normalise.spec.ts`                    | [x]    |
| F8  | Runtime state stays in a git-ignored `.doc-canvas/` folder                                     | unit: `studio.test.ts` state dir            | [x]    |

## 2. Live editing and merge

| ID  | Feature                                                                                       | Check                              | Status |
| --- | --------------------------------------------------------------------------------------------- | ---------------------------------- | ------ |
| L1  | Browser, MCP tools, file edits and git pulls merge into one live document                     | unit: `merge.test.ts` four writers | [x]    |
| L2  | Autosave half a second after the last change, atomic write, own writes ignored by the watcher | unit: `saving.test.ts`             | [x]    |
| L3  | A disk change that collides with unsaved page edits shows as a suggestion that says so        | unit: `saving.test.ts` collision   | [x]    |
| L4  | Git conflict markers are shown with keep mine / theirs / both; the file is never overwritten  | unit + e2e: `conflict`             | [x]    |
| L5  | Studio stops: the page keeps the text, says so, resyncs on return                             | e2e: `offline.spec.ts`             | [x]    |
| L6  | Claude's presence: labelled cursor, working-passage highlight, one status line                | e2e: `presence.spec.ts`            | [x]    |
| L7  | Every Claude change undoes in one step                                                        | e2e: `undo.spec.ts`                | [x]    |
| L8  | Section drafts stream into the page at reading pace                                           | e2e: `stream.spec.ts`              | [x]    |

## 3. Editor (Claude Docs parity)

| ID  | Feature                                                                           | Check                                  | Status |
| --- | --------------------------------------------------------------------------------- | -------------------------------------- | ------ |
| E1  | Headings 1-6, paragraphs, bold, italic, strike, inline code, highlight, links     | e2e: `formatting.spec.ts`              | [x]    |
| E2  | Bullet, numbered and task lists, nesting, tab/shift-tab                           | e2e: `lists.spec.ts`                   | [x]    |
| E3  | Tables: insert, add/remove rows and columns, header row, alignment, type in cells | e2e: `tables.spec.ts`                  | [x]    |
| E4  | Code blocks with language and syntax highlighting                                 | e2e: `blocks.spec.ts` code             | [x]    |
| E5  | Callouts (note, tip, important, warning, caution)                                 | e2e: `blocks.spec.ts` callout          | [x]    |
| E6  | Toggles (collapsible sections)                                                    | e2e: `blocks.spec.ts` toggle           | [x]    |
| E7  | Footnotes: insert, numbered by the page, note listed at the end                   | e2e: `blocks.spec.ts` footnote         | [x]    |
| E8  | Math: block and inline LaTeX rendered with KaTeX                                  | e2e: `blocks.spec.ts` math             | [x]    |
| E9  | Images: paste, drop or pick a file; saved next to the doc; alt text               | e2e: `images.spec.ts`                  | [x]    |
| E10 | Slash menu for every block; Markdown shortcuts as you type                        | e2e: `slash.spec.ts`                   | [x]    |
| E11 | Bubble toolbar on selection: format, link, comment, Ask AI; a card on a link      | e2e: `bubble.spec.ts`, `links.spec.ts` | [x]    |
| E12 | Command menu (Cmd/Ctrl-K) for every action; every action on a key                 | e2e: `command.spec.ts`                 | [x]    |
| E13 | Outline / table of contents beside the page, click to jump                        | e2e: `outline.spec.ts`                 | [x]    |
| E14 | Find and replace in the doc                                                       | e2e: `find.spec.ts`                    | [x]    |
| E15 | Drag handle to move blocks and single items of a list                             | e2e: `drag.spec.ts`                    | [x]    |
| E16 | Copy as Markdown; paste Markdown and HTML (sanitised)                             | e2e: `clipboard.spec.ts`               | [x]    |
| E17 | Word and character count, reading time                                            | e2e: `status.spec.ts`                  | [x]    |
| E18 | Mentions of other docs (`@` link) and backlinks                                   | e2e: `links.spec.ts`                   | [x]    |
| E19 | Light and dark themes following the system                                        | e2e: `theme.spec.ts`                   | [x]    |
| E20 | Right-click menus on the page, comment and suggestion cards and the outline       | e2e: `context-menu.spec.ts`            | [x]    |

## 4. Suggestions and comments

| ID  | Feature                                                                                                                                                    | Check                                     | Status |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ------ |
| S1  | Suggesting mode for the person: typing becomes tracked insertions and deletions                                                                            | e2e: `suggest.spec.ts`                    | [x]    |
| S2  | Claude's edits arrive as suggestions once a doc has content; direct while drafting, also in its own draft until a person edits or comments; per-doc switch | unit: `tools.test.ts` mode                | [x]    |
| S3  | Accept / reject per change, per author, or all; one-line reason in the margin                                                                              | e2e: `suggest.spec.ts`                    | [x]    |
| S4  | Suggestions survive close and reopen and stay anchored through edits                                                                                       | unit: `anchor.test.ts`                    | [x]    |
| C1  | Comment on a selection; threaded replies; resolve and reopen                                                                                               | e2e: `comments.spec.ts`                   | [x]    |
| C2  | `@ai` in a comment or Ask AI on a selection reaches the session, even when it is idle                                                                      | unit: `feedback.test.ts`, `hooks.test.ts` | [x]    |
| C3  | Claude replies in the thread and resolves when asked                                                                                                       | unit: `tools.test.ts` reply               | [x]    |
| C4  | Comments re-anchor by quoted text when the mark is lost                                                                                                    | unit: `anchor.test.ts`                    | [x]    |
| C5  | Comment rail aligned with the text it is about                                                                                                             | e2e: `comments.spec.ts` rail              | [x]    |

## 5. Rich blocks

| ID  | Feature                                                                                                | Check                             | Status |
| --- | ------------------------------------------------------------------------------------------------------ | --------------------------------- | ------ |
| R1  | Diagrams Claude draws as SVG modules, using design tokens only                                         | unit: `diagram.test.ts`           | [x]    |
| R2  | Diagram validator: no network, no eval, no raw colours, unique label ids, fixed width                  | unit: `diagram.test.ts` validator | [x]    |
| R3  | Person edits a diagram label in place; written back by id                                              | e2e: `diagram.spec.ts`            | [x]    |
| R4  | `look`: render the page or a block to PNG for Claude, no browser needed                                | unit: `drawings.rs`               | [x]    |
| R5  | Charts from a CSV in the repo or inline rows: bar, stacked bar, line, area, scatter, pie; hover values | e2e: `chart.spec.ts`              | [x]    |
| R6  | Mermaid code blocks render; convertible to an editable diagram                                         | e2e: `mermaid.spec.ts`            | [x]    |
| R7  | Embedded HTML pages in a sandboxed frame on a second origin with a strict CSP                          | unit + e2e: `embed`               | [x]    |
| R8  | Comments attach to a named part of a diagram                                                           | e2e: `diagram.spec.ts` comment    | [x]    |
| R9  | Any kind of chart drawn by hand from rows, which the person edits as a table                           | e2e: `diagram.spec.ts` numbers    | [x]    |

## 6. Workspace

| ID  | Feature                                                                                             | Check                                             | Status |
| --- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ------ |
| W1  | Doc list and quick switcher across the repo                                                         | e2e: `workspace.spec.ts`                          | [x]    |
| W2  | Full-text search across docs                                                                        | unit: `search.test.ts`                            | [x]    |
| W3  | New doc: drafted by Claude from a few words, in the shape of a template or not; or opened as it is  | unit + e2e: `templates`, `first-minutes`          | [x]    |
| W4  | Review state (Draft, In review, Approved) and decision log                                          | unit: `review.test.ts`                            | [x]    |
| W5  | Version history from git plus the session's snapshots; restore a version                            | e2e: `history.spec.ts`                            | [x]    |
| W6  | `check`: broken links, missing alt text, open suggestions, secrets before export                    | unit: `check.test.ts`                             | [x]    |
| W7  | Home: a picture, length and last change of each doc; rename, duplicate, delete with undo            | unit + e2e: `home`                                | [x]    |
| W8  | First steps in an empty doc: a draft by Claude, or a template, which Claude can fill in             | e2e: `first-steps.spec.ts`                        | [x]    |
| W9  | Facts keep their source: seen under the words, flagged when a file changes, asked for before export | e2e: `facts.spec.ts`; engine: `facts.test.ts`     | [x]    |
| W10 | Claude hears what was rejected, and keeps a rule for its writing only after a yes                   | e2e: `style.spec.ts`; engine: `style.test.ts`     | [x]    |
| W11 | A whole new version by Claude, read clean or with its changes, taken whole or by section            | e2e: `reshape.spec.ts`; engine: `reshape.test.ts` | [x]    |

## 7. Share and export

| ID  | Feature                                                                            | Check                                    | Status |
| --- | ---------------------------------------------------------------------------------- | ---------------------------------------- | ------ |
| X1  | Offline HTML copy with comments that round-trip back (`import_review`)             | unit: `export.test.ts`                   | [x]    |
| X2  | Export to PDF (print stylesheet), from the review copy and from the page itself    | e2e: `export.spec.ts`, `command.spec.ts` | [x]    |
| X3  | Export to Word (.docx)                                                             | unit: `docx.test.ts`                     | [x]    |
| X4  | Copy or download as Markdown                                                       | e2e: `export.spec.ts`                    | [x]    |
| X5  | Word there and back: tracked changes come back as suggestions, comments as threads | integration: `import-word.test.ts`       | [x]    |

## 8. Claude Code plugin

| ID  | Feature                                                                                                                                                                                                                                                                                                     | Check                                                   | Status |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ------ |
| P1  | One process: stdio MCP server that also serves the canvas on 127.0.0.1                                                                                                                                                                                                                                      | unit + e2e: `studio.test.ts`, `live.spec.ts`            | [x]    |
| P2  | Token in the link; Host and Origin checked; `allowedHosts`; lock file per repo; free-port fallback                                                                                                                                                                                                          | unit: `http.test.ts`, `studio.test.ts`                  | [x]    |
| P3  | MCP tools: open, list, search, read (outline/range), selection, look, write_section, propose_edit, reshape, move_blocks, take_back, add_block, draw, edit_drawing, feedback, await_requests, comment, cite, offer_rule, reply, resolve, settle, set_claude_mode, review state, check, export, import_review | unit: `tools.test.ts`, `moves.test.ts`                  | [x]    |
| P4  | Skills: core, new, review, read-as, watch, export, kit                                                                                                                                                                                                                                                      | ci: `claude plugin validate`                            | [x]    |
| P5  | doc-reviewer and section-writer agents                                                                                                                                                                                                                                                                      | ci: `claude plugin validate`                            | [x]    |
| P6  | Hooks: SessionStart, UserPromptSubmit announces requests, a background listener wakes Claude for them, PostToolUse on Write/Edit                                                                                                                                                                            | unit: `hooks.test.ts`                                   | [x]    |
| P7  | Ships prebuilt: one program per system, no `node_modules`, no network at install or run                                                                                                                                                                                                                     | ci: `engine-plugin` job + `assemble.test.ts`            | [x]    |
| P8  | Manifest declares no network hosts; `claude plugin validate --strict` passes                                                                                                                                                                                                                                | ci: `validate`                                          | [x]    |
| P9  | Eval suite of document tasks                                                                                                                                                                                                                                                                                | ci: `evals` dry run                                     | [x]    |
| P10 | Several Claudes in one document: each keeps to its own section, shows its own cursor and takes back its own changes                                                                                                                                                                                         | integration + e2e: `writers.test.ts`, `writers.spec.ts` | [x]    |

## 9. Quality bar

| ID  | Feature                                                                            | Check                                | Status |
| --- | ---------------------------------------------------------------------------------- | ------------------------------------ | ------ |
| Q1  | WCAG 2.2 AA: axe finds no violations on the canvas, menus and dialogs              | e2e: `a11y.spec.ts`                  | [x]    |
| Q2  | Screen-reader announcement when Claude edits                                       | e2e: `a11y-live.spec.ts` live region | [x]    |
| Q3  | Reduced motion respected                                                           | e2e: `a11y.spec.ts` motion           | [x]    |
| Q4  | A doc opens in under a second once the studio runs                                 | e2e: `perf.spec.ts`                  | [x]    |
| Q4b | 125,000 words open in under two seconds, and typing there is as quick as elsewhere | e2e: `perf.spec.ts`                  | [x]    |
| Q5  | Nothing fetched at run time: fonts and icons bundled, CSP `self` only              | e2e: `csp.spec.ts`                   | [x]    |
| Q6  | Lint, types, unit and end-to-end tests green in CI on every PR                     | ci: `ci.yml`                         | [x]    |
