import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ask, make, type App, ToolError, until } from './app.js';

/** A template of the team, which comes before the one of the plugin. */
const PRD =
  '---\ntitle: PRD\ndescription: Product requirements\n---\n\n# {{title}}\n\n## Problem\n';
const TEAM = '.doc-canvas-templates';

interface Template {
  name: string;
  title: string;
}
const templates = async (app: App) =>
  (await app.get<{ templates: Template[] }>('templates')).templates;

describe('a project folder', () => {
  it('keeps its state folder out of git', async () => {
    const app = await make();
    expect(await app.read('.doc-canvas/.gitignore')).toBe('*\n');
  });

  it('writes a private lock file, which is gone when the session ends', async () => {
    const app = await make({ 'a.md': '# A\n' });
    const lock = async () => JSON.parse(await app.read('.doc-canvas/studio.json'));
    expect(await lock()).toMatchObject({ pid: app.engine.child.pid, port: app.port, open: [] });
    if (process.platform !== 'win32') {
      const { mode } = await stat(join(app.root, '.doc-canvas/studio.json'));
      expect(mode & 0o777).toBe(0o600);
    }
    await app.tools.openDoc({ path: 'a.md' });
    await expect.poll(async () => (await lock()).open).toEqual(['a.md']);
    await app.stop();
    expect(app.has('.doc-canvas/studio.json')).toBe(false);
  });

  it('skips sidecar folders, node_modules and hidden folders when listing', async () => {
    const app = await make({
      'a.md': '# A\n',
      'a.canvas/notes.md': 'x',
      'node_modules/p/readme.md': 'x',
      '.github/x.md': 'x',
    });
    const { docs } = await app.get<{ docs: { path: string }[] }>('workspace');
    expect(docs.map((doc) => doc.path)).toEqual(['a.md']);
  });

  it('gives two folders on one machine two ports and two tokens', async () => {
    const [a, b] = [await make(), await make()];
    expect(a.port).not.toBe(b.port);
    expect(a.token.length).toBeGreaterThanOrEqual(32);
    const status = async (token: string) =>
      (await ask(b.port, '/api/doc/workspace', { 'X-Canvas-Token': token })).status;
    expect(await status(a.token)).toBe(401);
    expect(await status(b.token)).toBe(200);
  });

  it('lets in a host that the person allows, and no other', async () => {
    const app = await make({}, { DOC_CANVAS_ALLOWED_HOSTS: 'canvas.internal' });
    const status = async (Host: string) =>
      (await ask(app.port, '/api/doc/workspace', { ...app.headers, Host })).status;
    expect(await status('canvas.internal')).toBe(200);
    expect(await status('elsewhere.example')).toBe(403);
  });
});

describe('templates', () => {
  it('creates a doc from a template, with the title filled in', async () => {
    const app = await make({ [`${TEAM}/prd.md`]: PRD });
    await app.tools.openDoc({ path: 'docs/expense-approvals.md', template: 'prd' });
    expect(await app.read('docs/expense-approvals.md')).toBe('# Expense approvals\n\n## Problem\n');
  });

  it('gives a new doc the title the person typed, kept as plain words', async () => {
    const app = await make({ [`${TEAM}/prd.md`]: PRD });
    await app.post('docs', { path: 'a.md', template: 'prd', title: 'Costs: $& and *stars*' });
    expect(await app.read('a.md')).toBe('# Costs: \\$& and \\*stars\\*\n\n## Problem\n');
    await app.post('docs', { path: 'b.md', title: ' Two\n lines ' });
    expect(await app.read('b.md')).toBe('# Two lines\n');
    // Claude creates a doc with no title: its first section brings one.
    await app.tools.openDoc({ path: 'c.md' });
    expect(await app.read('c.md')).toBe('');
  });

  it('lists templates by their order, the own ones of the team first', async () => {
    const app = await make({
      [`${TEAM}/a.md`]: '# A\n',
      [`${TEAM}/z.md`]: '---\ntitle: Z\norder: 1\n---\n\n# Z\n',
      [`${TEAM}/prd.md`]: '---\ntitle: Team PRD\n---\n\n# Ours\n',
    });
    const all = await templates(app);
    expect(all.slice(0, 3).map((t) => t.name)).toEqual(['z', 'a', 'prd']);
    expect(all.length).toBeGreaterThan(3);
    // In place of the one that comes with the plugin.
    expect(all.filter((t) => t.name === 'prd').map((t) => t.title)).toEqual(['Team PRD']);
  });

  it('reads a template with the line ends that Git can give it on Windows', async () => {
    const app = await make({ [`${TEAM}/a.md`]: PRD.replaceAll('\n', '\r\n') });
    await app.tools.openDoc({ path: 'costs.md', template: 'a' });
    expect(await app.read('costs.md')).toBe('# Costs\n\n## Problem\n');
  });
});

describe('Claude’s side', () => {
  it('has every tool with a description and an input schema', async () => {
    const { engine } = await make();
    const tools = await engine.tools();
    expect(tools.length).toBeGreaterThanOrEqual(16);
    for (const tool of tools) {
      expect(tool.description.length).toBeGreaterThan(30);
      expect(tool.inputSchema.type).toBe('object');
    }
    const hints = (name: string) => tools.find((tool) => tool.name === name)?.annotations;
    expect(hints('read_doc')?.readOnlyHint).toBe(true);
    expect(hints('settle')?.destructiveHint).toBe(true);
  });

  it('returns a JSON summary first, then text', async () => {
    const app = await make({ 'prd.md': '# Expenses\n' });
    const { summary, text } = await app.tools.openDoc({ path: 'prd.md' });
    expect(summary).toMatchObject({ path: 'prd.md', created: false });
    expect(summary.url).toMatch(/^http:/);
    expect(text).toBe('Opened prd.md.');
  });

  it('turns a mistake into a tool error Claude can act on', async () => {
    const { tools } = await make({ 'prd.md': '# Expenses\n' });
    const edit = { path: 'prd.md', find: 'five days', replace: 'x', reason: 'r' };
    await expect(tools.proposeEdit(edit)).rejects.toThrow(/is not in the doc/);
    await expect(tools.readDoc({ path: '../etc/passwd.md' })).rejects.toThrow(ToolError);
    await expect(tools.readDoc({ path: 'notes.txt' })).rejects.toThrow(ToolError);
  });

  it('refuses paths outside the folder and in git’s own, in any case', async () => {
    const { tools } = await make();
    for (const path of ['../a.md', '.GIT/hooks/x.md', 'sub/.git/x.md', '.Doc-Canvas/x.md'])
      await expect(tools.openDoc({ path }), path).rejects.toThrow(ToolError);
  });
});

it('merges a file edit made outside the canvas, seen by the watcher', async () => {
  const app = await make({ 'a.md': 'One.\n' });
  const doc = await app.open('a.md');
  await app.write('a.md', 'One, edited by Claude.\n');
  await until('the edit', () => doc.markdown() === 'One, edited by Claude.\n');
});
