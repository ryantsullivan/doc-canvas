import { expect, it } from 'vitest';
import { needsClaude, type CommentFile } from '../src';

it('decides when a thread needs Claude', () => {
  const comment = (kind: 'person' | 'claude', body: string, toClaude = false): CommentFile => ({
    id: 'c',
    threadId: 't',
    author: { kind, name: kind === 'claude' ? 'Claude' : 'Sam' },
    body,
    createdAt: '2026-12-20T10:00:00Z',
    ...(toClaude && { toClaude }),
  });
  const needs = (...comments: CommentFile[]) =>
    needsClaude({
      id: 't',
      anchor: { quote: 'x', prefix: '', suffix: '' },
      status: 'open',
      comments,
    });
  const ask = comment('person', 'Ask', true);
  const done = comment('claude', 'Done');
  expect(needs(comment('person', 'Looks off'))).toBe(false);
  expect(needs(ask)).toBe(true);
  expect(needs(comment('person', '@claude fix'))).toBe(true);
  expect(needs(comment('person', 'Is it so, (@AI)? Ask @ai.'))).toBe(true);
  expect(
    needs(comment('person', 'me@ai.test, @ai.test, @ai/kit, @ai-kit, @aim, @claude/x, é@ai')),
  ).toBe(false);
  expect(needs(ask, done)).toBe(false);
  expect(needs(ask, done, comment('person', 'Shorter please'))).toBe(true);
});
