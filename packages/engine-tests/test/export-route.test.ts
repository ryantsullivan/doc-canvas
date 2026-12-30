import { readdir } from 'node:fs/promises';
import { strFromU8, unzipSync } from 'fflate';
import { beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { Y_KEYS } from '@doc-canvas/core';
import { ask, make, until, type App } from './app.js';

let app: App;
beforeEach(async () => {
  app = await make({ 'plan.md': '# Plan\n\nShip on Friday.\n' });
});

const get = (query: string, body?: Uint8Array) =>
  app.fetch(`export?${query}`, { method: 'POST', body: body && Buffer.from(body) });

describe('downloading an export from the canvas', () => {
  it('sends a Word file as an attachment and writes nothing to disk', async () => {
    await app.open('plan.md');
    const res = await get('doc=plan.md&format=docx');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('wordprocessingml');
    expect(res.headers.get('content-disposition')).toMatch(/^attachment; filename="plan\.docx"/);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
    expect(strFromU8(files['word/document.xml']!)).toContain('Ship on Friday.');
    expect((await readdir(app.root)).filter((name) => !name.startsWith('.'))).toEqual(['plan.md']);
  });

  it('sends the review copy sandboxed', async () => {
    await app.open('plan.md');
    const res = await get('doc=plan.md&format=html');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('content-disposition')).toMatch(/^attachment; filename="plan\.html"/);
    expect(res.headers.get('content-security-policy')).toMatch(/^sandbox/);
    const html = await res.text();
    expect(html).toContain('Ship on Friday.');
  });

  it('names a file with other characters safely', async () => {
    // Windows has no names with a quote.
    const name = process.platform === 'win32' ? 'plän _x_' : 'plän "x"';
    await app.write(`${name}.md`, '# Hi\n');
    await app.open(`${name}.md`);
    const res = await get(`doc=${encodeURIComponent(`${name}.md`)}&format=html`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe(
      `attachment; filename="pl_n _x_.html"; filename*=UTF-8''${encodeURIComponent(`${name}.html`)}`,
    );
  });

  it('refuses bad requests', async () => {
    await app.open('plan.md');
    const stranger = await ask(app.port, '/api/doc/export?doc=plan.md&format=docx', {}, 'POST');
    expect(stranger.status).toBe(401);
    expect((await get('doc=plan.md&format=pdf')).status).toBe(400);
    expect((await get('doc=plan.md')).status).toBe(400);
    expect((await get('doc=plan.md&format=docx&suggestions=all')).status).toBe(400);
    expect((await get('doc=other.md&format=docx')).status).toBe(404);
    expect((await get('doc=../plan.md&format=docx')).status).toBe(400);
  });

  it('refuses a doc with conflict markers', async () => {
    const doc = await app.open('plan.md');
    await app.write('plan.md', '<<<<<<< HEAD\nA\n=======\nB\n>>>>>>> main\n');
    await until('the conflict', () => doc.meta.get('conflict') === true);
    const res = await get('doc=plan.md&format=docx');
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: 'This document has conflict markers. Resolve them before exporting.',
    });
  });

  it('refuses to share past blockers unless told to go ahead', async () => {
    await app.write('plan.md', '# Plan\n\nSee [the notes](missing.md).\n');
    await app.open('plan.md');
    const res = await get('doc=plan.md&format=docx');
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string; blockers: { message: string }[] };
    expect(body.error).toBe('The checks found a problem to fix before sharing.');
    expect(body.blockers).toHaveLength(1);
    expect(body.blockers[0]!.message).toContain('missing.md');
    expect((await get('doc=plan.md&format=docx&anyway=1')).status).toBe(200);
  });

  it('waits for the page’s last edits before rendering', async () => {
    const doc = await app.open('plan.md');
    // A page that has the studio's doc plus an edit the socket has not delivered yet.
    const page = new Y.Doc();
    Y.applyUpdate(page, Y.encodeStateAsUpdate(doc.ydoc));
    const frag = page.getXmlFragment(Y_KEYS.FRAGMENT);
    let update: Uint8Array | null = null;
    page.on('update', (u: Uint8Array) => (update = u));
    page.transact(() => {
      const p = new Y.XmlElement('paragraph');
      p.insert(0, [new Y.XmlText('Typed just now.')]);
      frag.push([p]);
    });
    const snapshot = Y.encodeSnapshot(Y.snapshot(page));
    const pending = get('doc=plan.md&format=html', snapshot);
    setTimeout(() => Y.applyUpdate(doc.ydoc, update!, 'page'), 200);
    const res = await pending;
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Typed just now.');
  });

  it('waits for the page’s deletes too, and gives up after a while', async () => {
    const doc = await app.open('plan.md');
    const page = new Y.Doc();
    Y.applyUpdate(page, Y.encodeStateAsUpdate(doc.ydoc));
    page.getXmlFragment(Y_KEYS.FRAGMENT).delete(1, 1);
    expect(page.getXmlFragment(Y_KEYS.FRAGMENT).length).toBe(1);
    const res = await get('doc=plan.md&format=html', Y.encodeSnapshot(Y.snapshot(page)));
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe(
      'Your last edits have not reached the studio yet. Try again in a moment.',
    );
    expect((await get('doc=plan.md&format=html', Uint8Array.of(1, 2, 3))).status).toBe(400);
  }, 10_000);
});
