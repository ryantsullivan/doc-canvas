import type { DocMeta } from '@doc-canvas/core';

type Deaf = NonNullable<DocMeta['claudeDeaf']>;
/** Whether comments reach Claude at once, or else why they do not. */
export type Hearing = 'yes' | 'busy' | 'offline' | Deaf;

const NEXT = 'Comments wait here and reach it with your next message in Claude Code.';

/** What the Claude menu says about whether comments reach Claude at once. */
export const LISTENING_TEXT: Record<Hearing, { title: string; detail: string }> = {
  yes: { title: 'The AI is listening', detail: 'Comments to the AI reach it right away.' },
  busy: {
    title: 'The AI is not listening right now',
    detail: `It is busy, or its last turn was stopped. ${NEXT}`,
  },
  offline: {
    title: 'The AI is not listening right now',
    detail: 'This page has lost its Claude Code session. Comments wait here until it is back.',
  },
  once: {
    title: 'The AI reads comments with your next message',
    detail:
      'This Claude Code session ends after each answer, so it cannot wait for comments. They stay here until you write there again.',
  },
  unknown: {
    title: 'The AI reads comments with your next message',
    detail:
      'It is not clear whether this Claude Code session stays open, so comments stay here until you write there again.',
  },
  'no-hook': {
    title: 'The AI is not getting comments yet',
    detail:
      'Comments stay here until the AI looks for them. Ask in Claude Code to have the comments on this page read. If that happens every time, ask why.',
  },
};

/** Whether this session cannot be woken at all, rather than being busy for a moment. */
export const isDeaf = (hearing: Hearing | undefined): hearing is Deaf =>
  hearing === 'once' || hearing === 'unknown' || hearing === 'no-hook';
