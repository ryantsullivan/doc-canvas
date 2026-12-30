import { lstat, mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { folder, git, make } from './app.js';

/** A 1 by 1 PNG. */
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  ),
  (c) => c.charCodeAt(0),
);

async function unzip(root: string, rel: string) {
  return unzipSync(new Uint8Array(await readFile(join(root, rel))));
}

describe('export', () => {
  it('writes a Word file beside the doc, in a folder git ignores', async () => {
    const app = await make({ 'docs/plan.md': '# Plan\n\nShip on Friday.\n' });
    const { root, tools } = app;
    const r = await tools.export({ path: 'docs/plan.md', format: 'docx' });
    expect(r.summary).toMatchObject({ exported: true, file: 'docs/plan.canvas/exports/plan.docx' });
    expect(r.text).toMatch(
      /^Exported docs\/plan\.md to docs\/plan\.canvas\/exports\/plan\.docx \(\d+ KB\)/,
    );
    expect(await app.read('docs/plan.canvas/exports/.gitignore')).toBe('*\n');
    const zip = await unzip(root, 'docs/plan.canvas/exports/plan.docx');
    expect(strFromU8(zip['word/document.xml']!)).toContain('Ship on Friday.');
    // No temporary files are left behind, and a second export replaces the first.
    await tools.export({ path: 'docs/plan.md', format: 'docx' });
    expect((await readdir(join(root, 'docs/plan.canvas/exports'))).sort()).toEqual([
      '.gitignore',
      'plan.docx',
    ]);
  });

  it('names the person as the author, by their name in git', async () => {
    const app = await make({ 'plan.md': '# Plan\n\nShip on Friday.\n' });
    git(app.root, 'init', '-q');
    git(app.root, 'config', 'user.name', 'Robin & Vale');
    await app.tools.export({ path: 'plan.md', format: 'docx' });
    const about = (file: Uint8Array) => strFromU8(unzipSync(file)['docProps/core.xml']!);
    const names =
      /<dc:creator>Robin &amp; Vale<\/dc:creator>.*<cp:lastModifiedBy>Robin &amp; Vale<\/cp:lastModifiedBy>/s;
    const file = await readFile(join(app.root, 'plan.canvas/exports/plan.docx'));
    expect(about(new Uint8Array(file))).toMatch(names);
    // A download from the page is the same.
    const sent = await app.fetch('export?doc=plan.md&format=docx', { method: 'POST' });
    expect(about(new Uint8Array(await sent.arrayBuffer()))).toMatch(names);
    const page = await app.fetch('export?doc=plan.md&format=html', { method: 'POST' });
    expect(await page.text()).toContain('<meta name="author" content="Robin &amp; Vale">');
  });

  it('stops at blockers until the person says to export anyway', async () => {
    const app = await make({ 'a.md': '# Plan\n\nSee [gone](missing.md).\n' });
    const { tools } = app;
    const r = await tools.export({ path: 'a.md', format: 'docx' });
    expect(r.summary).toMatchObject({ exported: false, blocking: 1 });
    expect(r.text).toMatch(/Blocker in b/);
    expect(r.text).toMatch(/Nothing was exported\. Ask the person/);
    expect(r.text).not.toMatch(/Ask the person before exporting past these/);
    expect(app.has('a.canvas/exports/a.docx')).toBe(false);
    const again = await tools.export({ path: 'a.md', format: 'docx', anyway: true });
    expect(again.summary).toMatchObject({ exported: true });
    expect(again.text).toMatch(/exported past 1 blocker, as the person asked/);
    expect(app.has('a.canvas/exports/a.docx')).toBe(true);
  });

  it('keeps open suggestions out by default and can make them tracked changes', async () => {
    const app = await make({ 'a.md': '# Plan\n\nShip on Friday.\n' });
    const { root, tools } = app;
    await tools.proposeEdit({
      path: 'a.md',
      find: 'Friday',
      replace: 'Monday',
      reason: 'Matches the launch plan.',
    });
    // An open suggestion is a warning, not a blocker.
    await tools.export({ path: 'a.md', format: 'docx' });
    let xml = strFromU8((await unzip(root, 'a.canvas/exports/a.docx'))['word/document.xml']!);
    expect(xml).toContain('Friday');
    expect(xml).not.toContain('Monday');
    const r = await tools.export({ path: 'a.md', format: 'docx', suggestions: 'tracked' });
    expect(r.text).toMatch(/as tracked changes/);
    xml = strFromU8((await unzip(root, 'a.canvas/exports/a.docx'))['word/document.xml']!);
    expect(xml).toMatch(/<w:ins\b/);
    expect(xml).toMatch(/<w:del\b/);
  });

  it('embeds repo images, but never hidden files or files outside the repo', async () => {
    const outside = await folder('outside');
    await writeFile(join(outside, 'p.png'), PNG);
    const app = await make({
      'a.md': '# Plan\n\n![Chart](pic.png)\n\n![Hidden](.private/pic.png)\n\n![Away](away.png)\n',
      'pic.png': PNG,
      '.private/pic.png': PNG,
    });
    const { root, tools } = app;
    await symlink(join(outside, 'p.png'), join(root, 'away.png'));
    await tools.export({ path: 'a.md', format: 'docx', anyway: true });
    const zip = await unzip(root, 'a.canvas/exports/a.docx');
    const media = Object.keys(zip).filter((k) => k.startsWith('word/media/'));
    expect(media).toHaveLength(1);
    const xml = strFromU8(zip['word/document.xml']!);
    expect(xml).toContain('Hidden');
    expect(xml).toContain('Away');
  });

  it('never writes through a symlink planted in the exports folder', async () => {
    const outside = await folder('outside');
    const app = await make({ 'a.md': '# Plan\n\nText.\n' });
    const { root, tools } = app;
    await mkdir(join(root, 'a.canvas/exports'), { recursive: true });
    await symlink(join(outside, 'ignore'), join(root, 'a.canvas/exports/.gitignore'));
    await symlink(join(outside, 'doc'), join(root, 'a.canvas/exports/a.docx'));
    await tools.export({ path: 'a.md', format: 'docx' });
    expect(await readdir(outside)).toEqual([]);
    expect((await lstat(join(root, 'a.canvas/exports/a.docx'))).isFile()).toBe(true);
  });

  it('writes the offline HTML review copy, with comments, marked suggestions and drawn charts', async () => {
    const app = await make({
      'docs/plan.md': '# Plan\n\nShip on Friday.\n',
      'data/approvals.csv': 'month,days\nJan,4\nFeb,3\n',
    });
    const { tools } = app;
    await tools.proposeEdit({
      path: 'docs/plan.md',
      find: 'Friday',
      replace: 'Monday',
      reason: 'Matches the launch plan.',
    });
    await tools.comment({ path: 'docs/plan.md', find: 'Ship', body: 'Who signs off?' });
    await tools.addBlock({
      path: 'docs/plan.md',
      kind: 'chart',
      src: 'data/approvals.csv',
      x: 'month',
      y: 'days',
      title: 'Days to approve',
    });
    const r = await tools.export({ path: 'docs/plan.md', format: 'html' });
    expect(r.summary).toMatchObject({
      exported: true,
      format: 'html',
      suggestions: 'tracked',
      file: 'docs/plan.canvas/exports/plan.html',
    });
    expect(r.summary.exportId).toMatch(/^[0-9a-f-]{36}$/);
    expect(r.text).toMatch(/with open suggestions marked/);
    expect(r.text).toMatch(/import_review/);
    const page = await app.read('docs/plan.canvas/exports/plan.html');
    expect(page).toMatch(/^<!DOCTYPE html>/i);
    expect(page).toContain("default-src 'none'");
    expect(page).toContain('Who signs off?');
    expect(page).toContain('Monday');
    expect(page).toContain(String(r.summary.exportId));
    // The chart is drawn from its CSV, found relative to the doc, not shown as a table.
    const drawn = /<figure[^>]*dc-chart[^>]*><img src="data:image\/svg\+xml;base64,([^"]+)/.exec(
      page,
    );
    // In its own colours: a picture cannot read the variables of the page.
    const svg = Buffer.from(drawn![1]!, 'base64').toString();
    expect(svg).toContain('Days to approve');
    expect(svg).not.toContain('var(');
  });

  it('draws a Mermaid block in both copies', async () => {
    const app = await make({
      'a.md': '# Plan\n\n```mermaid\nflowchart LR\nA[Draft] --> B[Review]\n```\n',
    });
    const { root, tools } = app;
    await tools.export({ path: 'a.md', format: 'html' });
    const page = await app.read('a.canvas/exports/a.html');
    const drawn = /<figure[^>]*dc-mermaid[^>]*><img src="data:image\/svg\+xml;base64,([^"]+)/.exec(
      page,
    );
    const svg = Buffer.from(drawn![1]!, 'base64').toString();
    expect(svg).toContain('Review');
    expect(svg).not.toContain('var(');
    const word = await tools.export({ path: 'a.md', format: 'docx' });
    const bytes = await readFile(join(root, String(word.summary.file)));
    expect(bytes.includes('word/media/')).toBe(true);
  });

  it('refuses a doc with conflict markers', async () => {
    const app = await make({
      'a.md': '# Plan\n\n<<<<<<< HEAD\nA\n=======\nB\n>>>>>>> other\n',
    });
    const { tools } = app;
    const r = await tools.export({ path: 'a.md', format: 'docx' });
    expect(r.summary).toMatchObject({ exported: false, conflict: true });
    const forced = await tools.export({ path: 'a.md', format: 'docx', anyway: true });
    expect(forced.summary).toMatchObject({ exported: false, conflict: true });
  });
});
