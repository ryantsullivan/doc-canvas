// @ts-check
/**
 * The small files through which the studio and the listening hook tell each other who is there and
 * who has which request, all in the git-ignored state folder:
 * - `studios/<pid>.json`: a running studio, the Claude process it serves, its open docs, and the
 *   requests posted in its canvas ({@link StudioFile}).
 * - `studios/<instance>.declined`: why that studio's session cannot be woken ({@link noteDeclined}).
 * - `listeners/<session>.json`: a hook waiting to wake its session ({@link ListenerFile}).
 * - `claims/<request>.json`: a request handed to Claude, and to which studio's session.
 *
 * The studio is the plugin's program, which follows the same rules (`engine/crates/doc-canvas/src/claims.rs`):
 * change both together. A studio or a listener counts as running while its process is alive and its file is kept fresh, because process
 * ids are used again. A claim lasts as long as the studio it names.
 */
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';

/** Name of the git-ignored runtime folder (mirrors `STATE_DIR` in `packages/core/src/protocol.ts`). */
export const STATE_DIR = '.doc-canvas';
/** How often a studio or listener refreshes its file, and how old a file may be and still count. */
export const HEARTBEAT_MS = 10_000;
export const STALE_MS = 60_000;

/**
 * @typedef {{ diagram: string, name: string, text?: string }} AnchorPart
 * @typedef {{ doc: string, threadId: string, commentId: string, author?: string, quote: string,
 *   part?: AnchorPart, body: string, createdAt: string }} PendingRequest
 * @typedef {{ pid: number, owner: number, above: number | null, session: string, instance: string, began: number,
 *   open: string[], posted: PendingRequest[], awaiting: string[] }} StudioFile
 * @typedef {{ pid: number, serves: string[] }} ListenerFile
 */

/** @param {string} root */
export const studiosDir = (root) => join(root, STATE_DIR, 'studios');
/** @param {string} root */
export const listenersDir = (root) => join(root, STATE_DIR, 'listeners');
/** @param {string} root */
const claimsDir = (root) => join(root, STATE_DIR, 'claims');

/**
 * The studios running in this repo, one per Claude session.
 * @param {string} root
 * @returns {StudioFile[]}
 */
export function readStudios(root) {
  return readRunning(studiosDir(root))
    .filter((s) => typeof s.instance === 'string')
    .map((s) => ({
      pid: s.pid,
      owner: Number(s.owner) || 0,
      above: typeof s.above === 'number' ? s.above : null,
      session: typeof s.session === 'string' ? s.session : '',
      instance: s.instance,
      began: Number(s.began) || 0,
      awaiting: Array.isArray(s.awaiting) ? s.awaiting : [],
      open: Array.isArray(s.open)
        ? s.open.filter((/** @type {unknown} */ p) => typeof p === 'string')
        : [],
      posted: Array.isArray(s.posted) ? s.posted : [],
    }));
}

/**
 * Whether Claude is waiting in `await_requests` for what happens in this doc (`*` is every doc).
 * @param {string[]} awaiting
 * @param {string} doc
 */
export const isAwaited = (awaiting, doc) => awaiting.includes('*') || awaiting.includes(doc);

/**
 * Notes that the Claude process which started this studio has hooks of its own, for as long as the
 * studio runs. No other session may take the studio for its own after that.
 * @param {string} root
 * @param {StudioFile} studio
 */
export function confirmOwner(root, studio) {
  try {
    // Written once: it says all there is to say, and nobody finds it half-written later.
    writeFileSync(ownedPath(root, studio.instance), JSON.stringify({ pid: studio.pid }) + '\n', {
      flag: 'wx',
    });
  } catch {
    // Others go by the process ids alone.
  }
}

/** Whether {@link confirmOwner} was called for a studio. @param {string} root @param {string} instance */
export const hasConfirmedOwner = (root, instance) => existsSync(ownedPath(root, instance));

/** @param {string} root @param {string} instance */
const ownedPath = (root, instance) => notePath(root, instance, 'owned');

/** @param {string} root @param {string} instance @param {string} kind */
const notePath = (root, instance, kind) =>
  join(studiosDir(root), `${instance.replace(/[^A-Za-z0-9_-]/g, '_')}.${kind}`);

/**
 * Notes that the listening hook ran for this studio's session and stood down: the session ends with
 * its answer (`once`), or the system does not say whether it does (`unknown`).
 * @param {string} root
 * @param {StudioFile} studio
 * @param {'once' | 'unknown'} why
 */
export function noteDeclined(root, studio, why) {
  try {
    const text = JSON.stringify({ pid: studio.pid, why }) + '\n';
    writeFileSync(notePath(root, studio.instance, 'declined'), text);
  } catch {
    // The canvas says only that Claude is not listening.
  }
}

/**
 * Why the hook stood down in a studio's session, or null when it did not.
 * @param {string} root
 * @param {string} instance
 * @returns {'once' | 'unknown' | null}
 */
export function declinedWhy(root, instance) {
  const why = readJson(notePath(root, instance, 'declined'))?.why;
  return why === 'once' || why === 'unknown' ? why : null;
}

/**
 * The files in a folder whose process is still running and keeps them fresh.
 * @param {string} dir
 * @returns {any[]}
 */
function readRunning(dir) {
  /** @type {any[]} */
  const out = [];
  for (const name of listDir(dir)) {
    if (!name.endsWith('.json')) continue;
    const path = join(dir, name);
    const file = readJson(path);
    if (file && isAlive(Number(file.pid)) && ageOf(path) < STALE_MS) out.push(file);
  }
  return out;
}

/** Milliseconds since a file was last written; endless when it is gone. @param {string} path */
function ageOf(path) {
  try {
    return Date.now() - statSync(path).mtimeMs;
  } catch {
    return Infinity;
  }
}

/** Marks a file as kept by a running process. @param {string} path */
export function touch(path) {
  const now = new Date();
  try {
    utimesSync(path, now, now);
  } catch {
    // Removed: its owner has ended.
  }
}

/** Removes files in a folder whose process has ended. @param {string} dir */
export function pruneStopped(dir) {
  for (const name of listDir(dir)) {
    const file = readJson(join(dir, name));
    if (!file || isAlive(Number(file.pid))) continue;
    remove(join(dir, name));
  }
}

/**
 * What a claim is filed under: the comment as it reads now, so an edited comment is a new request.
 * @param {{ commentId: string, body: string }} request
 */
export function requestKey({ commentId, body }) {
  return `${commentId}-${createHash('sha256').update(body).digest('hex').slice(0, 10)}`;
}

/**
 * Who holds a request: the instance of a running studio, `session:<id>` for a session without one,
 * or null when nobody does.
 * @param {string} root
 * @param {string} key from {@link requestKey}
 * @param {StudioFile[]} [studios]
 * @returns {string | null}
 */
export function claimHolder(root, key, studios = readStudios(root)) {
  const path = claimPath(root, key);
  const instance = readJson(path)?.instance;
  if (typeof instance !== 'string') return null;
  if (instance.startsWith('session:')) return ageOf(path) < SESSION_CLAIM_MS ? instance : null;
  return studios.some((s) => s.instance === instance) ? instance : null;
}

/**
 * Records that Claude has read a request this studio's session holds.
 * @param {string} root
 * @param {string} key
 * @param {string} instance
 */
export function markSeen(root, key, instance) {
  const path = claimPath(root, key);
  const held = readJson(path);
  if (held?.instance !== instance || !held.wake) return;
  const temp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    // Swapped in whole, so another session never finds the claim half-written and takes it over.
    writeFileSync(temp, JSON.stringify({ instance }) + '\n');
    renameSync(temp, path);
  } catch {
    // The page goes on saying it was sent.
    remove(temp);
  }
}

/**
 * Takes a request, so two sessions on one repo never both answer it.
 * - `taken`: it is this session's now.
 * - `held`: a session, this one included, already has it.
 * - `unrecorded`: the state folder cannot be written, so nobody can hold it.
 * @param {string} root
 * @param {string} key from {@link requestKey}
 * @param {string} instance
 * @param {boolean} [wake] whether it is taken to wake Claude, which has not read it yet
 * @returns {'taken' | 'held' | 'unrecorded'}
 */
export function claim(root, key, instance, wake = false) {
  const path = claimPath(root, key);
  const mark = randomBytes(6).toString('hex');
  const temp = `${path}.${mark}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(temp, JSON.stringify(wake ? { instance, wake } : { instance }) + '\n');
  } catch {
    return 'unrecorded';
  }
  try {
    for (let tries = 0; tries < 5; tries++) {
      try {
        // A link appears whole or not at all, so nobody reads half a claim.
        linkSync(temp, path);
        return 'taken';
      } catch (error) {
        const { code } = /** @type {NodeJS.ErrnoException} */ (error);
        if (code !== 'EEXIST') return copyClaim(temp, path);
      }
      if (claimHolder(root, key)) return 'held';
      // Left by a session that has ended: move it aside. Only one session's move succeeds.
      const aside = `${path}.${mark}.old`;
      try {
        renameSync(path, aside);
      } catch {
        continue;
      }
      const moved = readJson(aside)?.instance;
      const live = readStudios(root).some((s) => s.instance === moved);
      if (live) {
        // Another session took it over between the look and the move: give it back.
        try {
          linkSync(aside, path);
        } catch {
          // Claimed again already.
        }
        remove(aside);
        return 'held';
      }
      remove(aside);
    }
    return 'held';
  } finally {
    remove(temp);
  }
}

/**
 * For a file system without hard links.
 * @param {string} temp
 * @param {string} path
 */
function copyClaim(temp, path) {
  try {
    writeFileSync(path, readFileSync(temp), { flag: 'wx' });
    return 'taken';
  } catch (error) {
    return /** @type {NodeJS.ErrnoException} */ (error).code === 'EEXIST' ? 'held' : 'unrecorded';
  }
}

/**
 * Gives back every request these holders have, when their session ends or is cleared.
 * @param {string} root
 * @param {string[]} instances
 */
export function releaseClaims(root, instances) {
  const dir = claimsDir(root);
  for (const name of listDir(dir)) {
    const holder = readJson(join(dir, name))?.instance;
    if (instances.includes(holder)) remove(join(dir, name));
  }
}

/**
 * What a session without a studio was told is forgotten after this long. It only stops that session
 * from hearing the same thing twice; it keeps nothing from another session.
 */
const SESSION_CLAIM_MS = 7 * 24 * 3600 * 1000;

/**
 * @param {string} root
 * @param {string} key
 */
function claimPath(root, key) {
  return join(claimsDir(root), `${key.replace(/[^A-Za-z0-9_-]/g, '_')}.json`);
}

/** @param {number} pid */
export function isAlive(pid) {
  if (!(pid > 0)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to someone else.
    return /** @type {NodeJS.ErrnoException} */ (error).code === 'EPERM';
  }
}

/** @param {string} path */
function remove(path) {
  try {
    unlinkSync(path);
  } catch {
    // Already gone.
  }
}

/** @param {string} dir */
export function listDir(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/**
 * @param {string} path
 * @returns {any}
 */
export function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}
