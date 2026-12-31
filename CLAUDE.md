# doc-canvas

A live document editor packaged as a Claude Code plugin. One local program (`engine/`, in Rust) is both a
stdio MCP server and the web canvas on 127.0.0.1; every document stays a plain Markdown file in the repo.

## Layout

- `packages/core`: the shared ProseMirror schema (headless Tiptap extensions) and the Markdown ⇄
  ProseMirror JSON mappers. The page and the scripts build their schema from `coreExtensions()`, and the program has it as a file.
- `engine/`: the program: MCP tools over stdio, HTTP + WebSocket for the canvas, the live documents, the file
  watcher and the sidecar files, on the shared engine (`docs/ENGINE.md`).
- `packages/engine-tests`: tests that use the program from outside: `test/` over MCP, HTTP and the sync socket,
  `e2e/` in a browser, `parity/` against `core`, and `wake/` with the real Claude Code.
- `packages/engine-scripts`: the diagram and export packages as scripts that the Rust engine runs.
- `packages/web`: the React canvas (Tiptap editor, comments and suggestions UI).
- `vendor/canvas-design`: the shared design system (`@canvas/design`: tokens, fonts, icons,
  components, Claude's collaboration patterns, the brand kit format), vendored from
  https://github.com/ryantsullivan/canvas-design-system with `pnpm design:sync <tag-or-commit>`. Never edit it here; change it there
  and sync again.
- Plugin files at the root: `.claude-plugin/`, `.mcp.json`, `skills/`, `agents/`, `hooks/`, `evals/`,
  `assets/` (the icon, copied from canvas-design's `plugin-icons/`, and the README's screenshots).
- `packages/engine-tests/readme`: `pnpm readme:shots` takes the README's screenshots from the built plugin,
  with the made-up documents in `sample/`.
- `docs/PLAN.md` says what comes next and why: read it before starting anything new.
- `docs/PARITY.md` lists the features that have to work; `docs/DECISIONS.md` logs defaults chosen without asking.

## Rules

- Pure JavaScript dependencies only (WebAssembly is fine); no native modules, nothing fetched at run time.
- Any change to the schema in `core` must keep `pnpm test` round-trip tests green; add a fixture for
  new Markdown constructs.
- Run `pnpm check` before pushing (format, lint, types, unit tests). With the program that `pnpm build`
  makes: `pnpm test:engine`, and end-to-end `pnpm test:e2e`.
- Keep `README.md` true. A PR that changes what a person sees or does (a feature, a label, a command,
  a key, a setting, the install steps, a limit) updates the README in the same PR. If it changes how a
  screenshot looks, run `pnpm readme:shots <name>`, look at the new image and commit it. Its headings and
  their order are the same in every canvas plugin: follow `docs/README-TEMPLATE.md` in canvas-design. Link
  only to files that ship with the plugin, except between the `source-only` marks, which the release drops.
- What the page and the program both do must give the same results: `engine/crates/doc-markdown` and
  `packages/core/src/markdown`, `engine/crates/doc-live` and the rest of `core`. Change them together and run
  `pnpm engine:parity`. After a change to a tool in `engine/crates/doc-canvas/tools.json`, run
  `pnpm vitest run scripts/test/eval-tools.test.ts --update`. Recorded answers (`docs/ENGINE.md`) are only
  written anew for a change that is meant. In `engine/`, run `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`
  and `cargo test` before pushing. After a change to the schema, run
  `pnpm vitest run packages/core/test/engine-schema.test.ts --update`.
- The checks on GitHub take a while. Test here first, and add the label `ready to merge` only when nothing is left to
  push: it runs the slow checks. Merge when `Everything has passed` is green (`docs/ENGINE.md`).
- Before that label, run `node scripts/plugin.mjs readme`, hold `README.md` and `site/site.json` against what it lists,
  and commit the note that it asks for. It says when there is nothing to do. Without the note nothing is merged or released.
- When a PR completes a line of `docs/PARITY.md`, tick it in the same PR.
- Write user-facing copy in plain, calm sentences; no exclamation marks in the UI.
- Keep the repo generic: no company, client, product-environment or internal tool names anywhere
  (code, comments, docs, tests, fixtures, evals, commit messages, PR text). Say "a cloud dev
  environment" or "your organization", and use `*.example` hosts in tests.
