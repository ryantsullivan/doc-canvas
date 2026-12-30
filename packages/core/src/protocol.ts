/**
 * The contract between the program (`engine/crates/doc-canvas`) and the canvas: a change here is a change to
 * what they send each other, so change both, and keep it small.
 */
import { AI } from './ai.js';

/**
 * The kind of file this canvas owns. The shared engine serves several canvases on one port and tells
 * them apart by kind: a page at `/k/<kind>/`, its requests under `/api/<kind>/`, and live documents
 * named `<kind>:<path>`.
 */
const KIND = 'doc';

/** Where the canvas page is served. Its files are named relative to it. */
export const PAGE_PATH = `/k/${KIND}/`;

/** The name of a doc's live document on the sync socket: `doc:docs/prd.md`. */
export function docKey(path: string): string {
  return `${KIND}:${path}`;
}

/** Name of the git-ignored runtime folder at the repo root. */
export const STATE_DIR = '.doc-canvas';

/** Suffix of a doc's sidecar folder: `docs/prd.md` keeps its comments in `docs/prd.canvas/`. */
export const SIDECAR_SUFFIX = '.canvas';

/**
 * The live Yjs document for one Markdown file.
 * - `FRAGMENT`: the ProseMirror content (Tiptap's Collaboration `field`).
 * - `META`: a Y.Map of {@link DocMeta} keys.
 * - `THREADS`: a Y.Map from thread id to {@link import('./sidecar.js').CommentThread} (plain JSON values).
 * - `SUGGESTIONS`: a Y.Map from suggestion id to {@link import('./sidecar.js').SuggestionMeta}; the
 *   suggested text itself lives in the content as suggestion marks carrying the same id.
 */
export const Y_KEYS = {
  FRAGMENT: 'default',
  META: 'meta',
  THREADS: 'threads',
  SUGGESTIONS: 'suggestions',
  COPIES: 'copies',
} as const;

/**
 * Of the map `copies`: text that someone deleted and brought back has new ids in the shared document. The
 * key is the first old id, as `client:clock`, and this is how many follow on it, and the first new id.
 */
export type Copy = [length: number, client: number, clock: number];

/** How Claude's tool edits land: decided per doc, shown and switchable in the canvas. */
export type ClaudeMode = 'auto' | 'suggest' | 'direct';

export type ReviewState = 'draft' | 'in-review' | 'approved';

/** One entry of a doc's decision log. */
export interface ReviewDecision {
  date: string;
  decision: string;
  /** Who recorded it: a person's name, or Claude. */
  by: string;
}

export interface DocMeta {
  /** Raw YAML frontmatter, or null. */
  frontmatter: string | null;
  /**
   * `auto` (default): direct edits while the doc is empty or only Claude's own draft, which no person
   * edited or commented on, or Claude is drafting a new section. Suggestions otherwise, and in review.
   */
  claudeMode: ClaudeMode;
  reviewState: ReviewState;
  /** The decision log from `review.json`, oldest first, so every open page shows it live. */
  decisions?: ReviewDecision[];
  /**
   * Set when the file on disk could not be read as a document (git conflict markers). The canvas shows
   * the conflicts and the studio never writes the file while this is set.
   */
  conflict: boolean;
  /**
   * Set while the file is gone: moved or deleted outside the canvas. Nothing is saved then. The page
   * takes it away when the person keeps the document where it was.
   */
  gone?: boolean;
  /**
   * The `mark` of the last restored version, set together with its text: the page that restored it then
   * knows which change was its own, and undo takes it back.
   */
  restored?: string;
  /**
   * Set while the file on disk is not UTF-8 text, because another program saved it so while it was open.
   * Its letters would be lost in a merge, so nothing is read from it or written to it then.
   */
  notUtf8?: boolean;
  /**
   * The diagrams of this doc that changed since it opened, by file name (the block's `src` without
   * `diagrams/` and `.svg`): a new `rev` means the canvas fetches the drawing again from
   * `ROUTES.diagram`. `issues` is set when the module on disk no longer builds (the last good SVG
   * stays on disk).
   */
  diagrams?: Record<string, DiagramState>;
  /**
   * Whether a comment to Claude posted now reaches it at once: a session is waiting for requests.
   * False while Claude is busy or no session listens; the comment then waits for its next turn.
   */
  claudeListening?: boolean;
  /**
   * Why comments cannot wake this Claude session at all, when that is so: it ends with its answer
   * (`once`), nothing says whether it does (`unknown`), or the plugin's hook never started
   * (`no-hook`). Comments then wait for the person's next message to Claude.
   */
  claudeDeaf?: 'once' | 'unknown' | 'no-hook' | null;
  /** The facts whose source was looked for, with what is known of it. */
  facts?: FactView[];
  /** A rule for how Claude writes, that it asks the person about here. */
  ruleOffer?: RuleOffer | null;
  /** Ids of the comments waiting for an answer that Claude has been given. */
  claudeSeen?: string[];
  /**
   * Ids of the waiting comments that do not wake Claude, because they were not posted in this canvas
   * since it started (left earlier, pulled from git, imported). They come with the next prompt.
   */
  claudeQueued?: string[];
}

/** A rule on offer. When the person agrees to it, it goes into `writing-style.md`. */
export interface RuleOffer {
  id: string;
  rule: string;
  /** Where it comes from, in Claude's words. */
  why: string;
}

/** Words that state a fact, and where that is from. Kept in `<name>.canvas/facts.json`. */
export interface FactView {
  id: string;
  quote: string;
  prefix: string;
  suffix: string;
  /** `at`: a file (`data/visits.csv:4`), a web address, a comment's id, or who said it. */
  source?: { at: string; words?: string };
  /** `told` for a source that cannot be looked up, such as a web page. */
  state: 'none' | 'holds' | 'changed' | 'told';
}

export interface DiagramState {
  rev: string;
  ok: boolean;
  issues?: { code: string; message: string; line?: number }[];
}

/** `GET ROUTES.diagram`: one drawing, built from its module, with colours left as tokens. */
export interface DiagramView extends DiagramState {
  svg: string;
  width: number;
  height: number;
  /** Every editable label, by id, with its words. */
  labels: { id: string; text: string }[];
  /** The named parts a comment can attach to. */
  anchors: string[];
  /**
   * The rows that the module draws from, as CSV, and the labels whose words stand in the module. The
   * other labels come from the rows. The person changes the rows as the label `$data`.
   */
  rows?: { csv: string; words: string[] };
  issues: { code: string; message: string; line?: number }[];
}

/** `POST ROUTES.mermaid`: a Mermaid flowchart previewed as a drawing, colours left as tokens. */
export interface MermaidPreview {
  ok: boolean;
  /** '' when it does not convert or build; ids are prefixed per text, so previews never collide. */
  svg: string;
  issues: { code: string; message: string; line?: number }[];
  /** Mermaid features the drawing leaves out (styles, click handlers, and the like). */
  warnings: string[];
}

/**
 * `POST ROUTES.mermaidConvert`: the files written for a Mermaid block turned into a diagram. The
 * canvas replaces the code block with `:::diagram{id src alt}` in its own transaction, so the
 * person's undo brings the code block back.
 */
export interface MermaidConverted {
  id: string;
  src: string;
  alt: string;
}

export type AuthorKind = 'person' | 'claude' | 'disk';

export interface Author {
  kind: AuthorKind;
  name: string;
}

/** What people see Claude called. In saved files its kind is `claude`, whatever the name beside it. */
export const CLAUDE: Author = { kind: 'claude', name: AI };

/** What each side publishes in Yjs awareness. */
export interface PresenceState {
  user: { name: string; color: string; kind: AuthorKind };
  /** One short line saying what Claude is doing ("Drafting Risks"), shown in the status bar. */
  status?: string;
  /** The passage Claude is working on, as Yjs relative positions (JSON), shown as a soft highlight. */
  working?: { anchor: unknown; head: unknown } | null;
}

/** A doc as listed in the workspace. Paths are POSIX, relative to the repo root. */
export interface WorkspaceInfo {
  root: string;
  /** Empty when the page asks with `?docs=none`. */
  docs: DocSummary[];
  frame: string | null;
  /** The person's name in git, which goes on what they write. Null when git has none. */
  person: string | null;
}

/** A brand kit the canvas can use as a theme. */
export interface KitSummary {
  id: string;
  label: string;
  version: string;
  /** An installed kit plugin, or the local folder named by `DOC_CANVAS_KIT_PATH`. */
  source: 'plugin' | 'local';
}

/** A kit that was found but cannot be used: its plugin's (or folder's) name and why, in plain sentences. */
export interface KitProblem {
  source: 'plugin' | 'local';
  name: string;
  errors: string[];
}

export interface DocSummary {
  path: string;
  title: string;
  reviewState: ReviewState;
  updatedAt: string;
  openThreads: number;
  openSuggestions: number;
}

/** A doc as the home page shows it. */
export interface HomeDoc {
  path: string;
  title: string;
  reviewState: ReviewState;
  updatedAt: string;
  words: number;
  /** The beginning of its Markdown, for a picture of it. Only the docs that changed last have it. */
  start?: string;
  /** Why it cannot be opened, in plain sentences. */
  problem?: string;
  /** What the person can say to Claude about that. */
  ask?: string;
}

/** A deleted doc that can be put back. */
export interface DeletedDoc {
  id: string;
  path: string;
  title: string;
  deletedAt: string;
}

/**
 * HTTP routes the studio serves to the canvas, at the root of the server whatever the page's address.
 * All require the session cookie the token link sets. Bodies are JSON.
 */
export const ROUTES = {
  /** POST `{ doc, id, action: 'keep' | 'source' | 'remove', source? }` → `{ ok }`. See {@link FactView}. */
  fact: '/api/doc/fact',
  /** POST `{ id, action: 'agree' | 'refuse', rule? }` → `{ file }`. See {@link RuleOffer}. */
  rule: '/api/doc/rule',
  /** POST `{ doc, suggestions: [{ id, before, after, reason }] }`: those of Claude's that were rejected. */
  rejected: '/api/doc/rejected',
  /**
   * GET → `{ root, docs: DocSummary[], frame: string | null, person: string | null }`. `frame` is the frame origin's base
   * URL (origin and token), for sandboxed iframes: `${frame}/repo/<path>` for an HTML file in the
   * repo, `${frame}/block?doc=<path>&bid=<id>` for an inline HTML embed.
   * Null when the studio runs without one.
   */
  workspace: '/api/doc/workspace',
  /**
   * POST `{ path, title?, template?, exclusive? }` → `{ path }`; creates the file (blank, with the
   * title as its heading, unless a template is named), or opens it when it exists. With `exclusive: true`, a doc already open or on disk answers
   * 409 `{ error: "There is already a document at <path>." }` instead.
   */
  createDoc: '/api/doc/docs',
  /** GET → `{ docs: HomeDoc[] }`, the last changed first. */
  home: '/api/doc/home',
  /**
   * POST `{ path }` → `{ path }`: a copy beside the doc, with its diagrams and pictures but without
   * its comments and suggestions.
   */
  copyDoc: '/api/doc/copy',
  /**
   * POST `{ path }` → `{ id }`: moves the doc and its side files to a folder that git ignores. While a
   * page shows the doc it stays, and the answer is 409 `{ error }`.
   */
  deleteDoc: '/api/doc/delete',
  /** POST `{ id }` → `{}`: brings back what `deleteDoc` moved, unless something has taken its place (409). */
  undeleteDoc: '/api/doc/undelete',
  /**
   * GET `?doc=<path>` → `{ exists, problem? }`: whether there is a doc at that path, and why it cannot be
   * opened when that is so.
   */
  docExists: '/api/doc/exists',
  /** GET `?q=` → `{ results: { path, title, line, text }[] }`: the first line of each doc that has the words. */
  search: '/api/doc/search',
  /** GET → `{ templates: { name, title, description, text }[] }`, with `{{title}}` in the text. */
  templates: '/api/doc/templates',
  /** POST raw bytes with `?doc=<path>&name=<file>` → `{ src }`, a path relative to the doc. */
  assets: '/api/doc/assets',
  /** GET `?doc=<path>` → `{ backlinks: { path, title, text }[] }`. */
  backlinks: '/api/doc/backlinks',
  /** GET `/api/doc/files/<repo path>`: read-only files under the root (images, CSV). */
  files: '/api/doc/files/',
  /**
   * POST `{ path, redo? }` → `{ undone, remaining }`: undo Claude's last tool edit in that doc, and only
   * that, or with `redo` bring back the last one that was undone.
   * The live doc's meta key `claudeUndo` holds how many steps can be undone.
   */
  claudeUndo: '/api/doc/claude/undo',
  /**
   * GET `?doc=<path>` → `{ versions: { id, kind, date, author, message }[] }`, newest first: the
   * commits that changed the doc and the session's snapshots.
   */
  history: '/api/doc/history',
  /** GET `?doc=<path>&id=<version id>` → `{ markdown }`. */
  version: '/api/doc/history/version',
  /**
   * POST `{ path, id, mark? }` → `{ restored, snapshot }`: the doc as it was, after a snapshot of it now.
   * `mark` comes back in the document's meta (`restored`).
   */
  restore: '/api/doc/history/restore',
  /**
   * GET → `{ kits: KitSummary[], active: string | null, problems: KitProblem[] }`; POST
   * `{ active: id | null }` chooses the kit for this repo (null is the neutral theme) → the same shape.
   * `problems` lists kits that were found but cannot be used, with the reasons.
   */
  kits: '/api/doc/kits',
  /** GET `/api/doc/kits/<id>/<file>`: a file of a kit (`kit.json`, tokens, fonts, logo), same origin. */
  kitFiles: '/api/doc/kits/',
  /**
   * POST `{ path, state?, decision?, by? }` → `{ state, decisions }`: set the review state and/or
   * record a decision (by the person named, from the canvas). The live doc's meta keys
   * `reviewState` and `decisions` carry both to every open page.
   */
  review: '/api/doc/review',
  /**
   * GET `?doc=<path>&file=<name>` → `DiagramView`. `file` is the block's `src` without the folder and
   * `.svg` (usually the diagram id). 404 when the module is missing.
   */
  diagram: '/api/doc/diagram',
  /**
   * POST `?doc=<path>&format=docx|html&suggestions=original|accepted|tracked&anyway=1`, with the
   * page's `Y.encodeSnapshot` as the body (or none) → the file, as an attachment named after the
   * doc: Word, or the offline review copy (open it and print to save a PDF). The studio first waits
   * up to 3 s for the snapshot's edits to arrive over the sync socket (409 when they do not).
   * `suggestions` defaults to `original` for Word and `tracked` for the review copy. 409 while the
   * doc has conflict markers, and, unless `anyway=1`, 409 `{ error, blockers: { message, quote,
   * blockId }[] }` when the checks find problems to fix before sharing. Nothing is written to disk.
   */
  export: '/api/doc/export',
  /**
   * POST `{ path, file, label, text }` → `DiagramState`: the person changed the words of one label in
   * place. The module is rewritten at that literal only, rebuilt, and both files are saved.
   */
  diagramLabel: '/api/doc/diagram/label',
  /**
   * POST `{ text, block? }` → `MermaidPreview`: a Mermaid flowchart converted and built in throwaway
   * workers (never on the canvas origin). Text over 64 KB is refused with 413; a chart over 150 nodes
   * or 300 links answers with a `size` issue. Results are cached by text. Previews convert one at a
   * time; give `block` (the code block's bid) and a preview still waiting when a newer text for the
   * same block arrives answers with a `stale` issue, which the canvas ignores.
   */
  mermaid: '/api/doc/mermaid',
  /**
   * POST `{ path, bid, text? }` → `MermaidConverted`: turn the Mermaid code block `bid` into an editable
   * diagram. The studio writes `<name>.canvas/diagrams/<id>.jsx` and `.svg` (the id comes from the
   * chart's first words, made unique in the doc) and leaves the doc to the canvas. 409 when the
   * block is gone or is not Mermaid, or when `text` (the chart as the person saw it) is given and
   * differs from the block in the live doc; 422 with `MermaidPreview` when it does not build.
   */
  mermaidConvert: '/api/doc/mermaid/convert',
  /**
   * POST `{ path, choices, expected }` → `{ resolved: true }`: resolve the git conflict the canvas shows.
   * `choices` has one of `ours`, `theirs` or `both` per conflict, in order (see `parseConflicts`);
   * `expected` is the doc meta's `conflictRev` the choices were made on. 409 when the doc is not in
   * conflict or the file changed since (read the doc's meta again and ask anew).
   */
  conflict: '/api/doc/conflict',
  /** WebSocket `?doc=doc:<path>` (see {@link docKey}): the y-websocket sync and awareness protocol for that doc. */
  ws: '/ws',
} as const;
