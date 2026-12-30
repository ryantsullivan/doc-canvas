import { beforeEach, describe, expect, it } from 'vitest';
import { make, until, type App } from './app.js';

let app: App;
beforeEach(async () => {
  app = await make({ 'a.md': '# Plan\n\nShip soon.\n' });
});

const conflicted =
  '# Plan\n\n<<<<<<< HEAD\nShip on *Friday*.\n=======\nShip on Monday.\n>>>>>>> main\n\n- one\n- two\n';

const post = (body: unknown) => app.post('conflict', body);

/** The document with the conflict, and the name of this version of it. */
async function conflict() {
  const doc = await app.open('a.md');
  await app.write('a.md', conflicted);
  await until('the conflict', () => doc.meta.get('conflict') === true);
  return { doc, rev: doc.meta.get('conflictRev') as string };
}

describe('resolving a git conflict from the canvas', () => {
  it('writes the chosen side byte for byte and leaves conflict mode', async () => {
    const { doc, rev } = await conflict();
    const res = await post({ path: 'a.md', choices: ['ours'], expected: rev });
    expect(res.status).toBe(200);
    expect(await app.read('a.md')).toBe('# Plan\n\nShip on *Friday*.\n\n- one\n- two\n');
    expect((await app.open('a.md')).meta.get('conflict')).toBe(false);
    expect(doc.pm().textContent).toContain('Ship on Friday.');
  });

  it('keeps both sides', async () => {
    const { rev } = await conflict();
    expect((await post({ path: 'a.md', choices: ['both'], expected: rev })).status).toBe(200);
    const md = await app.read('a.md');
    expect(md).toContain('Ship on *Friday*.\n\nShip on Monday.\n');
  });

  it('refuses stale or wrong choices and never touches the file', async () => {
    const { rev } = await conflict();
    const cases: [unknown, number][] = [
      [{ path: 'a.md', choices: ['ours'], expected: 'older text' }, 409],
      [{ path: 'a.md', choices: [], expected: rev }, 400],
      [{ path: 'a.md', choices: ['mine'], expected: rev }, 400],
      [{ path: 'a.md', choices: ['ours'] }, 400],
      [{ path: 'b.md', choices: ['ours'], expected: rev }, 404],
    ];
    for (const [body, status] of cases) expect((await post(body)).status).toBe(status);
    expect(await app.read('a.md')).toBe(conflicted);
  });

  it('refuses when the file changed on disk before the watcher noticed, and one at a time', async () => {
    const { doc, rev } = await conflict();
    const newer = conflicted.replace('Monday', 'Tuesday');
    await app.write('a.md', newer);
    expect((await post({ path: 'a.md', choices: ['ours'], expected: rev })).status).toBe(409);
    expect(await app.read('a.md')).toBe(newer);
    await until('the newer one', () => doc.meta.get('conflictRev') !== rev);
    const next = String(doc.meta.get('conflictRev'));
    const [a, b] = await Promise.all([
      post({ path: 'a.md', choices: ['ours'], expected: next }),
      post({ path: 'a.md', choices: ['theirs'], expected: next }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
  });

  it('answers 409 when there is no conflict', async () => {
    await app.open('a.md');
    expect((await post({ path: 'a.md', choices: [], expected: '' })).status).toBe(409);
  });
});
