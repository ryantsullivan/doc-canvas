import { join } from 'node:path';
import { readdir, rename } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { App, folder, git, make, until, write } from './app.js';

interface Version {
  id: string;
  kind: 'git' | 'snapshot';
  message: string;
  author?: string;
}
const versions = async (app: App, path: string) =>
  (await app.get<{ versions: Version[] }>(`history?doc=${encodeURIComponent(path)}`)).versions;
/** The text of a version, or null when there is none. */
const version = async (app: App, path: string, id: string): Promise<string | null> => {
  const answer = await app.fetch(`history/version?${new URLSearchParams({ doc: path, id })}`);
  return answer.ok ? ((await answer.json()) as { markdown: string }).markdown : null;
};
const restore = (app: App, path: string, id: string) => app.post('history/restore', { path, id });

/** A folder with two versions of a document in git. */
async function repo() {
  const root = await folder();
  await write(root, { 'docs/a.md': '# Plan\n\nFirst draft.\n' });
  git(root, 'init', '-q');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'Add the plan');
  await write(root, { 'docs/a.md': '# Plan\n\nSecond draft.\n' });
  git(root, 'commit', '-q', '-am', 'Revise the plan');
  return { root, app: await App.start(root) };
}

describe('version history', () => {
  it('lists commits and snapshots, newest first, and reads each back', async () => {
    const { root, app: before } = await repo();
    await before.open('docs/a.md');
    await before.stop();
    // Another snapshot is only due after some minutes, so this one becomes an old one.
    const history = join(root, '.doc-canvas', 'history');
    const [opened] = (await readdir(history, { recursive: true })).filter((f) =>
      f.endsWith('-opened.md'),
    );
    const old = opened!.replace(/\d{8}T\d{9}Z/, '20260101T000000000Z');
    await rename(join(history, opened!), join(history, old));

    const app = await App.start(root);
    const doc = await app.open('docs/a.md');
    doc.type('draft.', ' More.');
    await doc.flush();
    const isAutosave = (v: Version) => v.message === 'Autosaved while editing';
    await until('the snapshot', async () => (await versions(app, 'docs/a.md')).some(isAutosave));
    const all = await versions(app, 'docs/a.md');
    const commits = all.filter((v) => v.kind === 'git');
    expect(commits.map((v) => v.message)).toEqual(['Revise the plan', 'Add the plan']);
    expect(commits[0]!.author).toBe('Nora');
    expect(all.filter((v) => v.kind === 'snapshot').map((v) => v.message)).toEqual([
      'Autosaved while editing',
      'When the document was opened',
    ]);
    expect(await version(app, 'docs/a.md', commits[1]!.id)).toBe('# Plan\n\nFirst draft.\n');
    const autosave = all.find(isAutosave)!;
    expect(await version(app, 'docs/a.md', autosave.id)).toBe('# Plan\n\nSecond draft. More.\n');
    // The next one is not due yet.
    doc.type('More.', ' And more.');
    await doc.flush();
    expect(await versions(app, 'docs/a.md')).toHaveLength(all.length);
  });

  it('leaves out the versions of the file it was made like', async () => {
    const { app, root } = await repo();
    const lines = Array.from({ length: 20 }, (_, i) => `Line ${i}.\n`).join('\n');
    const commit = async (name: string, text: string, message: string) => {
      await write(root, { [name]: text });
      git(root, 'add', '.');
      git(root, 'commit', '-q', '-m', message);
    };
    await commit('budget.md', lines, 'Add the budget');
    await commit('hiring.md', `${lines}\nHiring.\n`, 'Add hiring');
    git(root, 'mv', 'hiring.md', 'team.md');
    await commit('team.md', `${lines}\nThe team.\n`, 'Call it the team');
    const found = await versions(app, 'team.md');
    expect(found.map((v) => v.message)).toEqual(['Call it the team', 'Add hiring']);
    expect(await version(app, 'team.md', found[1]!.id)).toContain('Hiring.');
  });

  it('restores a version after keeping a snapshot of the doc as it is now', async () => {
    const { app } = await repo();
    await app.open('docs/a.md');
    const first = (await versions(app, 'docs/a.md')).find((v) => v.message === 'Add the plan')!;
    const r = await (await restore(app, 'docs/a.md', first.id)).json();
    expect(r.restored).toBe(true);
    expect(await app.read('docs/a.md')).toBe('# Plan\n\nFirst draft.\n');
    expect(await version(app, 'docs/a.md', r.snapshot)).toBe('# Plan\n\nSecond draft.\n');
  });

  it('never reads another file out of git through a version id', async () => {
    const { app, root } = await repo();
    await app.write('secret.txt', 'token');
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'secret');
    const sha = git(root, 'rev-parse', 'HEAD').trim();
    expect(await version(app, 'docs/a.md', `git:${sha}:secret.txt`)).toBeNull();
    expect(await version(app, 'docs/a.md', 'snap:../../docs/a.md')).toBeNull();
  });

  it('works outside a git repo, with snapshots only', async () => {
    const app = await make({ 'a.md': '# A\n' });
    await app.open('a.md');
    expect((await versions(app, 'a.md')).map((v) => v.kind)).toEqual(['snapshot']);
  });

  it('treats a doc path as a literal file, never a git pattern', async () => {
    const { app, root } = await repo();
    await app.write('.env', 'TOKEN=1');
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'env');
    for (const path of [':(exclude)nothing.md', '*.md']) {
      const found = await app.get(`history?doc=${encodeURIComponent(path)}`);
      expect((found.versions ?? []).filter((v: Version) => v.kind === 'git')).toEqual([]);
    }
  });

  it('reads versions when the studio is rooted in a subfolder, and paths with quotes', async () => {
    const top = await folder();
    // Windows has no names with a quote. Git writes this one, and the accent, in a way of its own.
    const name = process.platform === 'win32' ? 'nötes v2.md' : 'nötes "v2".md';
    await write(top, { [`site/${name}`]: '# V2\n' });
    git(top, 'init', '-q');
    git(top, 'add', '.');
    git(top, 'commit', '-q', '-m', 'Add notes');
    const app = await App.start(join(top, 'site'));
    const [commit] = (await versions(app, name)).filter((v) => v.kind === 'git');
    expect(commit?.id.endsWith(`:site/${name}`)).toBe(true);
    expect(await version(app, name, commit!.id)).toBe('# V2\n');
  });

  it('refuses to restore a doc in conflict, and keeps the review state in the frontmatter', async () => {
    const { app, root } = await repo();
    await app.write('docs/b.md', '---\nstatus: draft\n---\n\n# B\n');
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'Add b');
    const doc = await app.open('docs/b.md');
    await app.tools.setReviewState({ path: 'docs/b.md', state: 'approved' });
    const [commit] = (await versions(app, 'docs/b.md')).filter((v) => v.kind === 'git');
    await restore(app, 'docs/b.md', commit!.id);
    expect(await app.read('docs/b.md')).toContain('status: approved');
    await app.write('docs/b.md', '<<<<<<< a\nOne\n=======\nTwo\n>>>>>>> b\n');
    await until('the conflict', () => doc.meta.get('conflict') === true);
    const refused = await restore(app, 'docs/b.md', commit!.id);
    expect(refused.ok && (await refused.json()).restored).toBe(false);
  });
});
