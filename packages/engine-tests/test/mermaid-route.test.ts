import { rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { MermaidConverted, MermaidPreview } from '@doc-canvas/core';
import { make } from './app.js';

// Mermaid in the canvas: the live preview of a code block, and turning one into a diagram.

const chart = 'flowchart LR\n  A[Sign-up form] --> B{Valid?}\n  B -->|yes| C[Welcome]\n';
const md = `# Plan\n\n\`\`\`mermaid\n${chart}\`\`\`\n\n\`\`\`js\nconst a = 1;\n\`\`\`\n`;

async function serve(files: Record<string, string> = { 'a.md': md }) {
  const app = await make(files);
  const doc = await app.open('a.md');
  const bids: Record<string, string> = {};
  doc.pm().forEach((node) => {
    if (node.type.name === 'codeBlock') bids[node.attrs.language] = String(node.attrs.bid);
  });
  const preview = (body: unknown) => app.post('mermaid', body);
  const convert = (body: unknown) => app.post('mermaid/convert', body);
  return { app, bids, preview, convert };
}

describe('mermaid preview', () => {
  it('builds the chart with tokens and ids prefixed per text', async () => {
    const { preview } = await serve();
    const res = await preview({ text: chart });
    expect(res.status).toBe(200);
    const view = (await res.json()) as MermaidPreview;
    expect(view.ok).toBe(true);
    expect(view.svg).toContain('Sign-up form');
    expect(view.svg).toContain('var(--dc-diagram');
    // Any SVG id carries the per-text prefix, so two previews on one page never collide.
    expect(view.svg).not.toMatch(/\sid="(?!dc-m-[a-f0-9]{8}-)/);
    // The same text again is answered from the caches.
    const again = (await (await preview({ text: chart })).json()) as MermaidPreview;
    expect(again.svg).toBe(view.svg);
  });

  it('draws only the latest text of a block while earlier ones wait, and every block once', async () => {
    const { preview } = await serve();
    const text = (n: number) => `flowchart LR\n  A[Step ${n}] --> B[Next]\n`;
    const views = (await Promise.all(
      [1, 2, 3].map((n) => preview({ text: text(n), block: 'b1' }).then((r) => r.json())),
    )) as MermaidPreview[];
    // One was already running; one was waiting when the last came, so it is dropped. Requests on
    // connections of their own can come in any order.
    const dropped = views.filter((v) => !v.ok);
    expect(dropped.map((v) => v.issues[0]?.code)).toEqual(['stale']);
    // Other blocks never drop each other's previews.
    const others = (await Promise.all(
      [4, 5, 6].map((n) => preview({ text: text(n), block: `b${n}` }).then((r) => r.json())),
    )) as MermaidPreview[];
    expect(others.every((v) => v.ok)).toBe(true);
  });

  it('says why a chart does not convert, and refuses text over 64 KB', async () => {
    const { preview } = await serve();
    const bad = (await (await preview({ text: 'pie\n  "a": 1\n' })).json()) as MermaidPreview;
    expect(bad).toMatchObject({ ok: false, svg: '' });
    expect(bad.issues[0]?.code).toBe('mermaid');
    expect((await preview({ text: 'x'.repeat(65 * 1024) })).status).toBe(413);
    expect((await preview({})).status).toBe(400);
  });
});

describe('mermaid convert', () => {
  it('writes the module and SVG under an id from the first words, and leaves the doc alone', async () => {
    const { app, convert, bids } = await serve();
    const res = await convert({ path: 'a.md', bid: bids.mermaid });
    expect(res.status).toBe(200);
    const out = (await res.json()) as MermaidConverted;
    expect(out.id).toMatch(/^[a-z0-9-]+$/);
    expect(out.src).toBe(`a.canvas/diagrams/${out.id}.svg`);
    expect(out.alt).not.toBe('');
    const jsx = await app.read(`a.canvas/diagrams/${out.id}.jsx`);
    expect(jsx).toContain('Sign-up form');
    expect(app.has(`a.canvas/diagrams/${out.id}.svg`)).toBe(true);
    // The canvas makes the swap, so the person's own undo brings the code block back.
    expect((await app.open('a.md')).pm().textContent).toContain('flowchart LR');

    // A second conversion of the same chart gets a fresh id, never the first one's files.
    const again = (await (
      await convert({ path: 'a.md', bid: bids.mermaid })
    ).json()) as MermaidConverted;
    expect(again.id).toBe(`${out.id}-2`);
    expect(await app.read(`a.canvas/diagrams/${out.id}.jsx`)).toBe(jsx);
  });

  it('skips an id that only a revision file uses, and keeps the id from the draw tool', async () => {
    const { app, convert, bids } = await serve();
    const first = (await (
      await convert({ path: 'a.md', bid: bids.mermaid })
    ).json()) as MermaidConverted;
    // Leave only a revision of that id on disk, as a rejected redraw does.
    const dir = join(app.root, 'a.canvas/diagrams');
    await rename(join(dir, `${first.id}.jsx`), join(dir, `${first.id}.1a2b3c4d.jsx`));
    await rm(join(dir, `${first.id}.svg`));
    const next = (await (
      await convert({ path: 'a.md', bid: bids.mermaid })
    ).json()) as MermaidConverted;
    expect(next.id).toBe(`${first.id}-2`);

    // Until the canvas puts the block in, Claude cannot draw under that id.
    const module = `import { Frame } from '@doc-canvas/diagram/kit';\nexport const width = 720;\nexport default function D() {\n  return <Frame height={40} />;\n}\n`;
    await expect(app.tools.draw({ path: 'a.md', id: next.id, module })).rejects.toThrow(/Mermaid/);
  });

  it('converts a chart whose first words name the conversion queue', async () => {
    const { convert, bids } = await serve({
      'a.md': '```mermaid\n---\ntitle: Mermaid convert\n---\nflowchart LR\n  A --> B\n```\n',
    });
    const res = await convert({ path: 'a.md', bid: bids.mermaid });
    expect(res.status).toBe(200);
    expect(((await res.json()) as MermaidConverted).id).toBe('mermaid-convert');
  });

  it('refuses a block that is not Mermaid, a missing block and a closed doc', async () => {
    const { convert, bids } = await serve();
    expect((await convert({ path: 'a.md', bid: bids.js })).status).toBe(409);
    // The person's latest keystrokes have not reached the studio yet.
    const behind = await convert({
      path: 'a.md',
      bid: bids.mermaid,
      text: chart + '  C --> A\n',
    });
    expect(behind.status).toBe(409);
    expect(await behind.json()).toEqual({
      error: 'The chart changed while it was converted. Convert again.',
    });
    // The same text as the block converts.
    const same = await convert({
      path: 'a.md',
      bid: bids.mermaid,
      text: chart.replace(/\n$/, ''),
    });
    expect(same.status).toBe(200);
    expect((await convert({ path: 'a.md', bid: 'nope' })).status).toBe(409);
    expect((await convert({ path: 'b.md', bid: 'x' })).status).toBe(404);
    expect((await convert({ path: 'a.md' })).status).toBe(400);
  });

  it('answers 422 with the issues when the chart does not convert', async () => {
    const { app, convert, bids } = await serve({ 'a.md': '```mermaid\npie\n  "a": 1\n```\n' });
    const res = await convert({ path: 'a.md', bid: bids.mermaid });
    expect(res.status).toBe(422);
    expect(((await res.json()) as MermaidPreview).issues.length).toBeGreaterThan(0);
    expect(app.has('a.canvas/diagrams')).toBe(false);
  });
});

describe('the id of a converted chart', () => {
  it.each([
    ['Sign-up flow', 'sign-up-flow'],
    ['Café: how orders move through the kitchen today', 'cafe-how-orders-move-through'],
    ['漢字', 'diagram'],
  ])('is short and valid for %s', async (title, id) => {
    const text = `---\ntitle: "${title}"\n---\nflowchart LR\n  A[漢] --> B[字]\n`;
    const { bids, convert } = await serve({ 'a.md': `\`\`\`mermaid\n${text}\`\`\`\n` });
    const answer = await convert({ path: 'a.md', bid: bids.mermaid });
    expect(((await answer.json()) as MermaidConverted).id).toBe(id);
  });
});
