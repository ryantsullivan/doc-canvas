import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type * as Y from 'yjs';
import { ask, connect, folder, git, make, type App } from './app.js';

let app: App;
beforeEach(async () => {
  app = await make({
    'docs/a.md': '# Alpha\n\nHello there.\n',
    'docs/b.md': 'See [alpha](a.md).\n',
  });
});

const API = '/api/doc/workspace';

describe('canvas server', () => {
  it('refuses requests without the token', async () => {
    expect((await ask(app.port, API)).status).toBe(401);
    expect((await ask(app.port, API, { 'X-Canvas-Token': 'nope-nope-no' })).status).toBe(401);
    expect((await ask(app.port, API, app.headers)).status).toBe(200);
  });

  it('serves the page in a folder of its own, and at the root for older links', async () => {
    const web = await folder('web');
    await mkdir(join(web, 'assets'));
    await writeFile(join(web, 'index.html'), 'the page');
    await writeFile(join(web, 'assets', 'app.js'), 'the script');
    const other = await make({ 'docs/a.md': '# Alpha\n' }, { DOC_CANVAS_WEB: web });
    const text = async (path: string) => (await other.fetch(path)).text();
    const { summary } = await other.tools.openDoc({ path: 'docs/a.md' });
    expect(summary.url).toBe(`${other.url.origin}/k/doc/?token=${other.token}&doc=doc%3Adocs/a.md`);
    expect(await text('/k/doc/?doc=docs%2Fa.md')).toBe('the page');
    expect(await text('/k/doc/assets/app.js')).toBe('the script');
    expect(await text('/?doc=docs%2Fa.md')).toBe('the page');
    expect(await text('/assets/app.js')).toBe('the script');
    const bare = await other.fetch('/k/doc?doc=a.md');
    expect(bare.headers.get('location')).toBe('/k/doc/?doc=a.md');
    const climb = await other.fetch('/k/doc/..%2F..%2Fdocs%2Fa.md');
    expect(await climb.text()).not.toContain('Alpha');
  });

  it('says in a page what to do with a link that has no key, or an old one', async () => {
    for (const path of ['/', '/?token=old']) {
      const page = await fetch(app.url.origin + path, { headers: { Accept: 'text/html' } });
      expect(page.status).toBe(401);
      expect(await page.text()).toContain('This link has no key, or an old one');
    }
  });

  it('turns the token of a link into a cookie that opens the rest', async () => {
    const res = await fetch(`${app.url.origin}/?doc=docs%2Fa.md&token=${app.token}`);
    expect(res.status).toBe(200);
    const cookie = res.headers.get('set-cookie')!;
    expect(cookie).toMatch(/HttpOnly; SameSite=Strict/);
    const opened = await ask(app.port, API, { Cookie: cookie.split(';')[0]! });
    expect(opened.status).toBe(200);
  });

  it('checks Host and Origin', async () => {
    const status = async (headers: Record<string, string>) =>
      (await ask(app.port, API, { ...app.headers, ...headers })).status;
    expect(await status({ Host: 'evil.example' })).toBe(403);
    // Another site may not change anything. It cannot read an answer either: the browser sees to that.
    const change = await ask(
      app.port,
      '/api/doc/docs',
      { ...app.headers, Origin: 'http://evil.example' },
      'POST',
    );
    expect(change.status).toBe(403);
    expect(await status({ Host: `localhost:${app.port}` })).toBe(200);
  });

  it('lists docs, searches, and finds backlinks', async () => {
    const { docs } = await app.get('workspace');
    expect(docs.map((d: { path: string }) => d.path).sort()).toEqual(['docs/a.md', 'docs/b.md']);
    expect(docs.find((d: { path: string }) => d.path === 'docs/a.md').title).toBe('Alpha');
    const search = await app.get('search?q=hello');
    expect(search.results[0]).toMatchObject({ path: 'docs/a.md', line: 3 });
    const back = await app.get('backlinks?doc=docs/a.md');
    expect(back.backlinks.map((b: { path: string }) => b.path)).toEqual(['docs/b.md']);
  });

  it('knows the person by the name that git has for the folder', async () => {
    git(app.root, 'init', '-q');
    git(app.root, 'config', 'user.name', 'Robin Vale');
    // A page that opens asks without the docs, which take long to list.
    expect(await app.get('workspace?docs=none')).toMatchObject({ person: 'Robin Vale', docs: [] });
  });

  it('creates a doc only once when asked to create, never opening one already there', async () => {
    const create = (path: string, exclusive = true) => app.post('docs', { path, exclusive });
    // On disk but never opened.
    const onDisk = await create('docs/a.md');
    expect(onDisk.status).toBe(409);
    expect(await onDisk.json()).toEqual({ error: 'There is already a document at docs/a.md.' });
    // Two creates of one new path at once: one wins.
    const both = await Promise.all([create('docs/fresh.md'), create('docs/fresh.md')]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    // Without exclusive, an existing doc still opens as before.
    expect((await create('docs/a.md', false)).status).toBe(200);
  });

  const upload = (name: string, body: BodyInit) =>
    app.fetch(`assets?doc=docs/a.md&name=${encodeURIComponent(name)}`, { method: 'POST', body });

  it('creates docs and saves images next to them', async () => {
    expect(await (await app.post('docs', { path: 'docs/new.md' })).json()).toEqual({
      path: 'docs/new.md',
    });
    const png = Buffer.from('89504e470d0a1a0a', 'hex');
    const { src } = await (await upload('My Shot.PNG', png)).json();
    expect(src).toMatch(/^a\.canvas\/assets\/my-shot-[a-z0-9]+\.png$/);
    expect(await readFile(join(app.root, 'docs', src))).toEqual(png);
    expect((await upload('x.html', 'x')).status).toBe(415);
  });

  it('serves repo files read-only and refuses paths outside the repo', async () => {
    expect(await (await app.fetch('files/docs/a.md')).text()).toContain('Hello');
    expect((await app.fetch('files/..%2F..%2Fetc%2Fpasswd')).status).toBe(400);
    expect((await app.fetch('files/.doc-canvas/.gitignore')).status).toBe(400);
  });

  it('never serves hidden files, by name or through a symlink', async () => {
    await app.write('.env', 'SECRET=1\n');
    await app.write('.ssh/id', 'key');
    await symlink(join(app.root, '.env'), join(app.root, 'docs', 'env-link'));
    await symlink(join(app.root, '.ssh'), join(app.root, 'docs', 'ssh-link'));
    for (const p of ['.env', '.ssh/id', 'docs/env-link', 'docs/ssh-link/id', 'docs%5C..%5C.env'])
      expect((await app.fetch(`files/${p}`)).status, p).toBe(404);
    await symlink(join(app.root, 'docs', 'a.md'), join(app.root, 'docs', 'a-link.md'));
    expect((await app.fetch('files/docs/a-link.md')).status).toBe(200);
  });

  it('syncs a browser client over the WebSocket and saves its edits', async () => {
    const doc = await app.open('docs/a.md');
    const para = doc.fragment.get(1) as Y.XmlElement;
    expect(para.toString()).toContain('Hello there.');
    (para.get(0) as Y.XmlText).insert(12, ' Typed in the browser.');
    await doc.flush();
    expect(await app.read('docs/a.md')).toBe('# Alpha\n\nHello there. Typed in the browser.\n');
  });

  it('refuses a WebSocket without an Origin or token', async () => {
    expect(await opened('docs/a.md', { 'X-Canvas-Token': app.token })).toBe('403');
    expect(await opened('docs/a.md', { Origin: app.url.origin })).toBe('401');
    expect(await opened('docs/a.md', app.headers)).toBe('open');
  });
});

const opened = (path: string, headers: Record<string, string>) =>
  new Promise<string>((done) => {
    const socket = connect(app, path, headers);
    socket.on('open', () => (socket.close(), done('open')));
    socket.on('unexpected-response', (_, answer) => done(String(answer.statusCode)));
    socket.on('error', () => done('error'));
  });

describe('canvas server hardening', () => {
  it('never redirects to another host', async () => {
    const res = await fetch(`${app.url.origin}//evil.example/x?token=${app.token}`, {
      redirect: 'manual',
    });
    expect(res.headers.get('location') ?? '').not.toMatch(/^\/\//);
  });

  it('serves scripts from the repo as plain text', async () => {
    await app.write('docs/x.js', 'alert(1)');
    const res = await app.fetch('files/docs/x.js');
    expect(res.headers.get('content-type')).toMatch(/^text\/plain/);
  });

  it('answers 400 for a malformed path', async () => {
    expect((await app.fetch('files/%E0')).status).toBe(400);
  });

  it('does not create a file for a WebSocket to a missing doc', async () => {
    expect(await opened('docs/missing.md', app.headers)).toBe('404');
    expect(app.has('docs/missing.md')).toBe(false);
  });

  const image = () => app.fetch('assets?doc=docs/a.md&name=x.png', { method: 'POST', body: 'x' });

  it('gives two uploads of the same name different files', async () => {
    const [a, b] = await Promise.all([image(), image()]);
    expect((await a.json()).src).not.toBe((await b.json()).src);
  });

  it('refuses to write an upload through a symlinked side folder', async () => {
    await symlink(await folder('outside'), join(app.root, 'docs', 'a.canvas'));
    expect((await image()).status).toBe(400);
  });

  it('survives a malformed link when finding backlinks', async () => {
    await app.write('docs/c.md', '[x](100%.md) and [a](a.md)\n');
    const back = await (await app.fetch('backlinks?doc=docs/a.md')).json();
    expect(back.backlinks.map((b: { path: string }) => b.path).sort()).toEqual([
      'docs/b.md',
      'docs/c.md',
    ]);
  });
});
