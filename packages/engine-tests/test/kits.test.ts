import { join } from 'node:path';
import { expect, it } from 'vitest';
import { folder, make, write } from './app.js';

// How kits are found and checked is tested with the shared engine. Here: what the page gets of them.

const manifest = (id: string, label: string) =>
  JSON.stringify({ canvasKit: 1, id, label, tokens: {} });
const plugin = (name: string, version: string) => JSON.stringify({ name, version });

it('lists the kits, saves the choice and serves the files of a kit to the canvas', async () => {
  const claude = await folder('kits');
  const at = 'plugins/cache/team';
  await write(claude, {
    [`${at}/brand/1.2.0/kit/kit.json`]: manifest('brand', 'Brand'),
    [`${at}/brand/1.2.0/kit/theme.css`]: ':root{}',
    [`${at}/brand/1.2.0/.claude-plugin/plugin.json`]: plugin('brand', '1.2'),
    [`${at}/broken/1.0.0/kit/kit.json`]: manifest('Not An Id', 'x'),
    [`${at}/broken/1.0.0/.claude-plugin/plugin.json`]: plugin('broken', '1.0.0'),
    [`${at}/tools/1.0.0/.claude-plugin/plugin.json`]: plugin('tools', '1.0.0'),
  });
  const app = await make({}, { CLAUDE_CONFIG_DIR: claude, HOME: join(claude, 'home') });
  const state = await app.get('kits');
  expect(state).toEqual({
    kits: [{ id: 'brand', label: 'Brand', version: '1.2.0', source: 'plugin' }],
    active: null,
    problems: [{ source: 'plugin', name: 'broken', errors: expect.any(Array) }],
  });
  // Only a name, never a path from the home folder.
  expect(JSON.stringify(state)).not.toContain('plugins');

  const kit = await app.fetch('kits/brand/kit.json');
  expect(await kit.json()).toMatchObject({ id: 'brand', version: '1.2.0' });
  const css = await app.fetch('kits/brand/theme.css');
  expect(css.headers.get('content-type')).toBe('text/css; charset=utf-8');
  expect(await css.text()).toBe(':root{}');
  expect((await app.fetch('kits/brand/..%2F.claude-plugin%2Fplugin.json')).status).toBe(404);

  const choose = (active: unknown) =>
    app.fetch('kits', { method: 'POST', body: JSON.stringify({ active }) });
  expect(await (await choose('brand')).json()).toMatchObject({ active: 'brand' });
  expect((await choose('missing')).status).toBe(404);
  expect((await choose(7)).status).toBe(400);
  expect(await app.get('kits')).toMatchObject({ active: 'brand' });
});

it('offers no kits when none are installed', async () => {
  const claude = await folder('kits');
  const app = await make({}, { CLAUDE_CONFIG_DIR: claude, HOME: claude });
  expect(await app.get('kits')).toEqual({ kits: [], active: null, problems: [] });
});
