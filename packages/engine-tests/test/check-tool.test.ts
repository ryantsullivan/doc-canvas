import { symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { folder, make } from './app.js';

const token = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';

describe('check', () => {
  it('passes a clean doc whose links resolve, anchors in other docs included', async () => {
    const { tools } = await make({
      'docs/a.md': '# Plan\n\nSee [risks](b.md#risks) and [the folder](./).\n',
      'docs/b.md': '# B\n\n## Risks\n\nNone.\n',
    });
    const r = await tools.check({ path: 'docs/a.md' });
    expect(r.summary).toMatchObject({ ok: true, blocking: 0 });
    expect(r.text).toMatch(/Nothing blocks an export/);
  });

  it('reports broken links, missing alt text and secrets, by block, with the secret redacted', async () => {
    const { tools } = await make({
      'a.md': `# Plan\n\nSee [gone](missing.md) and [b](b.md#nope).\n\n![](pic.png)\n\nKey: ${token}\n`,
      'b.md': '# B\n',
      'pic.png': 'x',
    });
    const r = await tools.check({ path: 'a.md' });
    const findings = r.summary.findings as { rule: string; blockId: string }[];
    expect(r.summary.ok).toBe(false);
    expect(findings.map((f) => f.rule)).toEqual(
      expect.arrayContaining(['broken-link', 'missing-alt', 'secret']),
    );
    expect(findings.every((f) => /^b/.test(f.blockId))).toBe(true);
    expect(JSON.stringify(r)).not.toContain(token);
    expect(r.text).toMatch(/Blocker in b/);
    expect(r.text).toMatch(/Ask the person/);
  });

  it('counts open suggestions and comments from the live doc', async () => {
    const { tools } = await make({ 'a.md': '# Plan\n\nShip on Friday.\n' });
    await tools.proposeEdit({
      path: 'a.md',
      find: 'Friday',
      replace: 'Monday',
      reason: 'Matches the calendar',
      mode: 'suggest',
    });
    await tools.comment({ path: 'a.md', find: 'Ship', body: 'Which build?' });
    const r = await tools.check({ path: 'a.md' });
    const rules = (r.summary.findings as { rule: string }[]).map((f) => f.rule);
    expect(rules).toContain('open-suggestion');
    expect(rules).toContain('open-comment');
  });

  it('does not count a suggestion that was just accepted', async () => {
    const { tools } = await make({ 'a.md': '# Plan\n\nShip on Friday.\n' });
    const edit = { find: 'Friday', replace: 'Monday', reason: 'r', mode: 'suggest' };
    await tools.proposeEdit({ path: 'a.md', ...edit });
    await tools.settle({ path: 'a.md', action: 'accept' });
    const r = await tools.check({ path: 'a.md' });
    expect(r.summary.findings).toEqual([]);
  });

  it('counts unsaved headings and new docs that are open', async () => {
    const { tools } = await make({
      'a.md': '# A\n\nSee [risks](b.md#risks) and [new](c.md).\n',
      'b.md': '# B\n',
    });
    await tools.openDoc({ path: 'c.md' });
    await tools.addBlock({ path: 'b.md', kind: 'markdown', markdown: '## Risks', mode: 'direct' });
    const r = await tools.check({ path: 'a.md' });
    expect(r.summary).toMatchObject({ ok: true });
  });

  it('refuses to pass a doc with git conflict markers', async () => {
    const { tools } = await make({
      'a.md': `# A\n\n<<<<<<< HEAD\nKey: ${token}\n=======\nNo key.\n>>>>>>> other\n`,
    });
    const r = await tools.check({ path: 'a.md' });
    expect(r.summary).toMatchObject({ ok: false, conflict: true });
    expect(r.text).toMatch(/conflict markers/);
  });

  it('does not read through a symlink out of the repo', async () => {
    const outside = await folder('outside');
    await writeFile(join(outside, 'x.md'), '# X\n\n## Secret plans\n');
    const { root, tools } = await make({ 'a.md': '# A\n\n[x](x.md#secret-plans)\n' });
    await symlink(join(outside, 'x.md'), join(root, 'x.md'));
    const r = await tools.check({ path: 'a.md' });
    expect((r.summary.findings as { rule: string }[]).map((f) => f.rule)).toContain('broken-link');
  });

  it('does not follow links out of the repo', async () => {
    const { tools } = await make({ 'a.md': '# A\n\n[up](../../etc/passwd)\n' });
    const r = await tools.check({ path: 'a.md' });
    expect((r.summary.findings as { rule: string }[]).map((f) => f.rule)).toContain('broken-link');
  });
});
