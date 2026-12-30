import { chmod, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { DeletedDoc, HomeDoc } from '@doc-canvas/core';
import { make, until, type App } from './app.js';

let app: App;
const get = (address: string) => app.get(address);
const post = async (address: string, body: unknown) => {
  const answer = await app.post(address, body);
  return { status: answer.status, body: await answer.json() };
};
const write = (path: string, text: string | Buffer) => app.write(path, text);
const read = (path: string) => app.read(path);
const has = (path: string) => app.has(path);

beforeEach(async () => {
  app = await make({
    'docs/pic.md': '# Trip\n\n![Sea](pic.canvas/assets/sea.png)\n',
    'docs/pic.canvas/assets/sea.png': 'sea',
    'docs/pic.canvas/comments/c1.json': '{}',
    'docs/pic.canvas/review.json': '{ "state": "approved" }',
  });
});

describe('home', () => {
  it('lists each doc with its words and its beginning, and says what cannot be opened', async () => {
    await write('old.md', Buffer.from('caf\xe9\n', 'latin1'));
    await write('long.md', `# Long\n\n${'Some words here.\n\n'.repeat(400)}`);
    const { docs } = (await get('home')) as { docs: HomeDoc[] };
    const doc = (path: string) => docs.find((d) => d.path === path)!;
    expect(doc('docs/pic.md')).toMatchObject({
      title: 'Trip',
      words: 1,
      reviewState: 'approved',
      start: '# Trip\n\n![Sea](pic.canvas/assets/sea.png)\n',
    });
    expect(doc('long.md').words).toBe(1201);
    expect(doc('long.md').start!.length).toBeLessThanOrEqual(2000);
    expect(doc('long.md').start).toMatch(/here\.$/);
    expect(doc('old.md').problem).toContain('UTF-8');
    expect(doc('old.md').ask).toContain('`old.md`');
    expect(doc('old.md')).not.toHaveProperty('start');
    expect(await get('exists?doc=old.md')).toEqual({
      exists: true,
      problem: doc('old.md').problem,
    });
    await expect(app.tools.openDoc({ path: 'old.md' })).rejects.toThrow('not saved as UTF-8');
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'lists a doc that it may not read',
    async () => {
      await write('secret.md', '# Secret\n');
      await chmod(join(app.root, 'secret.md'), 0);
      const { docs } = (await get('home')) as { docs: HomeDoc[] };
      expect(docs.find((d) => d.path === 'secret.md')!.problem).toBeTruthy();
    },
  );

  it('copies a doc with its pictures, and never over another', async () => {
    for (const name of ['pic-copy', 'pic-copy-2']) {
      expect(await post('copy', { path: 'docs/pic.md' })).toEqual({
        status: 200,
        body: { path: `docs/${name}.md` },
      });
      expect(await read(`docs/${name}.md`)).toBe(
        `# Trip\n\n![Sea](${name}.canvas/assets/sea.png)\n`,
      );
      expect(await read(`docs/${name}.canvas/assets/sea.png`)).toBe('sea');
      expect(has(`docs/${name}.canvas/comments`)).toBe(false);
    }
  });

  it('points a named address at the pictures of the copy', async () => {
    await write('a.md', '![Sea][sea]\n\n[sea]: a.canvas/sea.png\n');
    await post('copy', { path: 'a.md' });
    expect(await read('a-copy.md')).toBe('![Sea][sea]\n\n[sea]: a-copy.canvas/sea.png\n');
  });

  it('does not copy a doc with a git conflict', async () => {
    await write('split.md', '<<<<<<< a\nOne\n=======\nTwo\n>>>>>>> b\n');
    const { status, body } = await post('copy', { path: 'split.md' });
    expect(status).toBe(409);
    expect(body.error).toContain('git conflict');
    expect(has('split-copy.md')).toBe(false);
    // Its picture on the home page shows one side, and no markers.
    const { docs } = (await get('home')) as { docs: HomeDoc[] };
    expect(docs.find((d) => d.path === 'split.md')!.start).toBe('One\n');
  });

  it('brings a doc back to a folder that is gone', async () => {
    const { body } = await post('delete', { path: 'docs/pic.md' });
    await rm(join(app.root, 'docs'), { recursive: true });
    expect((await post('undelete', body)).status).toBe(200);
    expect(await read('docs/pic.canvas/assets/sea.png')).toBe('sea');
  });

  it('deletes a doc with all its side files, and brings it back', async () => {
    const page = await app.open('docs/pic.md');
    page.type('Trip', ' two');
    await page.sync();
    page.close();
    // Once the program has noticed that no page shows it any more.
    let status = 0;
    let body: { id?: string } = {};
    await until('the delete', async () => {
      ({ status, body } = await post('delete', { path: 'docs/pic.md' }));
      return status !== 409;
    });
    expect(status).toBe(200);
    expect(has('docs/pic.md') || has('docs/pic.canvas')).toBe(false);
    expect(await get('exists?doc=docs/pic.md')).toEqual({ exists: false });
    expect((await post('delete', { path: 'docs/pic.md' })).status).toBe(409);

    await write('docs/pic.md', '# Another\n');
    const refused = await post('undelete', body);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain('something else is at docs/pic.md');
    await rm(join(app.root, 'docs/pic.md'));
    const { deleted } = (await get('home')) as { deleted: DeletedDoc[] };
    const [doc] = deleted;
    expect(doc).toMatchObject({ id: body.id, path: 'docs/pic.md', title: 'Trip two' });
    expect(Date.now() - Date.parse(doc!.deletedAt)).toBeLessThan(60_000);
    expect((await post('undelete', body)).status).toBe(200);
    expect(await get('home')).toMatchObject({ deleted: [] });
    // With what was not saved yet when it was deleted.
    expect(await read('docs/pic.md')).toContain('# Trip two\n');
    expect(await read('docs/pic.canvas/assets/sea.png')).toBe('sea');
    for (const id of ['', '..', 'nothing'])
      expect((await post('undelete', { id })).status).toBeGreaterThanOrEqual(400);
  });

  it('keeps a doc that a page shows', async () => {
    const page = await app.open('docs/pic.md');
    const { status, body } = await post('delete', { path: 'docs/pic.md' });
    expect(status).toBe(409);
    expect(body.error).toContain('open in another tab');
    expect(has('docs/pic.md')).toBe(true);
    page.close();
    await expect.poll(async () => (await post('delete', { path: 'docs/pic.md' })).status).toBe(200);
  });
});
