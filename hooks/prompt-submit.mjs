#!/usr/bin/env node
// @ts-check
/**
 * UserPromptSubmit: announces comments and Ask AI requests that arrived from the canvas since the
 * last prompt, so the person never has to retype them in the terminal.
 */
import {
  announce,
  emitContext,
  projectRoot,
  readInput,
  requestLines,
  runHook,
  pendingRequests,
  isMain,
} from './lib.mjs';

/** At most this many requests are spelled out; the rest are counted. */
export const MAX_LISTED = 5;

/**
 * The context for requests this session has not been told about, and records them as announced.
 * @param {string} root
 * @param {unknown} [sessionId]
 */
export function promptContext(root, sessionId) {
  const fresh = announce(root, sessionId, pendingRequests(root));
  if (fresh.length === 0) return '';

  const lines = [
    `doc-canvas: ${fresh.length} new request${fresh.length === 1 ? '' : 's'} for Claude from the canvas:`,
    ...requestLines(fresh, MAX_LISTED),
  ];
  lines.push(
    'Use get_feedback for the full threads, and answer with reply or propose_edit. ' +
      'If the prompt is about something else, finish that first and mention these at the end.',
  );
  return lines.join('\n');
}

/**
 * Whether a turn was started by Claude Code rather than typed: a background task ending, or the
 * listening hook waking Claude, which has said what the turn is about already.
 * @param {unknown} prompt
 */
export function isNotification(prompt) {
  return typeof prompt === 'string' && /^\s*<task-notification>/.test(prompt);
}

if (isMain(import.meta.url)) {
  await runHook(async () => {
    const input = await readInput();
    if (isNotification(input.prompt)) return;
    emitContext('UserPromptSubmit', promptContext(projectRoot(input), input.session_id));
  });
}
