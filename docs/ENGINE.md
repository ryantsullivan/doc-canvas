# The program

doc-canvas is one Rust program (`engine/`), on the shared engine in canvas-design
(`vendor/canvas-design/engine/ARCHITECTURE.md`), so that every canvas in a project shares one page address and
can show live blocks of the others. A release has it for Linux and for Windows, both on 64-bit x86. A checkout
builds it with `pnpm build` for the computer that it is on, and runs the same thing.

Until December 2026 there was a second server, on Node. What it answered is kept as recordings, which the program must repeat (see
[the tests](#the-tests)).

## Its parts

- **Markdown in and out**: `engine/crates/doc-markdown` reads and writes Markdown like
  `packages/core/src/markdown`, which the page uses, and keeps the lines that nobody touched as they are in
  the file (`preserve.rs`). Its reader and writer are ports of the JavaScript libraries that the editor uses,
  because every other Markdown library read some files in another way.
- **Editing a document**: `engine/crates/doc-model` is the part of ProseMirror that doc-canvas uses. Its
  schema is a file that a test writes from the editor's own. `engine/crates/doc-live` has suggestions, block
  ids, anchors and git conflicts, as `core` has them for the page, and what only the program does: side files
  (`tracking.rs`), a file that changed on disk (`merge.rs`) and Claude's edits (`edits.rs`).
- **Sharing a document**: `engine/crates/doc-live/src/tree.rs` reads and writes the Yjs tree that the
  editor uses, as `@tiptap/y-tiptap` does. It uses the engine's own copy of yrs
  (`vendor/canvas-design/engine/patches/yrs`), because the published one can lose text on undo.
- **An open document and its files**: `engine/crates/doc-live/src/live.rs`, without what the engine does
  itself (when to save, watching the files, who is here).
- **The tools**: `engine/crates/doc-canvas` is the module of kind `doc`, with every tool. Their names,
  descriptions and arguments are in its `tools.json`, and what Claude is told about them all in
  `instructions.txt`.
- **The page's requests**, versions and embedded pages: the same crate, on the engine's server.
- **Waking Claude**: the same crate writes `.doc-canvas/studio.json` and the folders that the hooks read.
- **Diagrams, exports and checks**: `packages/diagram` and `packages/export` run as they are, in the
  JavaScript engine that `canvas-look` has too. `packages/engine-scripts` makes three scripts of them, and
  `engine/crates/doc-scripts` runs each in a process of its own, with limits on time and memory. The module
  of a diagram gets a process that nothing else uses. A script starts in about half a second and is kept for
  the next call; a very long document takes seconds to export.

The page has a folder of its own, `/k/doc/`, and names its files relative to it, so it can sit beside other
canvases' pages. `/` still serves it, for older links. Its requests are under `/api/doc/`, and live documents
are named `doc:<path>` on the sync socket. An end-to-end test (`csp.spec.ts`) fails if the page asks for
anything else.

## What the engine does

| Need                                         | In the engine                                                                                                   |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| MCP over stdio, with instructions            | `mcp.rs`; calls that only read can be cancelled                                                                 |
| Page, token link, Host and Origin checks     | `http.rs`; the same `DOC_CANVAS_PORT` and `_ALLOWED_HOSTS`                                                      |
| Sync socket and presence                     | `docs.rs`, the same y-websocket protocol                                                                        |
| Save after half a second, watch the disk     | `docs.rs`, through a module's `Persist`                                                                         |
| Brand kits                                   | `kits.rs`, the same format and search                                                                           |
| SVG to PNG for `look`                        | `render.rs`, on fonts the module loads                                                                          |
| One page address, embeds between canvases    | `hub.rs`, `embed.rs`                                                                                            |
| A page left open goes on in the next session | `docs.rs` tells copies of a document apart (`life`); `carryOver.ts` in the page brings what was typed meanwhile |
| Tool titles and hints                        | `ToolSpec`                                                                                                      |
| Frames from another address in the page      | `Module::frame_origins`; the module serves them                                                                 |

## The tests

- **In Rust**, beside each crate: `cargo test` in `engine/`.
- **From outside** (`pnpm test:engine`, `packages/engine-tests/test`): each test starts the program on a folder
  of its own and uses it as Claude Code and a page do, over MCP, HTTP and the sync socket.
- **Recordings.** Before the Node server went, it answered 36 random sessions of tool calls and requests
  (`packages/engine-tests/test/recorded`), and 750 saves, merges and changes (`engine/crates/parity/recorded`).
  The program gives the same answers. After a change that is meant to answer in another way, write them anew
  and read what changed: `pnpm test:engine recorded --update`, and `RECORD=1 cargo test -p parity`.
- **The page and the program** both read and write Markdown, propose changes, and read the shared tree:
  `pnpm engine:parity` gives both the same generated files and changes, and compares.
- **In a browser** (`pnpm test:e2e`): the program, the page and an MCP client together.

## What a release is

- A push to a pull request runs only lint, types and unit tests on GitHub. When it is ready, with `main` merged
  into it once, give it the label `ready to merge`: that runs the slow checks. `Everything has passed` fails
  until all of them have. Merge only when it is green.
- It also fails when the plugin changed after somebody last held the README against it, since the documentation site is
  made from the README. `node scripts/plugin.mjs readme` says what to look at and how to note it, in
  `docs/readme-review.json`. The release workflow looks at that note again.
- `names.yml` looks for names that must stay out, in files, commit messages and pull requests. The list is in the secret
  `FORBIDDEN_TERMS`, and `vendor/canvas-design/docs/PLUGIN.md` says what it holds.
- A check is not run again for files that it passed with. So after the merge `main` takes over the results and
  the plugin of the pull request, unless `main` had changed meanwhile. `scripts/ci-plan.mjs` says which files
  each check depends on.
- CI makes the plugin for a pull request that is ready, with a static program for Linux and one for Windows that
  needs nothing but Windows, both in `dist/engine/`. Both pass `--self-check`, the one for Linux with
  networking off. On both systems CI runs the end-to-end tests with that plugin and wakes the real Claude
  Code.
- When CI passes on `main`, the release workflow puts the plugin that CI made and tried on the `release`
  branch. It builds nothing again.
- The plugin on a system it has no program for says so in one sentence, with where the Node release is.
