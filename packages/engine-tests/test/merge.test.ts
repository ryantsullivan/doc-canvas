import { rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { App, folder, git, until, write } from './app.js';

// Four writers work on one doc at once and none of
// them loses another's edit: the person typing in the browser, Claude through the MCP tools, an
// editor saving the file, and a git pull that brings a teammate's commit.

/** Write and rename, as editors and git do. */
async function editorSave(path: string, text: string) {
  await writeFile(`${path}.editor.tmp`, text);
  await rename(`${path}.editor.tmp`, path);
}

const START = [
  '# Plan',
  '',
  'Alpha is first.',
  '',
  'Bravo is second.',
  '',
  'Charlie is third.',
  '',
  'Delta is fourth.',
  '',
].join('\n');

async function setup() {
  const base = await folder('merge');
  const root = join(base, 'mine');
  const theirs = join(base, 'theirs');
  git(base, 'init', '-q', '--bare', 'origin.git');
  git(base, 'init', '-q', root);
  git(root, 'remote', 'add', 'origin', join(base, 'origin.git'));
  await write(root, { 'plan.md': START });
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'Add the plan');
  git(root, 'push', '-q', 'origin', 'HEAD:main');
  git(base, 'clone', '-q', '--branch', 'main', join(base, 'origin.git'), theirs);
  const app = await App.start(root);
  return { app, root, theirs, page: await app.open('plan.md') };
}

describe('four writers, one live doc', () => {
  it('merges the browser, the MCP tools, an editor save and a git pull', async () => {
    const { app, root, theirs, page } = await setup();
    const file = join(root, 'plan.md');

    // The person types; before the save, Claude edits another paragraph and an editor saves
    // the file it read before either change.
    page.type('Alpha is first.', ' Typed in the browser.');
    await app.tools.setClaudeMode({ path: 'plan.md', mode: 'direct' });
    await app.tools.proposeEdit({
      path: 'plan.md',
      find: 'Bravo is second.',
      replace: 'Bravo is second, said Claude.',
      reason: '',
    });
    await editorSave(
      file,
      START.replace('Charlie is third.', 'Charlie is third, from the editor.'),
    );

    const merged = [
      'Alpha is first. Typed in the browser.',
      'Bravo is second, said Claude.',
      'Charlie is third, from the editor.',
    ];
    await until('the editor save to merge', () =>
      merged.every((m) => page.markdown('original').includes(m)),
    );
    await until('the merged doc to reach the file', async () => {
      const text = await app.read('plan.md');
      return merged.every((m) => text.includes(m));
    });

    // A teammate changes the last paragraph; the person commits and pulls with the studio on.
    await editorSave(
      join(theirs, 'plan.md'),
      START.replace('Delta is fourth.', 'Delta is fourth, from a teammate.'),
    );
    git(theirs, 'commit', '-q', '-am', 'Teammate edit');
    git(theirs, 'push', '-q', 'origin', 'HEAD:main');
    await page.flush();
    git(root, 'commit', '-q', '-am', 'My edits');
    git(root, 'pull', '-q', '--no-rebase', '--no-edit', 'origin', 'main');

    const all = [...merged, 'Delta is fourth, from a teammate.'];
    await until('the pull to reach the browser', () =>
      all.every((m) => page.markdown().includes(m)),
    );

    // The person keeps typing after the pull, and the file ends with every writer's change.
    page.type('Delta is fourth, from a teammate.', ' And more typing.');
    const expected = [
      '# Plan',
      '',
      'Alpha is first. Typed in the browser.',
      '',
      'Bravo is second, said Claude.',
      '',
      'Charlie is third, from the editor.',
      '',
      'Delta is fourth, from a teammate. And more typing.',
      '',
    ].join('\n');
    await until('the last edit to be saved', async () => (await app.read('plan.md')) === expected);
    expect(page.markdown('original')).toBe(expected);
    // Nothing was turned into a "changed on disk" suggestion: the edits did not collide.
    expect(page.markdown('accepted')).toBe(expected);
    expect(git(root, 'status', '--porcelain')).toBe(' M plan.md\n');
  });

  it('keeps both sides when the browser and the disk change the same paragraph', async () => {
    const { root, page } = await setup();
    page.type('Alpha is first.', ' Typed in the browser.');
    await editorSave(join(root, 'plan.md'), START.replace('Alpha is first.', 'Alpha comes first.'));
    // The person's words stay; the disk's version arrives as a suggestion to review.
    await until('the collision to show', () =>
      page.markdown('accepted').includes('Alpha comes first.'),
    );
    expect(page.markdown('original')).toContain('Alpha is first. Typed in the browser.');
  });
});
