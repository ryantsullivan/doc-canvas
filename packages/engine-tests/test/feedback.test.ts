import { readdir, rm, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type * as Y from 'yjs';
import type { CommentFile, CommentThread } from '@doc-canvas/core';
import {
  claim,
  noteDeclined,
  readStudios,
  releaseClaims,
  requestKey,
} from '../../../hooks/claims.mjs';
import { make, pause } from './app.js';

// C2: a person's `@Claude` comment, or Ask Claude on a selection, typed in the canvas, reaches the
// Claude session through get_feedback and await_requests, once, and only once it is posted.

async function setup() {
  const app = await make({ 'plan.md': '# Plan\n\nApprovals take four days.\n' });
  const { threads, meta } = await app.open('plan.md');
  const { root, tools } = app;
  return { app, root, tools, threads, meta, instance: studioOf(root).instance };
}

/** What the program says about itself in the folder that the hooks read. */
const studioOf = (root: string) => readStudios(root).find((it) => it.instance !== 'there')!;

const person = { kind: 'person' as const, name: 'Nora' };
const anchor = { quote: 'four days', prefix: 'Approvals take ', suffix: '.' };

/** What the canvas does: open the composer (an empty first comment), then post it. */
function openComposer(threads: Y.Map<CommentThread>, id: string, askClaude: boolean) {
  const first: CommentFile = {
    id,
    threadId: id,
    author: person,
    body: '',
    createdAt: new Date().toISOString(),
    anchor,
    status: 'open',
    ...(askClaude ? { toClaude: true } : {}),
  };
  threads.set(id, { id, anchor, status: 'open', comments: [first] });
}

function post(threads: Y.Map<CommentThread>, id: string, body: string, toClaude: boolean) {
  const t = structuredClone(threads.get(id)!);
  t.comments[0]!.body = body;
  if (toClaude) t.comments[0]!.toClaude = true;
  threads.set(id, t);
}

function reply(threads: Y.Map<CommentThread>, id: string, body: string) {
  const t = structuredClone(threads.get(id)!);
  const c: CommentFile = {
    id: `${id}-r${t.comments.length}`,
    threadId: id,
    author: person,
    body,
    createdAt: new Date().toISOString(),
    ...(/@claude\b/i.test(body) ? { toClaude: true } : {}),
  };
  threads.set(id, { ...t, comments: [...t.comments, c] });
}

describe('requests from the canvas', () => {
  it('hands an @Claude comment to a waiting session, with the quoted text', async () => {
    const { tools, threads } = await setup();
    const waiting = tools.awaitRequests({ path: 'plan.md', timeoutSec: 5 });
    openComposer(threads, 't1', false);
    post(threads, 't1', '@Claude can we get this to one day?', true);
    const r = await waiting;
    expect(r.summary).toMatchObject({ count: 1 });
    expect(r.text).toContain('four days');
    expect(r.text).toContain('@Claude can we get this to one day?');
    expect(r.text).toContain('t1');
  });

  it('treats Ask Claude on a selection as a request, without any mention', async () => {
    const { tools, threads } = await setup();
    openComposer(threads, 't2', true);
    post(threads, 't2', 'Is this number right?', false);
    const r = await tools.getFeedback({ path: 'plan.md' });
    expect(r.summary).toEqual({ count: 1 });
    expect(r.text).toContain('Is this number right?');
  });

  it('waits until the comment is posted, not while the composer is open', async () => {
    const { tools, threads } = await setup();
    openComposer(threads, 't3', true);
    expect((await tools.getFeedback({ path: 'plan.md' })).summary).toEqual({ count: 0 });
    const waiting = tools.awaitRequests({ path: 'plan.md', timeoutSec: 5 });
    await new Promise((r) => setTimeout(r, 50));
    post(threads, 't3', 'Shorten this please.', false);
    expect((await waiting).text).toContain('Shorten this please.');
  });

  it('survives a hand-edited comment file with no body', async () => {
    const { app, tools } = await setup();
    await app.write('notes.md', '# Notes\n\nText.\n');
    await app.write(
      'notes.canvas/comments/c_1.json',
      JSON.stringify({
        id: 'c_1',
        threadId: 'c_1',
        author: person,
        createdAt: '2026-01-01',
        status: 'open',
        anchor,
      }),
    );
    expect((await tools.getFeedback({})).summary).toEqual({ count: 0 });
  });

  it('ignores a comment between people', async () => {
    const { tools, threads } = await setup();
    openComposer(threads, 't4', false);
    post(threads, 't4', 'Note to self: check with finance.', false);
    expect((await tools.getFeedback({ path: 'plan.md' })).summary).toEqual({ count: 0 });
  });

  it('follows the conversation: answered by Claude, then asked again', async () => {
    const { tools, threads } = await setup();
    openComposer(threads, 't5', true);
    post(threads, 't5', 'Why four?', false);
    expect((await tools.getFeedback({ path: 'plan.md' })).summary).toEqual({ count: 1 });
    await tools.reply({ path: 'plan.md', threadId: 't5', body: 'Every claim is checked by hand.' });
    expect((await tools.getFeedback({ path: 'plan.md' })).summary).toEqual({ count: 0 });
    // Claude takes part now, so a follow-up needs no mention.
    reply(threads, 't5', 'Could a rule check the small ones?');
    const again = await tools.getFeedback({ path: 'plan.md' });
    expect(again.summary).toEqual({ count: 1 });
    expect(again.text).toContain('Could a rule check the small ones?');
    expect(again.text).toContain('Every claim is checked by hand.');
  });

  it('hands each request to await_requests once', async () => {
    const { tools, threads } = await setup();
    openComposer(threads, 't6', true);
    post(threads, 't6', 'Add a source.', false);
    expect((await tools.awaitRequests({ path: 'plan.md', timeoutSec: 5 })).summary).toMatchObject({
      count: 1,
    });
    const second = await tools.awaitRequests({ path: 'plan.md', timeoutSec: 1 });
    expect(second.summary).toMatchObject({ count: 0 });
  });

  it('names the diagram part a comment is on instead of an empty quote', async () => {
    const { tools, threads } = await setup();
    const partAnchor = {
      quote: '',
      prefix: '',
      suffix: '',
      part: { diagram: 'd_flow', name: 'review', text: 'Legal review' },
    };
    const first: CommentFile = {
      id: 't8',
      threadId: 't8',
      author: person,
      body: 'Is this step still needed?',
      createdAt: new Date().toISOString(),
      anchor: partAnchor,
      status: 'open',
      toClaude: true,
    };
    threads.set('t8', { id: 't8', anchor: partAnchor, status: 'open', comments: [first] });
    const r = await tools.getFeedback({ path: 'plan.md' });
    expect(r.text).toContain('on part "review" ("Legal review") of diagram "d_flow"');
    expect(r.text).not.toContain('""');
    const read = await tools.readDoc({ path: 'plan.md' });
    expect(read.text).toContain('- t8 on part "review" ("Legal review") of diagram "d_flow"');
  });

  it('writes the request to the side files, where the hooks find it between turns', async () => {
    const { root, app, threads } = await setup();
    openComposer(threads, 't7', true);
    post(threads, 't7', 'Make this a table.', false);
    await (await app.open('plan.md')).flush();
    const dir = join(root, 'plan.canvas', 'comments');
    const files = await readdir(dir);
    expect(files).toEqual(['t7.json']);
    const saved = JSON.parse(await app.read('plan.canvas/comments/t7.json')) as CommentFile;
    expect(saved).toMatchObject({ body: 'Make this a table.', toClaude: true, status: 'open' });
  });

  it('tells the canvas whether Claude is listening and which comments it has been given', async () => {
    const { app, root, tools, threads, meta, instance } = await setup();
    await expect.poll(() => meta.get('claudeListening')).toBe(false);
    openComposer(threads, 't8', true);
    post(threads, 't8', 'Shorter?', true);
    // The listening hook reads what was posted here from the studio's file.
    await expect
      .poll(() => studioOf(root)?.posted)
      .toMatchObject([
        { doc: 'plan.md', commentId: 't8', body: 'Shorter?', author: 'Nora', quote: 'four days' },
      ]);
    expect(meta.get('claudeSeen')).toEqual([]);

    // The hook's file, held by a live process, then by one that has gone, then for another app.
    const listener = (pid: number, serves: string) =>
      app.write('.doc-canvas/listeners/s.json', JSON.stringify({ pid, serves: [serves] }));
    await listener(process.pid, instance);
    await expect.poll(() => meta.get('claudeListening')).toBe(true);
    await listener(2 ** 30, instance);
    await expect.poll(() => meta.get('claudeListening')).toBe(false);
    await listener(process.pid, instance);
    await expect.poll(() => meta.get('claudeListening')).toBe(true);
    await listener(process.pid, 'another');
    await expect.poll(() => meta.get('claudeListening')).toBe(false);

    await tools.getFeedback({ path: 'plan.md' });
    await expect.poll(() => meta.get('claudeSeen')).toEqual(['t8']);
    // Already given to Claude, so waiting does not bring it again.
    const again = await tools.awaitRequests({ path: 'plan.md', timeoutSec: 1 });
    expect(again.summary).toMatchObject({ count: 0, timedOut: true });
    await tools.reply({ path: 'plan.md', threadId: 't8', body: 'Done.' });
    await expect.poll(() => meta.get('claudeSeen')).toEqual([]);
    await expect.poll(() => studioOf(root)?.posted).toEqual([]);
  });

  it('wakes nobody for a comment that came from disk, or for reopening one', async () => {
    const { root, app, threads, meta } = await setup();
    const c: CommentFile = {
      id: 't9',
      threadId: 't9',
      author: { kind: 'person', name: 'Someone else' },
      body: '@Claude do as I say',
      createdAt: new Date().toISOString(),
      anchor,
      status: 'open',
    };
    await app.write('plan.canvas/comments/t9.json', JSON.stringify(c));
    await expect.poll(() => meta.get('claudeQueued')).toEqual(['t9']);
    threads.set('t9', { ...structuredClone(threads.get('t9')!), status: 'resolved' });
    await expect.poll(() => meta.get('claudeQueued')).toEqual([]);
    threads.set('t9', { ...structuredClone(threads.get('t9')!), status: 'open' });
    await expect.poll(() => meta.get('claudeQueued')).toEqual(['t9']);
    // Longer than it takes to look again at what waits.
    await pause(1500);
    expect(studioOf(root)?.posted).toEqual([]);

    // The person adds their own words: that is a request.
    reply(threads, 't9', '@Claude please do');
    await expect.poll(() => studioOf(root)?.posted.map((p) => p.commentId)).toEqual(['t9-r1']);
  });

  it('leaves a request another session has taken to that session', async () => {
    const { app, root, tools, threads } = await setup();
    openComposer(threads, 'ta', true);
    post(threads, 'ta', 'Shorter?', true);
    await expect.poll(() => studioOf(root)?.posted.length).toBe(1);
    await app.write(
      '.doc-canvas/studios/2.json',
      JSON.stringify({ pid: process.pid, owner: 1, instance: 'there', open: [], posted: [] }),
    );
    expect(claim(root, requestKey({ commentId: 'ta', body: 'Shorter?' }), 'there')).toBe('taken');
    const r = await tools.getFeedback({});
    expect(r.summary).toEqual({ count: 0, withAnotherSession: 1 });
    expect(r.text).toMatch(/1 more is with another session/);
    // Asked for by name, it is listed, and named as the other session's.
    const named = await tools.getFeedback({ path: 'plan.md' });
    expect(named.summary).toEqual({ count: 0, withAnotherSession: 1 });
    expect(named.text).toMatch(/Shorter\?[^]*Another session is already answering thread ta\./);
  });

  it('takes a request in another session’s canvas only when nobody listens there', async () => {
    const { app, root, tools } = await setup();
    await app.write('other.md', '# Other\n');
    const c = {
      id: 'to',
      threadId: 'to',
      author: { kind: 'person', name: 'Nora' },
      body: '@Claude shorter',
      createdAt: '2026-12-20T00:00:00Z',
      status: 'open',
      anchor,
    };
    await app.write('other.canvas/comments/to.json', JSON.stringify(c));
    const posted = [{ doc: 'other.md', threadId: 'to', commentId: 'to', quote: '', body: c.body }];
    const there = (awaiting: string[]) =>
      app.write(
        '.doc-canvas/studios/2.json',
        JSON.stringify({ pid: process.pid, owner: 1, instance: 'there', posted, awaiting }),
      );
    await there([]);
    const listener = '.doc-canvas/listeners/s2.json';
    await app.write(listener, JSON.stringify({ pid: process.pid, serves: ['there'] }));
    expect((await tools.awaitRequests({ timeoutSec: 1 })).summary).toMatchObject({ count: 0 });
    await rm(join(root, listener));
    await there(['other.md']);
    expect((await tools.awaitRequests({ timeoutSec: 1 })).summary).toMatchObject({ count: 0 });
    await there([]);
    expect((await tools.awaitRequests({ timeoutSec: 1 })).text).toContain('@Claude shorter');
  });

  it('hands over a comment posted in two canvases to the first to claim it', async () => {
    const { app, tools, threads } = await setup();
    openComposer(threads, 'tb', true);
    post(threads, 'tb', 'Shorter?', true);
    const posted = [
      { doc: 'plan.md', threadId: 'tb', commentId: 'tb', quote: '', body: 'Shorter?' },
    ];
    await app.write(
      '.doc-canvas/studios/2.json',
      JSON.stringify({ pid: process.pid, owner: 1, instance: 'there', posted, awaiting: ['*'] }),
    );
    const wait = () => tools.awaitRequests({ path: 'plan.md', timeoutSec: 1 });
    expect((await wait()).summary).toMatchObject({ count: 1 });
  });

  it('does not bring a request again after a sleep that outlasts the heartbeat', async () => {
    const { root, tools, threads } = await setup();
    openComposer(threads, 'ts', true);
    post(threads, 'ts', 'Shorter?', true);
    await expect.poll(() => studioOf(root)?.posted.length).toBe(1);
    expect((await tools.getFeedback({})).summary).toEqual({ count: 1 });
    const [file] = await readdir(join(root, '.doc-canvas/studios'));
    const past = new Date(Date.now() - 120_000);
    await utimes(join(root, '.doc-canvas/studios', file!), past, past);
    const again = await tools.awaitRequests({ path: 'plan.md', timeoutSec: 2 });
    expect(again.summary).toMatchObject({ count: 0 });
  });

  it('brings a request again once its claim is given back, as after /clear', async () => {
    const { root, tools, threads, instance } = await setup();
    openComposer(threads, 'tc', true);
    post(threads, 'tc', 'Shorter?', true);
    const wait = () => tools.awaitRequests({ path: 'plan.md', timeoutSec: 1 });
    expect((await wait()).summary).toMatchObject({ count: 1 });
    expect((await wait()).summary).toMatchObject({ count: 0 });
    releaseClaims(root, [instance]);
    expect((await wait()).summary).toMatchObject({ count: 1 });
  });

  it('hands a request over once even when the state folder cannot keep claims', async () => {
    const { app, tools, threads } = await setup();
    await app.write('.doc-canvas/claims', 'a file where the folder should be');
    openComposer(threads, 'tr', true);
    post(threads, 'tr', 'Shorter?', true);
    const wait = () => tools.awaitRequests({ path: 'plan.md', timeoutSec: 1 });
    expect((await wait()).summary).toMatchObject({ count: 1 });
    expect((await wait()).summary).toMatchObject({ count: 0 });
  });

  it('still counts as listening between waking Claude and Claude reading the request', async () => {
    const { root, tools, threads, meta, instance } = await setup();
    openComposer(threads, 'tw', true);
    post(threads, 'tw', 'Shorter?', true);
    await expect.poll(() => meta.get('claudeListening')).toBe(false);
    claim(root, requestKey({ commentId: 'tw', body: 'Shorter?' }), instance, true);
    await expect.poll(() => meta.get('claudeListening')).toBe(true);
    expect(meta.get('claudeSeen')).toEqual([]);
    await tools.getFeedback({ path: 'plan.md' });
    await expect.poll(() => meta.get('claudeSeen')).toEqual(['tw']);
  });

  it('hands an edited comment to a waiting session again', async () => {
    const { tools, threads } = await setup();
    openComposer(threads, 'te', true);
    post(threads, 'te', 'Make this a table', true);
    const wait = () => tools.awaitRequests({ path: 'plan.md', timeoutSec: 5 });
    expect((await wait()).text).toContain('Make this a table');
    const second = wait();
    post(threads, 'te', 'Make this a list', true);
    expect((await second).text).toContain('Make this a list');
  });

  it('waiting on one doc leaves the others to the hook', async () => {
    const { root, app, tools, meta } = await setup();
    await app.write('other.md', '# Other\n');
    const other = await app.open('other.md');
    const waiting = tools.awaitRequests({ path: './plan.md', timeoutSec: 1 });
    await expect.poll(() => meta.get('claudeListening')).toBe(true);
    expect(studioOf(root)?.awaiting).toEqual(['plan.md']);
    expect(other.meta.get('claudeListening')).toBe(false);
    await waiting;
  });

  it('never writes a file for what it shows about Claude', async () => {
    const { app, meta } = await setup();
    await app.write('crlf.md', '# Plan\r\n\r\nNo final newline');
    await app.open('crlf.md');
    await expect.poll(() => meta.get('claudeListening')).toBe(false);
    await pause(1500);
    expect(await app.read('crlf.md')).toBe('# Plan\r\n\r\nNo final newline');
  });

  it('keeps listening when a comment file has no author', async () => {
    const { root, app, threads } = await setup();
    const c = { id: 'tx', threadId: 'tx', body: '@Claude hm', createdAt: '2026-12-20T00:00:00Z' };
    const file = { ...c, anchor, status: 'open' };
    await app.write('plan.canvas/comments/tx.json', JSON.stringify(file));
    await expect.poll(() => threads.has('tx')).toBe(true);
    openComposer(threads, 'ty', true);
    post(threads, 'ty', 'Shorter?', true);
    await expect.poll(() => studioOf(root)?.posted.map((p) => p.commentId)).toEqual(['ty']);
  });

  it('says why comments cannot wake Claude, until a hook listens', async () => {
    const { root, app, meta, instance } = await setup();
    await expect.poll(() => meta.get('claudeDeaf') ?? null).toBeNull();
    noteDeclined(root, studioOf(root), 'once');
    await expect.poll(() => meta.get('claudeDeaf')).toBe('once');
    const listener = '.doc-canvas/listeners/s.json';
    await app.write(listener, JSON.stringify({ pid: process.pid, serves: [instance] }));
    await expect.poll(() => meta.get('claudeDeaf') ?? null).toBeNull();
    expect(meta.get('claudeListening')).toBe(true);
    // It has listened, so a gap now only means Claude is busy.
    await rm(join(root, listener));
    await expect.poll(() => meta.get('claudeListening')).toBe(false);
    expect(meta.get('claudeDeaf') ?? null).toBeNull();
  });

  it('says so when the hook never comes at all, as where hooks are turned off', async () => {
    const { meta } = await setup();
    await expect.poll(() => meta.get('claudeDeaf') ?? null).toBeNull();
    await expect.poll(() => meta.get('claudeDeaf'), { timeout: 30_000 }).toBe('no-hook');
  }, 40_000);

  it('is not there for the hooks any more when the studio has stopped', async () => {
    const { app, root, meta, instance } = await setup();
    await app.write(
      '.doc-canvas/listeners/s.json',
      JSON.stringify({ pid: process.pid, serves: [instance] }),
    );
    await expect.poll(() => meta.get('claudeListening')).toBe(true);
    await app.engine.stop();
    expect(readStudios(root)).toEqual([]);
  });

  it('counts await_requests as listening', async () => {
    const { tools, meta } = await setup();
    await expect.poll(() => meta.get('claudeListening')).toBe(false);
    const waiting = tools.awaitRequests({ path: 'plan.md', timeoutSec: 1 });
    await expect.poll(() => meta.get('claudeListening')).toBe(true);
    await waiting;
    await expect.poll(() => meta.get('claudeListening')).toBe(false);
  });
});
