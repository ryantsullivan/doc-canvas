#!/usr/bin/env node
// @ts-check
/**
 * In the background (`asyncRewake`), waits for a comment or Ask AI request from the canvas, then
 * exits with code 2, which wakes the session even when it is idle. Claude Code starts a new one when a
 * session starts, with each prompt, and when a turn ends or fails, so listening needs no command. One
 * also starts when Claude uses the doc tools, so a woken turn that is interrupted still leaves the
 * session listening.
 *
 * One listener runs per session. It writes `.doc-canvas/listeners/<session>.json` while it waits, so
 * the canvas can say whether Claude is listening, and a newer listener replaces an older one. Where a
 * session cannot be woken, it notes why beside the studio's file, so the canvas can say that too.
 */
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  HEARTBEAT_MS,
  claim,
  confirmOwner,
  declinedWhy,
  isAlive,
  isAwaited,
  listenersDir,
  noteDeclined,
  pruneStopped,
  readJson,
  readStudios,
  requestKey,
  touch,
} from './claims.mjs';
import {
  claudePid,
  projectRoot,
  readInput,
  requestLines,
  runHook,
  studiosFor,
  isMain,
} from './lib.mjs';
import { argsOf, sessionKind } from './session-kind.mjs';

/** At most this many requests are spelled out; get_feedback has them all. */
const MAX_LISTED = 5;
const POLL_MS = 700;
/** How long a studio may take to write down a doc that was just opened. */
const OPEN_WAIT_MS = 2000;
/** How long a session a program feeds waits for its studio: until one just started counts as its own. */
const STREAM_STUDIO_WAIT_MS = 8000;

/** @param {number} ms */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** @param {string} root @param {unknown} sessionId */
export function listenerPath(root, sessionId) {
  const name = String(sessionId || 'default').replace(/[^A-Za-z0-9_-]/g, '_');
  return join(listenersDir(root), `${name}.json`);
}

/**
 * Whether this session's own listener is waiting. Another session's may serve the same studio by
 * mistake until this one starts to listen.
 * @param {string} root
 * @param {unknown} sessionId
 * @param {string} instance
 */
function isListening(root, sessionId, instance) {
  const file = readJson(listenerPath(root, sessionId));
  return isAlive(Number(file?.pid)) && !!file.serves?.includes(instance);
}

/**
 * What Claude is told when it wakes.
 * @param {import('./lib.mjs').PendingRequest[]} requests
 */
export function wakeText(requests) {
  const one = requests.length === 1;
  return [
    `doc-canvas: not an error. The person left ${one ? 'a request' : `${requests.length} requests`} for you in the canvas:`,
    ...requestLines(requests, MAX_LISTED),
    `Handle ${one ? 'it' : 'each'} now with the doc-canvas tools: get_feedback for the full thread, write_section for a draft, propose_edit or add_block for a change, ` +
      `and reply in the thread to answer or to say in one sentence what you did. Leave the thread open, and keep the terminal to one short line. ` +
      `You are listening again as soon as this turn ends.`,
  ].join('\n');
}

/**
 * Waits until there is something to wake Claude for: a request a person posted in the canvas this
 * session serves. Comments that arrive any other way, such as with a git pull or an imported review,
 * may be anyone's words, so they wait for the person's next prompt.
 * @param {string} root
 * @param {unknown} sessionId
 * @param {{ owner: number, streams?: boolean, pollMs?: number, studioWaitMs?: number,
 *   openWaitMs?: number }} options `streams`: a program feeds the session its messages. A script that
 *   sends just one would wait for this hook to end, so it listens only once a doc is open.
 * @returns {Promise<string>} what to tell Claude, or '' when this listener is no longer needed
 */
export async function listen(root, sessionId, options) {
  const { owner, streams = false, pollMs = POLL_MS, openWaitMs = OPEN_WAIT_MS } = options;
  const { studioWaitMs = streams ? STREAM_STUDIO_WAIT_MS : 60_000 } = options;
  const ownStudio = () => studiosFor(root, sessionId, owner).own;
  // The studio starts beside the session. Without one there is no canvas to listen to, and nothing is
  // written into the repo.
  const deadline = Date.now() + studioWaitMs;
  while (!ownStudio()) {
    if (Date.now() >= deadline || !isAlive(owner)) return '';
    await sleep(pollMs);
  }
  const openBy = Date.now() + openWaitMs;
  while (streams && !ownStudio()?.open.length) {
    if (Date.now() >= openBy || !isAlive(owner)) return '';
    await sleep(pollMs);
  }

  const path = listenerPath(root, sessionId);
  mkdirSync(listenersDir(root), { recursive: true });
  pruneStopped(listenersDir(root));
  let serves = '';
  let beat = 0;
  try {
    while (isAlive(owner)) {
      if (beat && readJson(path)?.pid !== process.pid) return '';
      const studio = ownStudio();
      // A studio that is restarting is still ours; one that turned out to be another Claude's is not.
      const gone = !readStudios(root).some((s) => s.instance === serves);
      const now = studio?.instance ?? (gone ? serves : '');
      if (now !== serves) {
        serves = now;
        if (studio?.owner === owner) confirmOwner(root, studio);
        writeFileSync(path, JSON.stringify({ pid: process.pid, serves: now ? [now] : [] }) + '\n');
        beat = Date.now();
      } else if (beat && Date.now() - beat >= HEARTBEAT_MS) {
        touch(path);
        beat = Date.now();
      }
      // Only what can be recorded as handed over, so Claude is never woken twice for one request.
      // While Claude waits in `await_requests`, the tool hands them over instead.
      const ready =
        studio?.posted.filter(
          (p) =>
            !isAwaited(studio.awaiting, p.doc) &&
            claim(root, requestKey(p), studio.instance, true) === 'taken',
        ) ?? [];
      if (ready.length > 0) return wakeText(ready);
      await sleep(pollMs);
    }
    return '';
  } finally {
    // Leave the file to a newer listener that has replaced this one.
    if (readJson(path)?.pid === process.pid) unlinkSync(path);
  }
}

if (isMain(import.meta.url)) {
  await runHook(async () => {
    const input = await readInput();
    const root = projectRoot(input);
    const owner = claudePid();
    const own = studiosFor(root, input.session_id, owner).own;
    // Most tool calls change nothing: somebody listens already, or nobody ever will.
    if (input.hook_event_name === 'PostToolUse' && own) {
      if (isListening(root, input.session_id, own.instance)) return;
      if (declinedWhy(root, own.instance) === 'once') return;
    }
    const kind = await sessionKind(process.env, () => argsOf(owner));
    if (kind === 'once' || kind === 'unknown') {
      if (own) noteDeclined(root, own, kind);
      return;
    }
    const text = await listen(root, input.session_id, { owner, streams: kind === 'streams' });
    if (!text) return;
    process.stderr.write(text);
    process.exitCode = 2;
  });
}
