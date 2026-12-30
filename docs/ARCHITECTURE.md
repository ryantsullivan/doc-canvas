# Architecture

One program (`engine/`), started by Claude Code over stdio from `.mcp.json`, is the **studio**. It is the MCP
server, and it serves the canvas on `127.0.0.1` (default port 4417). [ENGINE.md](ENGINE.md) says what it is
made of and how it is tested. The contract between it and the canvas is in `packages/core/src/protocol.ts` and
`packages/core/src/sidecar.ts`.

```
Claude Code ──stdio/MCP──▶ studio ◀──HTTP + WebSocket── canvas (browser)
                             │
                 live Y.Doc per open doc (Yjs)
                             │
         docs/name.md  +  docs/name.canvas/{comments,suggestions}/…  +  .doc-canvas/
```

## Packages

| Package          | Owns                                                                                              |
| ---------------- | ------------------------------------------------------------------------------------------------- |
| `core`           | Schema (`coreExtensions()`), Markdown ⇄ PM JSON, wire contract, sidecar types, anchors            |
| `web`            | React canvas: Tiptap editor bound to the Y.Doc, design system, comments and suggestions UI, menus |
| `diagram`        | Diagram modules: validate, compile (sucrase), render to SVG, charts from rows                     |
| `export`         | Offline HTML with review round trip, PDF stylesheet, `.docx`                                      |
| `engine-scripts` | `diagram` and `export` as scripts that the program runs                                           |
| `engine-tests`   | Tests that use the program from outside                                                           |

Documents, files, the page server, security, the tools and the requests for Claude are the program's.

## The live document

Each open Markdown file has one `Y.Doc` in the studio (`Y_KEYS` in `protocol.ts`):

- `default` XmlFragment: the ProseMirror content, bound in the browser by Tiptap Collaboration.
- `meta` map: frontmatter, Claude's edit mode, review state, conflict flag.
- `threads` map: comment threads (plain JSON); comment marks in the content carry the thread id.
- `suggestions` map: suggestion metadata; `suggestionInsert` / `suggestionDelete` marks carry the id.

Writers: the browser (WebSocket, y-websocket protocol), MCP tools (Yjs transactions in the studio),
file edits and git operations (watcher diffs the file against the last version the studio wrote and
applies the difference). The studio writes the `.md` 500 ms after the last change, atomically, with
open suggestions left out, and writes one sidecar file per comment and per open suggestion.

Marks are formats of the shared text. What is in a text but is no text (a formula, a footnote marker, a line
break, a badge) is an element there, and its marks are attributes with a name that starts with `mark:`. The
engine writes them in `tree.rs`, and the page through a patch of `@tiptap/y-tiptap` (`patches/`).

## MCP tools

| Tool                                                                       | Does                                                                            |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `open_doc {path, template?}`                                               | Open (or create) a doc; returns the canvas link and an outline                  |
| `list_docs`, `search_docs {query}`                                         | Workspace listing and full-text search                                          |
| `read_doc {path, range?: outline\|all\|blockId[]}`                         | Outline first; blocks carry ids for later edits                                 |
| `get_selection {path}`                                                     | What the person has selected, or where the cursor is                            |
| `look {path, blockId?, page?, theme?}`                                     | PNGs of the page, up to three at a time, or of one diagram or chart             |
| `write_section {path, heading, markdown, after?}`                          | Draft a section; streams into the page                                          |
| `propose_edit {path, find\|blockId, replace, reason, mode?}`               | A suggestion (or a direct edit in direct mode)                                  |
| `reshape {path, draft, reason, mode?}`                                     | A new version of the whole doc, one suggestion for each section that changes    |
| `move_blocks {path, blockId, after, reason, mode?}`                        | Blocks or a whole section to another place, with their comments                 |
| `take_back {path, suggestionId?}`                                          | Withdraws an open suggestion of Claude's own, or undoes its last change         |
| `add_block {path, after, kind, …}`                                         | Table, callout, chart, embed (also a part of another canvas's file), code, math |
| `draw {path, id, module, alt?}` · `edit_drawing {path, id, find, replace}` | Diagrams, built in a throwaway worker; files in `<name>.canvas/diagrams/`       |
| `get_feedback`, `await_requests {timeoutSec}`                              | Comments and Ask AI requests addressed to Claude                                |
| `comment {path, find\|blockId, body}`                                      | Start a thread on a passage ("needs a source"); returns `threadId`              |
| `cite {path, facts: [{find, source?, words?}]}`                            | Where facts are from: a file with its line, a link, a comment or a person       |
| `offer_rule {path, rule, why}`                                             | Asks the person on the page whether to write by a rule from now on              |
| `reply {path, threadId, body}`, `resolve {path, threadId}`                 | Answer in a thread                                                              |
| `settle {path, action, ids?, author?}`                                     | Accept or reject suggestions, only when the person asks in the session          |
| `set_claude_mode {path, mode}`                                             | Switch how Claude's edits land (`auto`, `suggest`, `direct`), only when asked   |
| `set_review_state`, `check {path}`                                         | Review state; pre-export checks (findings by block id, secrets redacted)        |
| `export {path, format}`, `import_review {file}`                            | Offline HTML, PDF, docx; fold reviews back                                      |

The tools live in `engine/crates/doc-canvas/src/tools/`, and their declarations in `tools.json` beside it. How
an edit lands:

- **Facts and their sources.** `cite` keeps them in `<name>.canvas/facts.json` (`facts.rs`), each as a quote with
  the text around it and what its source said. The program looks at the sources of open docs every three seconds
  and gives the page their state: `holds`, `changed`, `none`, or `told` for a source that it can't read again.
- **A new version of the doc.** In the draft of `reshape`, a line with block ids keeps those blocks, so that Claude
  writes only what is new. `doc-live/src/reshape.rs` finds which blocks become which, first those that are kept,
  then headings, then blocks with words in common, and cuts the result at the headings. Sections between which
  text moves are one suggestion. Each suggestion is a change of its own to undo.
- **The writing style.** The page reports the suggestions of Claude's that a person rejects, and `read_doc` tells
  Claude of each once (`style.rs`, with `style.json` in the state folder). Only a yes on the page writes a rule
  into `writing-style.md`. `open_doc` gives Claude that file, and `read_doc` gives it again after a change.
- **Finding text.** `find` is matched against the doc as on disk (open suggestions rejected), the text
  `read_doc` shows. A quote copied with Markdown syntax, or with different spaces or curly quotes, still
  matches when the match is unique. Ambiguous and missing quotes are tool errors that say what to do.
- **Smallest change.** A replacement is diffed word by word against the old text (marks included), so
  a suggestion shows "four → five", not the whole sentence. Whole-block rewrites keep unchanged blocks,
  diff matching paragraphs and list items in place, and only re-add what changed shape.
- **Formats.** Plain words that come for a plain quote keep the bold, link or code of the words that go. A
  replacement written as Markdown says itself what it wants.
- **Own suggestions.** A quote that only Claude's open suggestion makes true changes that suggestion, and so
  does an edit of a part of the passage that it changes. Its other parts stay.
- **Comments.** A comment on words that go moves to the same words where they come again in the edit.
- **Mode.** `auto`: direct while the doc is empty, holds only what Claude wrote since it was opened empty and has no comment of a person (`Live::is_claudes_draft`), or Claude drafts a new section in a draft doc;
  suggestions otherwise. `suggest` and `direct` are the person's settings. A tool's `mode: "direct"` is
  refused in suggest mode and once a doc is in review.
- **Presence.** Claude publishes awareness like any client: `user` (kind `claude`), a `status` line,
  and `cursor` on the passage it is working on, which the canvas's cursor plugin draws as Claude's
  caret.
- **Listening.** `hooks/listen.mjs` runs in the background (`asyncRewake`) and exits with code 2 when a
  request arrives, which wakes the session even when it is idle; every turn's end starts a new one.
  `hooks/session-kind.mjs` tells a session that stays open (a terminal, a desktop app, an editor, Remote
  Control, a background session) from a run that ends with its answer, which must not wait for the hook.
  It goes by how Claude Code was started, not by `CLAUDE_CODE_SESSION_ATTENDED`, which is 0 for many
  sessions that stay open. Where a session cannot be woken, meta `claudeDeaf` says why and the canvas
  shows it. `packages/engine-tests/wake/check.mjs` tests all this with the real Claude Code. The
  studio (`link.rs`) and the hooks talk through small files in `.doc-canvas/`, described in
  `hooks/claims.mjs`: `studios/` (which session a studio serves, its open docs,
  the requests posted in its canvas), `listeners/` (who is waiting) and `claims/` (which session has
  each request). Only what a person posts in the canvas wakes Claude; comments from disk come with the
  next prompt. The studio puts the result in each doc's meta, `claudeListening`, `claudeSeen` and
  `claudeQueued`, and the canvas labels a comment sent, seen or waiting from those.
- **Undo.** The engine tracks tool edits apart from the person's; each tool call is one step. The canvas reads
  the step count from meta `claudeUndo` and posts to `ROUTES.claudeUndo`.
- **History.** `history.rs` lists the commits that changed a doc (`git log --follow`, read-only) and
  the session's snapshots; restoring keeps a snapshot of the current text first (`ROUTES.history`,
  `ROUTES.version`, `ROUTES.restore`).
- **Requests.** A thread needs Claude when it is open, its last comment is not Claude's, and it is
  addressed to Claude (`toClaude`, `@ai` or `@claude`) or Claude already takes part in it.

## Brand kits

Kits ship as their own plugins, so doc-canvas names no brand. The engine finds every installed
`kit/kit.json` at start-up (newest version per id) plus a local kit folder (`DOC_CANVAS_KIT_PATH`),
and the canvas reads `ROUTES.kits` and loads kit files from `ROUTES.kitFiles` on its own origin. The
kit format and its CSS mapping live in the shared design package.

## Security

Token in the link sets an HttpOnly session cookie; every request checks Host (`127.0.0.1`, `localhost`,
or `allowedHosts`) and Origin. A lock file in `.doc-canvas/` keeps one studio per repo. Embedded HTML
and diagram modules render on a second port (the frame origin, `frame.rs`) inside a sandboxed iframe:
its own token in the path, read-only, no network (`connect-src 'none'`), an opaque origin
(`sandbox allow-scripts`) and only the canvas may frame it. `/api/doc/workspace` gives the canvas the
frame base: `${frame}/repo/<path>` for an HTML file, `${frame}/block?doc=&bid=` for an inline embed. Everything the page
loads is served from the plugin; the CSP allows only `self`.
