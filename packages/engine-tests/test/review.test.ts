import { describe, expect, it } from 'vitest';
import { App, make } from './app.js';

// W4: a doc moves through Draft, In review and Approved, from the canvas or from Claude, with a
// decision log kept in `name.canvas/review.json` and shown live on every open page.

async function setup(text = '---\ntitle: Plan\nstatus: draft\n---\n\n# Plan\n\nShip in March.\n') {
  const app = await make({ 'plan.md': text });
  const { root, tools } = app;
  const post = (body: unknown) => app.post('review', body);
  const file = () => app.read('plan.md');
  const review = async () => JSON.parse(await app.read('plan.canvas/review.json'));
  return { app, root, tools, post, file, review };
}

describe('review state', () => {
  it('moves through the states from the canvas, with the file saying the same', async () => {
    const { app, post, file, review } = await setup();
    const doc = await app.open('plan.md');
    expect(doc.meta.get('reviewState')).toBe('draft');
    const res = await post({ path: 'plan.md', state: 'in-review' });
    expect(await res.json()).toEqual({ state: 'in-review', decisions: [] });
    expect(await file()).toContain('status: in-review');
    expect(await review()).toEqual({ state: 'in-review', reviewers: [], decisions: [] });
    await post({ path: 'plan.md', state: 'approved' });
    expect(await file()).toContain('status: approved');
    expect((await review()).state).toBe('approved');
    await doc.sync();
    expect(doc.meta.get('reviewState')).toBe('approved');
  });

  it('keeps a decision log from the person and from Claude, oldest first', async () => {
    const { app, tools, post, review } = await setup();
    const doc = await app.open('plan.md');
    const res = await post({ path: 'plan.md', decision: 'Ship in March, not April.', by: 'Nora' });
    const body = await res.json();
    expect(body.state).toBe('draft');
    expect(body.decisions).toMatchObject([{ decision: 'Ship in March, not April.', by: 'Nora' }]);
    await tools.setReviewState({
      path: 'plan.md',
      state: 'approved',
      decision: 'Approved by the team',
    });
    const log = (await review()).decisions;
    expect(log.map((d: { by: string }) => d.by)).toEqual(['Nora', 'AI']);
    expect(Date.parse(log[0].date)).toBeLessThanOrEqual(Date.parse(log[1].date));
    // Every open page sees the log live, through the doc's meta.
    expect(doc.meta.get('decisions')).toEqual(log);
  });

  it('keeps the state and the log across a restart', async () => {
    const { root, post, app } = await setup();
    await app.open('plan.md');
    await post({
      path: 'plan.md',
      state: 'in-review',
      decision: 'Needs a cost estimate',
      by: 'Nora',
    });
    await app.stop();
    const again = await App.start(root);
    const doc = await again.open('plan.md');
    expect(doc.meta.get('reviewState')).toBe('in-review');
    expect(doc.meta.get('decisions')).toMatchObject([
      { decision: 'Needs a cost estimate', by: 'Nora' },
    ]);
  });

  it('reads the state from the frontmatter when there is no review file yet', async () => {
    const { app } = await setup('---\nstatus: in-review\n---\n\n# Plan\n');
    expect((await app.open('plan.md')).meta.get('reviewState')).toBe('in-review');
  });

  it('turns Claude’s direct edits into suggestions once the doc is in review', async () => {
    const { app, tools, post } = await setup();
    await app.open('plan.md');
    await post({ path: 'plan.md', state: 'in-review' });
    await expect(
      tools.proposeEdit({
        path: 'plan.md',
        find: 'March',
        replace: 'April',
        reason: '',
        mode: 'direct',
      }),
    ).rejects.toThrow(/in-review/);
  });

  it('never records a decision from the canvas as Claude’s', async () => {
    const { app, post } = await setup();
    await app.open('plan.md');
    const res = await post({ path: 'plan.md', decision: 'Approved', by: ' claude ' });
    expect((await res.json()).decisions[0].by).toBe('Someone');
  });

  it('refuses bad requests', async () => {
    const { app, post } = await setup();
    expect((await post({ path: 'plan.md', state: 'approved' })).status).toBe(404);
    await app.open('plan.md');
    expect((await post({ state: 'approved' })).status).toBe(400);
    expect((await post({ path: 'plan.md', state: 'done' })).status).toBe(400);
    expect((await post({ path: 'plan.md', decision: '   ' })).status).toBe(400);
    expect((await post({ path: 'plan.md' })).status).toBe(400);
  });
});
