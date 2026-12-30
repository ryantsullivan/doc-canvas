import { rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test, type Studio } from './studio';

// A page outlives its session: the next one serves it.

async function open(page: Page, { call }: Pick<Studio, 'call'>) {
  const { summary } = await call('open_doc', { path: 'docs/a.md' });
  await page.goto(String(summary.url));
  await expect(page.getByText('One two.')).toBeVisible();
}

async function type(page: Page, words: string) {
  await page.getByText('One two.').click();
  await page.keyboard.press('End');
  await page.keyboard.type(words);
}

const connection = (page: Page) => page.locator('.dc-connection');

test('a page moves to the other session when its own ends', async ({ page, studio }) => {
  await studio.write('docs/a.md', '# A\n\nOne two.\n');
  await open(page, studio);
  const other = await studio.another();
  await other.call('open_doc', { path: 'docs/a.md' });
  await type(page, ' Three.');
  await expect.poll(() => studio.file('docs/a.md')).toContain('Three.');
  await studio.end();
  await expect(connection(page)).toHaveAttribute('data-status', 'offline');
  // Still in the text, with no click: also when the other session takes over between two keys.
  await page.keyboard.type(' And these words go on for as long as that takes.', { delay: 80 });
  await expect(connection(page)).toHaveAttribute('data-status', 'connected');
  await page.keyboard.type(' End.');
  await expect
    .poll(() => studio.file('docs/a.md'))
    .toBe('# A\n\nOne two. Three. And these words go on for as long as that takes. End.\n');
  await expect(page.locator('.dc-prose h1')).toHaveCount(1);
  const { text } = await other.call('read_doc', { path: 'docs/a.md', range: 'all' });
  expect(text).toContain('End.');
});

test('a page left open goes on in the next session', async ({ page, studio }) => {
  await studio.write('docs/a.md', '# A\n\nOne two.\n\nLast.\n');
  await open(page, studio);
  await studio.end();
  await expect(connection(page)).toHaveAttribute('data-status', 'offline');
  await type(page, ' Typed with no session.');
  await studio.write('docs/a.md', '# A\n\nOne two.\n\nLast, from a pull.\n');
  const next = await studio.another();
  await next.call('open_doc', { path: 'docs/a.md' });
  await expect(connection(page)).toHaveAttribute('data-status', 'connected', { timeout: 15_000 });
  await expect
    .poll(() => studio.file('docs/a.md'))
    .toBe('# A\n\nOne two. Typed with no session.\n\nLast, from a pull.\n');
  await expect(page.getByText('Last, from a pull.')).toBeVisible();
});

test('undo and redo go on in the next session, also for what was done in between', async ({
  page,
  studio,
}) => {
  await studio.write('docs/a.md', '# A\n\nOne two.\n\nLast.\n');
  await open(page, studio);
  await type(page, ' Three.');
  await expect.poll(() => studio.file('docs/a.md')).toContain('Three.');
  let session: Pick<Studio, 'call' | 'end'> = studio;
  const restart = async () => {
    await session.end();
    await expect(connection(page)).toHaveAttribute('data-status', 'offline');
    return async () => {
      session = await studio.another();
      await session.call('open_doc', { path: 'docs/a.md' });
      await expect(connection(page)).toHaveAttribute('data-status', 'connected', {
        timeout: 15_000,
      });
    };
  };
  const start = await restart();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Delete');
  await start();
  await expect.poll(() => studio.file('docs/a.md')).not.toContain('Last.');

  await page.keyboard.press('ControlOrMeta+z');
  const whole = '# A\n\nOne two. Three.\n\nLast.\n';
  await expect.poll(() => studio.file('docs/a.md')).toBe(whole);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => studio.file('docs/a.md')).toBe('# A\n\nOne two.\n\nLast.\n');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(() => studio.file('docs/a.md')).toBe(whole);
  // And once more, over another session.
  await (
    await restart()
  )();
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => studio.file('docs/a.md')).toBe('# A\n\nOne two.\n\nLast.\n');
  // What Claude changed since then stays.
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(() => studio.file('docs/a.md')).toBe(whole);
  await session.call('propose_edit', {
    path: 'docs/a.md',
    find: 'Last.',
    replace: 'The end.',
    reason: '',
    mode: 'direct',
  });
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => studio.file('docs/a.md')).toBe('# A\n\nOne two.\n\nThe end.\n');
});

test('words written while the file is not UTF-8 stay until another session can save them', async ({
  page,
  studio,
}) => {
  const old = '# Café\n\nOne two.\n';
  await studio.write('docs/a.md', old);
  await open(page, studio);
  await writeFile(join(studio.root, 'docs/a.md'), Buffer.from(old, 'latin1'));
  await expect(connection(page)).toHaveText('Not saved');
  await type(page, ' Typed.');
  // Longer than a save takes.
  await page.waitForTimeout(4000);
  await studio.end();
  await expect(connection(page)).toHaveAttribute('data-status', 'offline');
  const next = await studio.another();
  await expect(page.getByText('The canvas cannot open this file again.')).toBeVisible({
    timeout: 15_000,
  });
  await studio.write('docs/a.md', old);
  await next.call('open_doc', { path: 'docs/a.md' });
  await expect
    .poll(() => studio.file('docs/a.md'), { timeout: 15_000 })
    .toContain('One two. Typed.');
  await expect(connection(page)).toHaveText('Saved');
});

test('words written while the file is gone stay until another session finds it again', async ({
  page,
  studio,
}) => {
  const old = '# Plan\n\nOne two.\n';
  await studio.write('docs/a.md', old);
  await open(page, studio);
  await rename(join(studio.root, 'docs/a.md'), join(studio.root, 'docs/b.md'));
  await expect(connection(page)).toHaveText('Not saved');
  await type(page, ' Typed.');
  // Longer than a save takes.
  await page.waitForTimeout(4000);
  await studio.write('docs/a.md', old);
  await studio.end();
  await expect(connection(page)).toHaveAttribute('data-status', 'offline');
  const next = await studio.another();
  await next.call('open_doc', { path: 'docs/a.md' });
  await expect
    .poll(() => studio.file('docs/a.md'), { timeout: 15_000 })
    .toContain('One two. Typed.');
  await expect(connection(page)).toHaveText('Saved');
});

test('a connection that breaks before the whole document came leaves nothing behind', async ({
  page,
  studio,
}) => {
  await studio.write('docs/a.md', '');
  const { summary } = await studio.call('open_doc', { path: 'docs/a.md' });
  const lives: (string | null)[] = [];
  await page.routeWebSocket(/\/ws/, (socket) => {
    const server = socket.connectToServer();
    lives.push(new URL(socket.url()).searchParams.get('life'));
    if (lives.length > 1) return;
    let changed: Promise<unknown> | undefined;
    server.onMessage((message) => {
      const [kind, step] = message as Buffer;
      // The answer with the whole document, which is held back.
      if (kind === 0 && step === 1) {
        changed = studio.write('docs/a.md', 'Three.\n');
        return;
      }
      socket.send(message);
      // The change alone, without what it was made to.
      if (kind === 0 && step === 2 && changed) void studio.end().then(() => socket.close());
    });
  });
  await page.goto(String(summary.url));
  await expect(connection(page)).toHaveAttribute('data-status', 'offline', { timeout: 15_000 });
  const next = await studio.another();
  await next.call('open_doc', { path: 'docs/a.md' });
  await expect(connection(page)).toHaveAttribute('data-status', 'connected', { timeout: 15_000 });
  await expect(page.getByText('Three.')).toHaveCount(1);
  expect(await studio.file('docs/a.md')).toBe('Three.\n');
  // The piece is refused before it is merged, and the page asks again with nothing.
  expect(lives.at(-2)).toBe('unfinished');
  expect(lives.at(-1)).toBe(null);
});
