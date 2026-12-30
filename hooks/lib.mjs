// @ts-check
/**
 * Shared code for the plugin's hooks. Hooks run on every prompt and edit, so this file has no
 * dependencies, reads only small files, and never throws: a hook that fails says nothing rather than
 * getting in the way of the session.
 */
import { readdirSync, realpathSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  STATE_DIR,
  claim,
  claimHolder,
  isAlive,
  listDir,
  markSeen,
  readJson,
  readStudios,
  requestKey,
  hasConfirmedOwner,
} from './claims.mjs';

export { STATE_DIR };

/** Suffix of a doc's sidecar folder (mirrors `SIDECAR_SUFFIX`). */
export const SIDECAR_SUFFIX = '.canvas';
/** Folders the sidecar scan never enters. */
const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  STATE_DIR,
  'dist',
  'coverage',
  '.venv',
  'target',
]);
/** Upper bounds that keep a scan of a large repo well under a hook's time budget. */
const SCAN_LIMITS = { entries: 50_000, ms: 1500 };

/**
 * @typedef {{ kind: string, name: string }} Author
 * @typedef {import('./claims.mjs').AnchorPart} AnchorPart
 * @typedef {{ quote: string, prefix: string, suffix: string, part?: AnchorPart }} Anchor
 * @typedef {{ id: string, threadId: string, author: Author, body: string, createdAt: string,
 *   anchor?: Anchor, status?: 'open' | 'resolved', toClaude?: boolean }} CommentFile
 * @typedef {import('./claims.mjs').PendingRequest} PendingRequest
 * @typedef {import('./claims.mjs').StudioFile} StudioFile
 * @typedef {{ pid: number, port: number, url: string, startedAt: string, protocol: number,
 *   open: string[] }} StudioInfo
 */

/**
 * Whether a hook file is the script Node was started with. Real paths, because a plugin folder reached
 * through a symlink gives the two different names.
 * @param {string} url the file's `import.meta.url`
 */
export function isMain(url) {
  try {
    return realpathSync(process.argv[1] ?? '') === realpathSync(fileURLToPath(url));
  } catch {
    return false;
  }
}

/** Reads the hook's JSON input from stdin; an empty or invalid input is `{}`. */
export async function readInput() {
  /** @type {Buffer[]} */
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(/** @type {Buffer} */ (chunk));
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    return value && typeof value === 'object' ? /** @type {Record<string, any>} */ (value) : {};
  } catch {
    return {};
  }
}

/**
 * The repo root the studio serves: the project dir Claude Code gives hooks, else the session's cwd.
 * @param {Record<string, any>} input
 */
export function projectRoot(input) {
  return resolve(process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd());
}

/**
 * Prints the JSON that adds `text` to Claude's context for this event, or nothing for empty text.
 * @param {string} event
 * @param {string} text
 */
export function emitContext(event, text) {
  if (!text) return;
  process.stdout.write(
    JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } }),
  );
}

/**
 * Runs a hook body so that any error ends the hook quietly with exit 0.
 * @param {() => Promise<void>} body
 */
export async function runHook(body) {
  try {
    await body();
  } catch (error) {
    if (process.env.DOC_CANVAS_HOOK_DEBUG) console.error(error);
  }
}

/**
 * The running studio for this repo, from its lock file, or null when there is none or its process
 * has stopped.
 * @param {string} root
 * @returns {StudioInfo | null}
 */
export function readStudio(root) {
  const info = readJson(join(root, STATE_DIR, 'studio.json'));
  if (!info || typeof info.pid !== 'number' || !isAlive(info.pid)) return null;
  return { ...info, open: Array.isArray(info.open) ? info.open.filter(isString) : [] };
}

/** The Claude Code process this hook runs for. */
export function claudePid() {
  return Number(process.env.CLAUDE_PID) || process.ppid;
}

/** How long a new studio is left for its own Claude's hooks to find. */
const CONFIRM_MS = 5000;

/**
 * The studio that serves this session, and the others in the repo. Only this session's own studio is
 * trusted to say what its person posted. It is the one this Claude process started, itself or through a
 * version manager's `node`. The session id decides only where process ids cannot: Claude Code did not
 * give the hook its own (`bySession`), or the studio could not look past its parent. Two terminals that
 * resumed one session share that id, and a Claude started from this one's shell has it as a parent, so a
 * studio whose own Claude has hooks is never taken for ours; a new one gets a moment to show that.
 * @param {string} root
 * @param {unknown} sessionId
 * @param {number} [owner]
 * @param {boolean} [bySession]
 */
export function studiosFor(
  root,
  sessionId,
  owner = claudePid(),
  bySession = !process.env.CLAUDE_PID,
) {
  const all = readStudios(root);
  const bySessionId = (/** @type {StudioFile} */ s) =>
    s.session !== '' && s.session === sessionId && (bySession || s.above === null);
  const maybe = all.filter(
    (s) => (s.above === owner || bySessionId(s)) && !hasConfirmedOwner(root, s.instance),
  );
  // Either way from now, so a clock set back does not make an old studio new.
  const settled = maybe.filter((s) => Math.abs(Date.now() - s.began) > CONFIRM_MS);
  const own =
    all.find((s) => s.owner === owner) ??
    settled.find((s) => s.above === owner) ??
    settled.sort((a, b) => b.began - a.began)[0];
  // One too new to tell is with the others, so nobody is told of its requests twice. The listener, or
  // the next prompt, brings them.
  return { own, others: all.filter((s) => s !== own) };
}

/** The shared rule, `asksAi` in canvas-design's `src/ai.ts`, which a hook has no copy of; a test compares the two. */
const ASKS_AI = /(?<![\p{L}\p{N}_])@(?:ai|claude)(?![/.-]?[\p{L}\p{N}_])/iu;

/**
 * Whether a comment asks Claude: marked by the canvas, or it mentions @ai or @claude.
 * @param {CommentFile} comment
 */
function asksClaude(comment) {
  return comment.toClaude === true || ASKS_AI.test(comment.body);
}

/**
 * Whether a thread waits on Claude: it is open, a person had the last word, and the thread is
 * addressed to Claude, because that comment or the first one asks, or Claude has already taken part.
 * The same rule as `needsClaude` in `packages/core/src/sidecar.ts`; a test compares the two.
 * @param {CommentFile[]} thread oldest first
 */
export function needsClaude(thread) {
  const first = thread.find((c) => c.id === c.threadId) ?? thread[0];
  const newest = thread[thread.length - 1];
  if (!first || !newest || first.status === 'resolved') return false;
  if (newest.author?.kind === 'claude') return false;
  // Ask AI opens its composer with an empty first comment; it is a request once posted.
  if (!newest.body.trim()) return false;
  return asksClaude(newest) || asksClaude(first) || thread.some((c) => c.author?.kind === 'claude');
}

/**
 * Every thread that is waiting on Claude, by the rule in {@link needsClaude}. Oldest first. In a very
 * large repo the walk stops early, and requests deeper in the tree may be missing.
 * @param {string} root
 * @returns {PendingRequest[]}
 */
export function pendingRequests(root) {
  /** @type {PendingRequest[]} */
  const pending = [];
  for (const sidecar of findSidecars(root)) {
    const base = sidecar.slice(0, -SIDECAR_SUFFIX.length);
    // `a.md` keeps its side files in `a.canvas/`; any other name keeps its extension, as in `a.markdown.canvas/`.
    const doc = toPosix(relative(root, /\.(md|markdown)$/i.test(base) ? base : `${base}.md`));
    for (const thread of readThreads(join(sidecar, 'comments'))) {
      const first = thread.find((c) => c.id === c.threadId) ?? thread[0];
      const newest = thread[thread.length - 1];
      if (!first || !newest || !needsClaude(thread)) continue;
      pending.push({
        doc,
        threadId: newest.threadId,
        commentId: newest.id,
        author: newest.author?.name,
        quote: first.anchor?.quote ?? '',
        part: partOf(first.anchor),
        body: newest.body,
        createdAt: newest.createdAt,
      });
    }
  }
  return pending.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/**
 * The diagram part a thread is on, when the canvas anchored it to one.
 * @param {unknown} anchor
 * @returns {AnchorPart | undefined}
 */
function partOf(anchor) {
  const part = /** @type {{ part?: unknown } | undefined} */ (anchor)?.part;
  if (!part || typeof part !== 'object') return undefined;
  const { diagram, name, text } = /** @type {Record<string, unknown>} */ (part);
  if (typeof diagram !== 'string' || typeof name !== 'string') return undefined;
  return typeof text === 'string' && text.trim() ? { diagram, name, text } : { diagram, name };
}

/**
 * Comment files grouped by thread, each thread oldest first.
 * @param {string} dir
 * @returns {CommentFile[][]}
 */
function readThreads(dir) {
  /** @type {Map<string, CommentFile[]>} */
  const threads = new Map();
  for (const name of listDir(dir)) {
    if (!name.endsWith('.json')) continue;
    const comment = readJson(join(dir, name));
    if (!isComment(comment)) continue;
    const list = threads.get(comment.threadId) ?? [];
    list.push(comment);
    threads.set(comment.threadId, list);
  }
  return [...threads.values()].map((list) =>
    list.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)),
  );
}

/**
 * Sidecar folders (`name.canvas/` beside `name.md`) under the root, found by a bounded walk.
 * @param {string} root
 * @returns {string[]}
 */
export function findSidecars(root) {
  /** @type {string[]} */
  const found = [];
  const started = Date.now();
  let entries = 0;
  const stack = [root];
  while (stack.length > 0) {
    const dir = /** @type {string} */ (stack.pop());
    let list;
    try {
      list = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of list) {
      if (++entries > SCAN_LIMITS.entries || Date.now() - started > SCAN_LIMITS.ms) {
        return found;
      }
      if (!entry.isDirectory() || SKIP_DIRS.has(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.name.endsWith(SIDECAR_SUFFIX)) found.push(path);
      else stack.push(path);
    }
  }
  return found;
}

/**
 * What a session without a studio holds claims as. It names the Claude process where that is known,
 * so a session resumed after its terminal was killed hears about what is still waiting.
 * @param {unknown} sessionId
 */
export function sessionHolder(sessionId) {
  return `session:${String(sessionId || 'default')}:${process.env.CLAUDE_PID ?? ''}`;
}

/**
 * The waiting requests this session should hear about with a prompt, claimed for it, so a prompt
 * mentions each once. That includes one the session was already woken for and has not answered, since
 * its turn may have failed or been interrupted. A request in a doc that only another session's canvas
 * has open, or that another session has taken, is left to that one.
 * @param {string} root
 * @param {unknown} sessionId
 * @param {PendingRequest[]} pending
 * @returns {PendingRequest[]}
 */
export function announce(root, sessionId, pending) {
  if (pending.length === 0) return [];
  const { own, others } = studiosFor(root, sessionId);
  const elsewhere = new Set(others.flatMap((s) => s.open).filter((d) => !own?.open.includes(d)));
  const session = sessionHolder(sessionId);
  return pending.filter((p) => {
    if (elsewhere.has(p.doc)) return false;
    const key = requestKey(p);
    const told = claimHolder(root, `${key}-${session}`) === session;
    if (!own) return !told && claim(root, `${key}-${session}`, session) !== 'held';
    const first = claim(root, key, own.instance);
    if (first === 'held' && claimHolder(root, key) !== own.instance) return false;
    markSeen(root, key, own.instance);
    // Told before its studio had started: not again.
    const fresh = claim(root, `${key}-prompt`, own.instance) !== 'held';
    return fresh && !(told && first === 'taken');
  });
}

/**
 * Shortens text to one line of at most `max` characters.
 * @param {string} text
 * @param {number} max
 */
export function oneLine(text, max) {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

/**
 * Whether `path` is inside `root` (or is it).
 * @param {string} root
 * @param {string} path
 */
export function isInside(root, path) {
  const rel = relative(root, path);
  return rel === '' || (!rel.startsWith('..') && !rel.startsWith(sep) && !/^[a-zA-Z]:/.test(rel));
}

/** @param {string} path */
export function toPosix(path) {
  return path.split(sep).join('/');
}

/**
 * One line of context per request, at most `max` of them, then a count of the rest.
 * @param {PendingRequest[]} requests
 * @param {number} max
 */
export function requestLines(requests, max) {
  const lines = requests.slice(0, max).map((request) => {
    const part = request.part;
    const label = part?.text ? ` ("${oneLine(part.text, 80)}")` : '';
    const about =
      part && !part.diagram
        ? ` on the ${oneLine(part.name, 80)}${part.text ? ` "${oneLine(part.text, 80)}"` : ''}`
        : part
          ? ` on part "${oneLine(part.name, 80)}"${label} of diagram "${oneLine(part.diagram, 80)}"`
          : request.quote
            ? ` on "${oneLine(request.quote, 80)}"`
            : '';
    const from = request.author ? `, from ${oneLine(request.author, 40)}` : '';
    return `- ${request.doc}${about} (thread ${request.threadId}${from}): ${oneLine(request.body, 200)}`;
  });
  if (requests.length > max) lines.push(`- and ${requests.length - max} more.`);
  return lines;
}

/** @param {unknown} value @returns {value is string} */
function isString(value) {
  return typeof value === 'string';
}

/**
 * @param {any} value
 * @returns {value is CommentFile}
 */
function isComment(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    isString(value.id) &&
    isString(value.threadId) &&
    isString(value.body) &&
    isString(value.createdAt)
  );
}
