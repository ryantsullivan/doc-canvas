import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { blockAnchor, listSuggestions, type DiagramState, type PMNode } from '@doc-canvas/core';
import { make, pause, ToolError, until, type App } from './app.js';

const flow = `import { Frame, Box, Arrow, route } from '@doc-canvas/diagram/kit';

export const width = 720;

const a = { x: 24, y: 40, w: 160, h: 64 };
const b = { x: 300, y: 40, w: 160, h: 64 };

export default function Flow() {
  return (
    <Frame height={150} title="Sign-up flow">
      <Box id="form" {...a} label="Sign-up form" />
      <Box id="check" {...b} label="Check email" tone="accent" />
      <Arrow id="submit" points={route(a, b)} label="submit" />
    </Frame>
  );
}
`;

const diagramsOf = async (app: App, path: string) =>
  (await app.open(path)).meta.get('diagrams') as Record<string, DiagramState>;

const setLabel = (app: App, label: string, text: string) =>
  app.post('diagram/label', { path: 'a.md', file: 'flow', label, text });

describe('draw', () => {
  it('writes the module and a light SVG beside the doc, and adds the block', async () => {
    const app = await make({ 'docs/a.md': '' });
    const { tools } = app;
    const r = await tools.draw({ path: 'docs/a.md', id: 'signup', module: flow, alt: 'Sign-up' });
    expect(r.summary).toMatchObject({ mode: 'direct', id: 'signup', width: 720, labels: 3 });
    expect(r.text).toMatch(/look/);
    await (await app.open('docs/a.md')).flush();
    const md = await app.read('docs/a.md');
    expect(md).toContain(':::diagram{id=signup}');
    expect(md).toContain('![Sign-up](a.canvas/diagrams/signup.svg)');
    expect(await app.read('docs/a.canvas/diagrams/signup.jsx')).toBe(flow);
    const svg = await app.read('docs/a.canvas/diagrams/signup.svg');
    expect(svg).toMatch(/^<svg/);
    expect(svg).toContain('Sign-up form');
    // Colours are resolved, so the file shows in the git host.
    expect(svg).not.toContain('var(--dc-diagram');
    expect((await diagramsOf(app, 'docs/a.md')).signup).toMatchObject({ ok: true });
  });

  it('uses the first label as alt text when none is given', async () => {
    const app = await make({ 'a.md': '' });
    const { tools } = app;
    await tools.draw({ path: 'a.md', id: 'flow', module: flow });
    const doc = await app.open('a.md');
    let alt = '';
    doc.pm().descendants((n) => {
      if (n.type.name === 'diagram') alt = String(n.attrs.alt);
    });
    expect(alt).toBe('Sign-up flow');
  });

  it('refuses a module that does not build, with the line, and changes nothing', async () => {
    const app = await make({ 'a.md': '' });
    const { tools } = app;
    const bad = flow.replace('tone="accent"', 'fill="#ff0000"');
    const err = await tools.draw({ path: 'a.md', id: 'flow', module: bad }).catch((e) => e);
    expect(err).toBeInstanceOf(ToolError);
    expect(err.message).toMatch(/did not build/);
    expect(err.message).toMatch(/line \d+/);
    expect(app.has('a.canvas')).toBe(false);
    expect((await app.open('a.md')).pm().textContent).toBe('');
  });

  it('refuses an id that is not a plain name', async () => {
    const app = await make({ 'a.md': '' });
    const { tools } = app;
    for (const id of ['', 'Flow', '../x', 'a.b', 'a/b', 'x'.repeat(49)])
      await expect(tools.draw({ path: 'a.md', id, module: flow })).rejects.toThrow(/diagram id/);
  });

  it('suggests a new diagram once the doc is in review', async () => {
    const app = await make({ 'a.md': '# A\n\nSome text.\n' });
    const { tools } = app;
    await tools.setReviewState({ path: 'a.md', state: 'in-review' });
    const r = await tools.draw({ path: 'a.md', id: 'flow', module: flow, reason: 'A picture' });
    expect(r.summary.mode).toBe('suggest');
    expect(listSuggestions((await app.open('a.md')).pm())).toHaveLength(1);
  });

  it('redraws a diagram the doc has as a suggestion, keeping today’s files', async () => {
    const app = await make({ 'a.md': '' });
    const { root, tools } = app;
    await tools.draw({ path: 'a.md', id: 'flow', module: flow });
    await tools.setClaudeMode({ path: 'a.md', mode: 'suggest' });
    const next = flow.replace('Check email', 'Verify email');
    await expect(tools.draw({ path: 'a.md', id: 'flow', module: next })).rejects.toThrow(/reason/);
    const r = await tools.draw({ path: 'a.md', id: 'flow', module: next, reason: 'Clearer step' });
    expect(r.summary).toMatchObject({ mode: 'suggest' });
    const doc = await app.open('a.md');
    expect(listSuggestions(doc.pm())).toHaveLength(1);
    const files = (await readdir(join(root, 'a.canvas/diagrams'))).sort();
    expect(files).toContain('flow.jsx');
    const rev = files.find((f) => /^flow\.[a-f0-9]{8}\.jsx$/.test(f))!;
    expect(rev).toBeTruthy();
    expect(await app.read(`a.canvas/diagrams/${rev}`)).toContain('Verify email');
    expect(await app.read('a.canvas/diagrams/flow.jsx')).toBe(flow);
    // A second change is one of the same suggestion, in the same block.
    const [first] = listSuggestions(doc.pm());
    const blocks = doc.pm().childCount;
    const second = await tools.editDrawing({
      path: 'a.md',
      id: 'flow',
      find: 'Sign-up form',
      replace: 'Form',
    });
    expect(second.summary).toMatchObject({ mode: 'suggest', suggestionId: first!.id });
    expect(listSuggestions(doc.pm()).map((s) => s.id)).toEqual([first!.id]);
    expect(doc.pm().childCount).toBe(blocks);
    const look = await tools.look({ path: 'a.md', blockId: second.summary.blockId });
    expect(look.summary).toMatchObject({ blockId: second.summary.blockId });
    // Accepted, the file names the last one.
    await tools.settle({ path: 'a.md', action: 'accept' });
    await (await app.open('a.md')).flush();
    const file = /a\.canvas\/diagrams\/(flow\.[a-f0-9]{8})\.svg/.exec(await app.read('a.md'))![1]!;
    expect(file).not.toBe(rev.replace('.jsx', ''));
    expect(await app.read(`a.canvas/diagrams/${file}.jsx`)).toContain('"Form"');
  });

  it('suggests a new drawing once the person changed a label of the last one', async () => {
    const app = await make({ 'a.md': '' });
    const draw = async (module: string) =>
      (await app.tools.draw({ path: 'a.md', id: 'flow', module, reason: 'r' })).summary;
    await draw(flow);
    expect(await draw(flow.replace('Check email', 'Verify email'))).toMatchObject({
      mode: 'direct',
    });
    const file = /(flow[.a-f0-9]*)\.svg/.exec(await app.markdown('a.md'))![1];
    const label = { path: 'a.md', file, label: 'check', text: 'Confirm' };
    expect((await app.post('diagram/label', label)).status).toBe(200);
    expect(await draw(flow)).toMatchObject({ mode: 'suggest' });
  });
});

describe('edit_drawing', () => {
  it('replaces one passage of the module in place when the change is direct', async () => {
    const app = await make({ 'a.md': '' });
    const { tools } = app;
    await tools.draw({ path: 'a.md', id: 'flow', module: flow });
    const before = (await diagramsOf(app, 'a.md')).flow!.rev;
    const r = await tools.editDrawing({
      path: 'a.md',
      id: 'flow',
      find: 'label="Check email"',
      replace: 'label="Check inbox"',
      mode: 'direct',
    });
    expect(r.summary.mode).toBe('direct');
    await (await app.open('a.md')).flush();
    const md = await app.read('a.md');
    const file = /a\.canvas\/diagrams\/(flow\.[a-f0-9]{8})\.svg/.exec(md)![1]!;
    expect(await app.read(`a.canvas/diagrams/${file}.jsx`)).toContain('Check inbox');
    expect(await app.read(`a.canvas/diagrams/${file}.svg`)).toContain('Check inbox');
    // The drawing it replaced is still there for undo and history.
    expect(await app.read('a.canvas/diagrams/flow.jsx')).toBe(flow);
    expect((await diagramsOf(app, 'a.md'))[file]!.rev).not.toBe(before);
  });

  it('undoes a direct redraw with Undo Claude, not the edit before it', async () => {
    const app = await make({ 'a.md': '' });
    const { tools } = app;
    await tools.draw({ path: 'a.md', id: 'flow', module: flow });
    await tools.addBlock({ path: 'a.md', kind: 'markdown', markdown: 'A note.', mode: 'direct' });
    await tools.editDrawing({
      path: 'a.md',
      id: 'flow',
      find: 'Check email',
      replace: 'Check inbox',
      mode: 'direct',
    });
    const doc = await app.open('a.md');
    const src = () => {
      let out = '';
      doc.pm().descendants((n) => {
        if (n.type.name === 'diagram') out = String(n.attrs.src);
      });
      return out;
    };
    expect(src()).toMatch(/flow\.[a-f0-9]{8}\.svg$/);
    await doc.undoClaude();
    expect(src()).toBe('a.canvas/diagrams/flow.svg');
    expect(doc.pm().textContent).toContain('A note.');
  });

  it('asks for an exact passage found once', async () => {
    const app = await make({ 'a.md': '' });
    const { tools } = app;
    await tools.draw({ path: 'a.md', id: 'flow', module: flow });
    const edit = (find: string) =>
      tools.editDrawing({ path: 'a.md', id: 'flow', find, replace: 'x', mode: 'direct' });
    await expect(edit('Nowhere in it')).rejects.toThrow(/not in the module/);
    await expect(edit('w: 160')).rejects.toThrow(/more than once/);
    await expect(edit('')).rejects.toThrow(/exact passage/);
    await expect(
      tools.editDrawing({ path: 'a.md', id: 'nope', find: 'a', replace: 'b' }),
    ).rejects.toThrow(/no diagram with id nope/);
  });

  it('sees a module sent without its final newline as unchanged, and its rev matches the canvas', async () => {
    const app = await make({ 'a.md': '' });
    const { tools } = app;
    await tools.draw({ path: 'a.md', id: 'flow', module: flow.trimEnd() });
    const r = await tools.draw({ path: 'a.md', id: 'flow', module: flow.trimEnd(), reason: 'x' });
    expect(r.summary).toMatchObject({ changed: false });
    const view = await app.get('diagram?doc=a.md&file=flow');
    expect((await diagramsOf(app, 'a.md')).flow!.rev).toBe(view.rev);
  });

  it('says nothing changed for an edit that leaves the module as it is', async () => {
    const app = await make({ 'a.md': '' });
    const { tools } = app;
    await tools.draw({ path: 'a.md', id: 'flow', module: flow });
    const r = await tools.editDrawing({
      path: 'a.md',
      id: 'flow',
      find: 'Check email',
      replace: 'Check email',
      reason: 'same',
    });
    expect(r.summary).toMatchObject({ changed: false });
  });
});

describe('review fixes', () => {
  it('will not reuse the id of a diagram with an open removal', async () => {
    const app = await make({ 'a.md': '' });
    const { tools } = app;
    const { summary } = await tools.draw({ path: 'a.md', id: 'flow', module: flow });
    await tools.proposeEdit({
      path: 'a.md',
      blockId: String(summary.blockId),
      replace: 'Words instead.',
      reason: 'Prose reads better',
      mode: 'suggest',
    });
    expect(listSuggestions((await app.open('a.md')).pm())).toHaveLength(1);
    await expect(
      tools.draw({ path: 'a.md', id: 'flow', module: flow.replace('submit', 'go') }),
    ).rejects.toThrow(/open suggestion to remove it/);
  });

  it('leaves files another drawing with that id left on disk', async () => {
    const app = await make({
      'a.md': '',
      'a.canvas/diagrams/flow.jsx': 'old module\n',
    });
    const { root, tools } = app;
    const r = await tools.draw({ path: 'a.md', id: 'flow', module: flow });
    expect(r.summary.mode).toBe('direct');
    expect(await app.read('a.canvas/diagrams/flow.jsx')).toBe('old module\n');
    const files = await readdir(join(root, 'a.canvas/diagrams'));
    expect(files.some((f) => /^flow\.[a-f0-9]{8}\.jsx$/.test(f))).toBe(true);
  });

  it('applies two label edits that arrive together, one after the other', async () => {
    const app = await make({ 'a.md': '' });
    const { tools } = app;
    await tools.draw({ path: 'a.md', id: 'flow', module: flow });
    await Promise.all([setLabel(app, 'form', 'Join'), setLabel(app, 'check', 'Verify')]);
    const jsx = await app.read('a.canvas/diagrams/flow.jsx');
    expect(jsx).toContain('label="Join"');
    expect(jsx).toContain('label="Verify"');
  });
});

describe('read_doc and look', () => {
  it('tell of words that the edge cuts off, and how full a page is', async () => {
    const app = await make({ 'a.md': '' });
    const low = flow.replace('height={150}', 'height={70}');
    const { summary, text } = await app.tools.draw({ path: 'a.md', id: 'flow', module: low });
    expect(text).toContain('Fix these:\n- "');
    expect(text).not.toContain('undefined');
    const look = { name: 'look', arguments: { path: 'a.md', blockId: summary.blockId } };
    expect((await app.engine.ask('tools/call', look)).content[0].text).toContain('"notes":["');
    const page = await app.engine.ask('tools/call', { name: 'look', arguments: { path: 'a.md' } });
    expect(page.content[0].text).toMatch(/^Page 1 of 1\. .*Page 1 is \d+% full\.$/);
  });

  it('take a comment of Claude on a whole drawing', async () => {
    const app = await make({ 'a.md': '' });
    const { summary } = await app.tools.draw({
      path: 'a.md',
      id: 'flow',
      module: flow,
      alt: 'The way in',
    });
    const on = { path: 'a.md', blockId: String(summary.blockId), body: 'Is this order right?' };
    expect((await app.tools.comment(on)).text).toMatch(/^Comment \S+ added on the diagram\.$/);
    const doc = await app.open('a.md');
    const [thread] = [...doc.threads.values()];
    expect(thread!.anchor.part).toEqual({ diagram: '', name: 'diagram', text: 'The way in' });
    // As the page makes it, so the card stands beside the drawing.
    const json = doc.pm().toJSON() as PMNode;
    expect(thread!.anchor).toEqual(blockAnchor(json, 0, 'diagram'));
  });

  it('shows the module when a diagram block is read by id', async () => {
    const app = await make({ 'a.md': '' });
    const { tools } = app;
    const { summary } = await tools.draw({ path: 'a.md', id: 'flow', module: flow });
    const r = await tools.readDoc({ path: 'a.md', range: [String(summary.blockId)] });
    expect(r.text).toContain('Module of diagram flow:');
    expect(r.text).toContain('label="Check email"');
  });

  it('shows the module of a diagram inside a callout', async () => {
    const app = await make({
      'a.md':
        '> [!NOTE]\n> See below.\n>\n> :::diagram{id=flow}\n> ![Flow](a.canvas/diagrams/flow.svg)\n> :::\n',
      'a.canvas/diagrams/flow.jsx': flow,
    });
    const { tools } = app;
    const doc = await app.open('a.md');
    let bid = '';
    doc.pm().descendants((n) => {
      if (n.type.name === 'diagram') bid = String(n.attrs.bid);
    });
    expect(bid).not.toBe('');
    const r = await tools.readDoc({ path: 'a.md', range: [bid] });
    expect(r.text).toContain('Module of diagram flow:');
  });

  it('returns a PNG of a diagram and of a chart, and refuses other blocks', async () => {
    const app = await make({ 'a.md': '# Title\n' });
    const { tools } = app;
    const { summary } = await tools.draw({ path: 'a.md', id: 'flow', module: flow });
    const png = await tools.look({ path: 'a.md', blockId: String(summary.blockId) });
    expect(png.image?.mimeType).toBe('image/png');
    const bytes = Buffer.from(png.image!.data, 'base64');
    expect(bytes.subarray(1, 4).toString()).toBe('PNG');
    // Drawn at twice the width, so small text stays legible.
    expect(bytes.readUInt32BE(16)).toBe(1440);
    const chart = await tools.addBlock({
      path: 'a.md',
      kind: 'chart',
      rows: 'month,signups\nJan,10\nFeb,14\n',
      mode: 'direct',
    });
    const c = await tools.look({ path: 'a.md', blockId: String(chart.summary.blockIds) });
    expect(c.image?.mimeType).toBe('image/png');
    const heading = (await app.open('a.md')).pm().firstChild!;
    await expect(tools.look({ path: 'a.md', blockId: String(heading.attrs.bid) })).rejects.toThrow(
      /diagram and chart blocks/,
    );
  });

  it('gives the PNG to Claude after the text', async () => {
    const { engine, tools } = await make({ 'a.md': '' });
    const { summary } = await tools.draw({ path: 'a.md', id: 'flow', module: flow });
    const look = { name: 'look', arguments: { path: 'a.md', blockId: summary.blockId } };
    const { content } = await engine.ask('tools/call', look);
    expect(content.map((part: { type: string }) => part.type)).toEqual(['text', 'image']);
    expect(content[1].mimeType).toBe('image/png');
  });
});

describe('modules changed on disk', () => {
  it('rebuilds the SVG and tells the canvas, but not for its own writes', async () => {
    const app = await make({ 'a.md': '' });
    await app.tools.draw({ path: 'a.md', id: 'flow', module: flow });
    const state = async () => (await diagramsOf(app, 'a.md')).flow!;
    const first = await state();
    await pause(500);
    expect(await state()).toEqual(first);
    const file = 'a.canvas/diagrams/flow';
    await app.write(`${file}.jsx`, flow.replace('Sign-up form', 'Join form'));
    await until('the new drawing', async () => (await state()).rev !== first.rev);
    expect(await state()).toMatchObject({ ok: true });
    expect(await app.read(`${file}.svg`)).toContain('Join form');
    // A broken module keeps the last good SVG.
    await app.write(`${file}.jsx`, flow.replace('export default', 'export defaultt'));
    await until('the problem', async () => !(await state()).ok);
    expect((await state()).issues?.length).toBeGreaterThan(0);
    expect(await app.read(`${file}.svg`)).toContain('Join form');
  });
});

describe('canvas routes', () => {
  it('serves the drawing with tokens and prefixed ids, for a file the doc names', async () => {
    const app = await make({ 'a.md': '' });
    const { tools } = app;
    await tools.draw({ path: 'a.md', id: 'flow', module: flow });
    const res = await app.fetch('diagram?doc=a.md&file=flow');
    expect(res.status).toBe(200);
    const view = await res.json();
    expect(view.ok).toBe(true);
    expect(view.svg).toContain('var(--dc-diagram');
    expect(view.labels.map((l: { id: string }) => l.id)).toEqual(
      expect.arrayContaining(['form', 'check', 'submit']),
    );
    expect(view.anchors).toEqual(expect.arrayContaining(['form', 'check']));
    expect(view.rev).toMatch(/^[a-f0-9]{8}$/);
    for (const q of ['doc=a.md&file=other', 'doc=a.md&file=..%2F..%2Fa', 'doc=b.md&file=flow'])
      expect((await app.fetch(`diagram?${q}`)).status).toBe(404);
    expect((await app.fetch('diagram?doc=a.md')).status).toBe(400);
  });

  it('writes the rows that the person changes, and draws from them', async () => {
    const app = await make({ 'a.md': '' });
    const module = [
      "import { Frame, Label } from '@doc-canvas/diagram/kit';",
      'export const width = 720;',
      'export const data = `',
      'Item,Amount',
      'Sales,95',
      '`;',
      'export default function D({ rows }) {',
      '  return (<Frame height={60}>',
      '    <Label id="title" x={12} y={20}>Bridge</Label>',
      '    {rows.map((r, i) => <Label key={i} id={`v-${i}`} x={12 + r.Amount} y={40}>{r.Item}</Label>)}',
      '  </Frame>);',
      '}',
      '',
    ].join('\n');
    await app.tools.draw({ path: 'a.md', id: 'flow', module });
    const view = await (await app.fetch('diagram?doc=a.md&file=flow')).json();
    expect(view.rows).toEqual({ csv: '\nItem,Amount\nSales,95\n', words: ['title'] });
    expect((await setLabel(app, '$data', 'Item,Amount\nRent,-4\nEnergy,3')).status).toBe(200);
    expect(await app.read('a.canvas/diagrams/flow.jsx')).toBe(
      module.replace('Sales,95', 'Rent,-4\nEnergy,3'),
    );
    expect(await app.read('a.canvas/diagrams/flow.svg')).toContain('Energy');
    const stale = { path: 'a.md', file: 'flow', label: '$data', text: 'Item,Amount\nX,1' };
    expect(
      (await app.post('diagram/label', { ...stale, before: 'Item,Amount\nOld,1' })).status,
    ).toBe(404);
    // Rows that do not draw change nothing.
    expect((await setLabel(app, '$data', 'Item,Sum\nRent,4')).status).toBe(422);
    expect((await setLabel(app, '$data', 'x'.repeat(70_000))).status).toBe(400);
    expect(await app.read('a.canvas/diagrams/flow.jsx')).toContain('Energy');
  });

  it('writes a label the person edits in place, and only that label', async () => {
    const app = await make({ 'a.md': '' });
    const { tools } = app;
    await tools.draw({ path: 'a.md', id: 'flow', module: flow });
    const post = (body: unknown) => app.post('diagram/label', body);
    const res = await post({ path: 'a.md', file: 'flow', label: 'check', text: 'Confirm address' });
    expect(res.status).toBe(200);
    const state = await res.json();
    const jsx = await app.read('a.canvas/diagrams/flow.jsx');
    expect(jsx).toBe(flow.replace('Check email', 'Confirm address'));
    expect(await app.read('a.canvas/diagrams/flow.svg')).toContain('Confirm address');
    expect((await diagramsOf(app, 'a.md')).flow!.rev).toBe(state.rev);
    expect((await post({ path: 'a.md', file: 'flow', label: 'nope', text: 'x' })).status).toBe(404);
    expect((await post({ path: 'a.md', file: 'flow', label: 'check' })).status).toBe(400);
    expect(
      (await post({ path: 'a.md', file: 'flow', label: 'check', text: 'x'.repeat(501) })).status,
    ).toBe(400);
  });
});
