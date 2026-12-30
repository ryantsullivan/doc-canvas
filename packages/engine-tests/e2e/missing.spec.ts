import { existsSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from './studio';

test('a link to a doc that is gone says so, and offers a way on', async ({ page, studio }) => {
  await studio.write('docs/here.md', '# Here\n\nText.\n');
  const { summary } = await studio.call('open_doc', { path: 'docs/here.md' });
  await page.goto(String(summary.url));
  await expect(page.getByRole('heading', { name: 'Here' })).toBeVisible();
  await page.goto(`${new URL(page.url()).origin}/k/doc/?doc=docs%2Fgone.md`);
  await expect(page.getByRole('heading', { name: 'This document is not here' })).toBeVisible();
  // Nothing on the page takes words it could not keep.
  await expect(page.locator('.dc-prose')).toHaveCount(0);
  await page.getByRole('button', { name: 'All files' }).click();
  await expect(page.getByRole('link', { name: /Here/ }).first()).toBeVisible();
  // There is one such page: the shared one, where the program has it.
  await expect(page).toHaveURL(/\/k\/home\//);
});

test('a new doc keeps the title exactly as typed', async ({ page, studio }) => {
  await studio.write('docs/here.md', '# Here\n');
  const { summary } = await studio.call('open_doc', { path: 'docs/here.md' });
  await page.goto(String(summary.url));
  await expect(page.getByRole('heading', { name: 'Here' })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Alt+n');
  const dialog = page.getByRole('dialog', { name: 'New document' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Été 日本: *big* <b>plans</b>');
  await expect(dialog.getByRole('textbox', { name: 'Saved as' })).toHaveValue(
    'docs/ete-日本-big-b-plans-b.md',
  );
  await dialog.getByRole('button', { name: 'Create without a draft' }).click();
  await expect(page.locator('.dc-prose h1')).toHaveText('Été 日本: *big* <b>plans</b>');
});

test('a missing doc made from its own page opens there', async ({ page, studio }) => {
  await studio.write('here.md', '# Here\n');
  const { summary } = await studio.call('open_doc', { path: 'here.md' });
  await page.goto(String(summary.url));
  await expect(page.getByRole('heading', { name: 'Here' })).toBeVisible();
  await page.goto(`${new URL(page.url()).origin}/k/doc/?doc=gone.md`);
  await page.getByRole('button', { name: 'New document' }).click();
  const dialog = page.getByRole('dialog', { name: 'New document' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Gone');
  await dialog.getByRole('button', { name: 'Create without a draft' }).click();
  await expect(page.locator('.dc-prose h1')).toHaveText('Gone');
});

test('a doc in a hidden folder is not called missing', async ({ page, studio }) => {
  await studio.write('.notes/plan.md', '# Hidden plan\n');
  const { summary } = await studio.call('open_doc', { path: '.notes/plan.md' });
  // The first connection fails, as it does while the studio starts again.
  let refused = 0;
  await page.routeWebSocket(/\/ws/, (ws) => {
    if (refused++) ws.connectToServer();
    else void ws.close({ code: 1011 });
  });
  await page.goto(String(summary.url));
  await expect(page.locator('.dc-prose h1')).toHaveText('Hidden plan');
  const ask = (doc: string) =>
    page.evaluate(
      (d) => fetch(`/api/doc/exists?doc=${encodeURIComponent(d)}`).then((r) => r.json()),
      doc,
    );
  expect(await ask('.notes/plan.md')).toEqual({ exists: true });
  expect(await ask('./.notes/plan.md')).toEqual({ exists: true });
  expect(await ask('.notes/other.md')).toEqual({ exists: false });
  expect(await ask('../outside.md')).toEqual({ exists: false });
});

test('a doc whose file is deleted while it is open says so, and is saved again on request', async ({
  page,
  studio,
}) => {
  await studio.write('docs/trip.md', '# Trip\n\nPack light.\n');
  const { summary } = await studio.call('open_doc', { path: 'docs/trip.md' });
  await page.goto(String(summary.url));
  await page.getByText('Pack light.').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' And early.');
  await expect.poll(() => studio.file('docs/trip.md')).toContain('And early.');

  await rm(join(studio.root, 'docs/trip.md'));
  const banner = page.getByText('The file was moved or deleted outside the canvas.');
  await expect(banner).toBeVisible();
  await expect(page.locator('.dc-topbar').getByText('Not saved', { exact: true })).toBeVisible();
  // What is written stays on the page, does not bring the file back, and is still there after a reload.
  await page.keyboard.type(' With tea.');
  await page.waitForTimeout(1500);
  expect(existsSync(join(studio.root, 'docs/trip.md'))).toBe(false);
  await expect(
    studio.call('update_doc', {
      path: 'docs/trip.md',
      edits: [{ op: 'append', markdown: 'More.' }],
    }),
  ).rejects.toThrow();
  await page.getByRole('button', { name: 'Save it here again' }).click();
  await expect(banner).toBeHidden();
  await expect
    .poll(() => studio.file('docs/trip.md').catch(() => ''))
    .toBe('# Trip\n\nPack light. And early. With tea.\n');
  await page.keyboard.type(' Go.');
  await expect.poll(() => studio.file('docs/trip.md')).toContain('With tea. Go.');
});

test('a file that comes back by itself goes on being saved', async ({ page, studio }) => {
  await studio.write('docs/trip.md', '# Trip\n\nPack light.\n');
  const { summary } = await studio.call('open_doc', { path: 'docs/trip.md' });
  await page.goto(String(summary.url));
  await expect(page.getByText('Pack light.')).toBeVisible();
  await rm(join(studio.root, 'docs/trip.md'));
  const banner = page.getByText('The file was moved or deleted outside the canvas.');
  await expect(banner).toBeVisible();
  await studio.write('docs/trip.md', '# Trip\n\nPack a tent.\n');
  await expect(banner).toBeHidden();
  await expect(page.getByText('Pack a tent.')).toBeVisible();
});

test('a doc that is not UTF-8 is not opened, says why, and keeps its letters', async ({
  page,
  studio,
}) => {
  await studio.write('here.md', '# Here\n');
  const { summary } = await studio.call('open_doc', { path: 'here.md' });
  await page.goto(String(summary.url));
  await expect(page.getByRole('heading', { name: 'Here' })).toBeVisible();
  const old = join(studio.root, 'old.md');
  const latin = Buffer.from('# Café\n\nÀ bientôt, señor.\n', 'latin1');
  await writeFile(old, latin);
  await expect(studio.call('open_doc', { path: 'old.md' })).rejects.toThrow(
    'old.md is not saved as UTF-8 text',
  );
  await page.goto(`${new URL(page.url()).origin}/k/doc/?doc=old.md`);
  await expect(page.getByRole('heading', { name: 'This document cannot be opened' })).toBeVisible();
  await expect(page.getByText('It is not saved as UTF-8 text')).toBeVisible();
  await expect(page.locator('.dc-prose')).toHaveCount(0);
  expect(await readFile(old)).toEqual(latin);
});

test('a doc that stops being UTF-8 while it is open keeps its letters', async ({
  page,
  studio,
}) => {
  await studio.write('a.md', '# Café\n\nOther.\n');
  const { summary } = await studio.call('open_doc', { path: 'a.md' });
  await page.goto(String(summary.url));
  await expect(page.getByRole('heading', { name: 'Café' })).toBeVisible();
  const file = join(studio.root, 'a.md');
  const latin = Buffer.from('# Café, señor\n\nOther.\n', 'latin1');
  await writeFile(file, latin);
  const notice = page.getByText('is no longer UTF-8 text');
  await expect(notice).toBeVisible();
  await expect(page.locator('.dc-connection')).toHaveText('Not saved');
  await page.getByText('Other.').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Typed.');
  // Longer than a save takes.
  await page.waitForTimeout(1500);
  expect(await readFile(file)).toEqual(latin);
  // Claude hears of it, and nobody is told that something was saved.
  const { text } = await studio.call('read_doc', { path: 'a.md' });
  expect(text).toContain('is not UTF-8 text any more');
  await expect(
    studio.call('set_review_state', { path: 'a.md', state: 'in-review' }),
  ).rejects.toThrow('is not UTF-8 text any more');
  const restored = await page.evaluate(async () => {
    const { versions } = (await (await fetch('/api/doc/history?doc=a.md')).json()) as {
      versions: { id: string }[];
    };
    const body = JSON.stringify({ path: 'a.md', id: versions[0]!.id });
    return (await fetch('/api/doc/history/restore', { method: 'POST', body })).status;
  });
  expect(restored).toBe(409);

  await studio.write('a.md', '# Café, señor\n\nOther.\n');
  await expect(notice).toHaveCount(0);
  await expect.poll(() => studio.file('a.md')).toBe('# Café, señor\n\nOther. Typed.\n');
});
