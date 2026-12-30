import { readdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { indexText, makeAnchor, type PMNode } from '@doc-canvas/core';
import type { ReviewFile } from '@doc-canvas/export';
import { folder, make, type App } from './app.js';

const DOC = '# Plan\n\nShip on Friday, after the security review.\n';

/** A review the way the exported page writes one, anchored on the doc's text. */
async function reviewOf(
  app: App,
  path: string,
  quote: string,
  extra: Partial<ReviewFile> = {},
): Promise<ReviewFile> {
  const text = indexText((await app.open(path)).pm().toJSON() as PMNode).text;
  const from = text.indexOf(quote);
  return {
    format: 'doc-canvas-review',
    version: 1,
    doc: path,
    exportId: 'copy-1',
    exportedAt: '2026-12-21T10:00:00.000Z',
    reviewer: 'Sam',
    comments: [
      {
        id: 'c_00000000rev1',
        threadId: 'c_00000000rev1',
        author: { kind: 'person', name: 'Sam' },
        body: 'Which review is this?',
        createdAt: '2026-12-21T11:00:00.000Z',
        anchor: makeAnchor(text, from, from + quote.length),
        status: 'open',
      },
    ],
    statusChanges: [],
    ...extra,
  };
}

describe('import_review', () => {
  it('adds the reviewer’s comments on their text, and adds nothing the second time', async () => {
    const app = await make({ 'docs/plan.md': DOC });
    const { root, tools } = app;
    await app.open('docs/plan.md');
    const review = await reviewOf(app, 'docs/plan.md', 'security review');
    await app.write('plan.review.json', JSON.stringify(review));
    const r = await tools.importReview({ path: 'docs/plan.md', file: 'plan.review.json' });
    expect(r.summary).toMatchObject({
      newThreads: 1,
      replies: 0,
      statusChanged: 0,
      reviewer: 'Sam',
    });
    expect(r.text).toMatch(/^Imported Sam's review of docs\/plan\.md: 1 new comment, 0 replies/);
    const doc = await app.open('docs/plan.md');
    const thread = doc.threads.get('c_00000000rev1')!;
    expect(thread.comments[0]!.body).toBe('Which review is this?');
    // The comment sits on its text in the doc.
    let marked = '';
    doc.pm().descendants((n) => {
      if (n.isText && n.marks.some((m) => m.type.name === 'comment' && m.attrs.id === thread.id))
        marked += n.text;
    });
    expect(marked).toBe('security review');
    // The full path of a file in the repo is as good.
    const full = join(root, 'plan.review.json');
    const again = await tools.importReview({ path: 'docs/plan.md', file: full });
    expect(again.summary).toMatchObject({ newThreads: 0, replies: 0, statusChanged: 0 });
    expect(again.text).toMatch(/already imported/);
    expect(again.text).not.toMatch(/Left out/);
    expect(again.summary.skipped).toBe(0);
    expect(doc.threads.size).toBe(1);
  });

  it('applies a resolve once, so the author can reopen it after', async () => {
    const app = await make({ 'a.md': DOC });
    const { tools } = app;
    await app.open('a.md');
    const mine = await tools.comment({ path: 'a.md', find: 'Friday', body: 'Is Friday firm?' });
    const id = String(mine.summary.threadId);
    const review = await reviewOf(app, 'a.md', 'security review', {
      statusChanges: [{ threadId: id, status: 'resolved', at: '2026-12-21T11:05:00.000Z' }],
      comments: [
        {
          id: 'c_00000000rep1',
          threadId: id,
          author: { kind: 'person', name: 'Sam' },
          body: 'Yes, it is.',
          createdAt: '2026-12-21T11:04:00.000Z',
        },
      ],
    });
    await app.write('a.review.json', JSON.stringify(review));
    const r = await tools.importReview({ path: 'a.md', file: 'a.review.json' });
    expect(r.summary).toMatchObject({ newThreads: 0, replies: 1, statusChanged: 1 });
    const doc = await app.open('a.md');
    expect(doc.threads.get(id)!.status).toBe('resolved');
    // Resolved, its text is no longer marked, as when it is resolved here.
    let marked = false;
    doc.pm().descendants((n) => {
      if (n.marks.some((m) => m.type.name === 'comment' && m.attrs.id === id)) marked = true;
    });
    expect(marked).toBe(false);
    expect(doc.threads.get(id)!.comments.map((c) => c.body)).toEqual([
      'Is Friday firm?',
      'Yes, it is.',
    ]);
    // The author reopens it; importing the same review again does not resolve it a second time.
    doc.threads.set(id, { ...doc.threads.get(id)!, status: 'open' });
    await tools.importReview({ path: 'a.md', file: 'a.review.json' });
    expect(doc.threads.get(id)!.status).toBe('open');
    const ledger = JSON.parse(await app.read('a.canvas/review-imports.json'));
    expect(ledger.applied).toHaveLength(1);
    // The comments the record speaks of are already on disk, not waiting for the next save.
    const reply = JSON.parse(await app.read('a.canvas/comments/c_00000000rep1.json'));
    expect(reply.body).toBe('Yes, it is.');
  });

  it('reports a comment too long to import once, and keeps both ledgers when two imports race', async () => {
    const app = await make({ 'a.md': DOC });
    const { tools } = app;
    await app.open('a.md');
    const t1 = await tools.comment({ path: 'a.md', find: 'Friday', body: 'One' });
    const t2 = await tools.comment({ path: 'a.md', find: 'security', body: 'Two' });
    const base = await reviewOf(app, 'a.md', 'Ship');
    const long = {
      ...base.comments[0]!,
      id: 'c_00000000long',
      threadId: 'c_00000000long',
      body: 'x'.repeat(30_000),
    };
    const first: ReviewFile = {
      ...base,
      comments: [long],
      statusChanges: [
        {
          threadId: String(t1.summary.threadId),
          status: 'resolved',
          at: '2026-12-21T11:05:00.000Z',
        },
      ],
    };
    const second: ReviewFile = {
      ...base,
      exportId: 'copy-2',
      comments: [],
      statusChanges: [
        {
          threadId: String(t2.summary.threadId),
          status: 'resolved',
          at: '2026-12-21T11:06:00.000Z',
        },
      ],
    };
    await app.write('one.review.json', JSON.stringify(first));
    await app.write('two.review.json', JSON.stringify(second));
    const [r1] = await Promise.all([
      tools.importReview({ path: 'a.md', file: 'one.review.json' }),
      tools.importReview({ path: 'a.md', file: 'two.review.json' }),
    ]);
    expect(r1.summary.skipped).toBe(1);
    expect(r1.text?.match(/Left out/g)).toHaveLength(1);
    const ledger = JSON.parse(await app.read('a.canvas/review-imports.json'));
    expect(ledger.applied).toHaveLength(2);
  });

  it('stops on a record it cannot read, and never writes through a symlinked sidecar', async () => {
    const app = await make({ 'a.md': DOC, 'b.md': DOC });
    const { root, tools } = app;
    await app.open('a.md');
    await app.write('a.review.json', JSON.stringify(await reviewOf(app, 'a.md', 'Friday')));
    await app.write('a.canvas/review-imports.json', '<<<<<<< HEAD\n{}');
    await expect(tools.importReview({ path: 'a.md', file: 'a.review.json' })).rejects.toThrow(
      /record of earlier review imports in a\.canvas\/review-imports\.json cannot be read/,
    );
    expect((await app.open('a.md')).threads.size).toBe(0);
    const outside = await folder('outside');
    await symlink(outside, join(root, 'b.canvas'));
    await app.open('b.md');
    await app.write('b.review.json', JSON.stringify(await reviewOf(app, 'b.md', 'Friday')));
    await expect(tools.importReview({ path: 'b.md', file: 'b.review.json' })).rejects.toThrow(
      /outside the repo/,
    );
    expect(await readdir(outside)).toEqual([]);
  });

  it('refuses a review of another doc, a broken file and a missing one, in plain words', async () => {
    const app = await make({ 'a.md': DOC, 'b.md': DOC });
    const { tools } = app;
    await app.open('a.md');
    await app.write('a.review.json', JSON.stringify(await reviewOf(app, 'a.md', 'Friday')));
    await expect(tools.importReview({ path: 'b.md', file: 'a.review.json' })).rejects.toThrow(
      /This review is for a\.md, not b\.md/,
    );
    await app.write('broken.json', '{"format": "something else"}');
    await expect(tools.importReview({ path: 'a.md', file: 'broken.json' })).rejects.toThrow();
    await expect(tools.importReview({ path: 'a.md', file: 'gone.json' })).rejects.toThrow(
      /There is no review file at gone\.json/,
    );
    await app.write('c.md', '# Plan\n\n<<<<<<< HEAD\nA\n=======\nB\n>>>>>>> other\n');
    await expect(tools.importReview({ path: 'c.md', file: 'a.review.json' })).rejects.toThrow(
      /conflict markers/,
    );
    await app.write('.private/a.review.json', '{}');
    await expect(
      tools.importReview({ path: 'a.md', file: '.private/a.review.json' }),
    ).rejects.toThrow(/There is no review file/);
  });
});
