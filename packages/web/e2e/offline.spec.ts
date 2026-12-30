import { expect, expectMarkdown, openDoc, runCommand, test } from './fixtures';

const OFFLINE = 'The canvas has stopped. Your document stays here, and is saved once it is back.';
const BACK = 'Back online. Your changes are saved.';

test('keeps the text when the studio stops, says so, and resyncs on return', async ({ page }) => {
  const path = await openDoc(page, '# Notes\n\nKept line.\n');
  const doc = encodeURIComponent(path);
  await page.request.post(`/__dev/pause?doc=${doc}&paused=1`);
  await expect(page.getByText(OFFLINE)).toBeVisible();
  await expect(page.locator('.dc-connection')).toHaveAttribute('data-status', 'offline');

  // The page stays editable while the studio is away.
  await page.getByText('Kept line.').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Typed offline.');
  await expect(page.getByText('Kept line. Typed offline.')).toBeVisible();
  await expect(page.locator('.dc-connection')).toHaveText('Offline, edits kept here');

  await page.request.post(`/__dev/pause?doc=${doc}&paused=0`);
  await expect(page.getByText(BACK)).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(OFFLINE)).toHaveCount(0);
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('# Notes\n\nKept line. Typed offline.\n'),
  );
  // The note goes again on its own.
  await expect(page.getByText(BACK)).toHaveCount(0, { timeout: 8000 });
});

test('a studio restart reconnects without losing anything', async ({ page }) => {
  const path = await openDoc(page, 'Before restart.\n');
  await page.request.post(`/__dev/drop?doc=${encodeURIComponent(path)}`);
  await page.getByText('Before restart.').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' After.');
  await expectMarkdown(page, path, (md) => expect(md).toBe('Before restart. After.\n'));
  await expect(page.locator('.dc-connection')).toHaveAttribute('data-status', 'connected');
});

test('asks before closing the tab while edits have not synced', async ({ page }) => {
  const path = await openDoc(page, 'Unsynced.\n');
  await page.request.post(`/__dev/pause?doc=${encodeURIComponent(path)}&paused=1`);
  await expect(page.getByText(OFFLINE)).toBeVisible();
  await page.getByText('Unsynced.').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' More.');
  const asked = page.waitForEvent('dialog');
  // Without a user gesture on the page Chromium skips the prompt, so close with runBeforeUnload.
  await page.close({ runBeforeUnload: true });
  const dialog = await asked;
  expect(dialog.type()).toBe('beforeunload');
  await dialog.dismiss();
});

test('a document opened while the canvas is stopped takes no words until it is there', async ({
  page,
}) => {
  const path = await openDoc(page, '# Plan\n\nFirst line.\n');
  const doc = encodeURIComponent(path);
  await page.request.post(`/__dev/pause?doc=${doc}&paused=1`);
  await page.route('**/api/doc/exists*', (route) => route.abort());
  await page.goto(`/?doc=${doc}`);
  await expect(
    page.getByText('The canvas has stopped. This document opens once it is back.'),
  ).toBeVisible();
  await expect(page.getByText('To start the canvas again, ask in Claude Code')).toBeVisible();
  await page.locator('.dc-prose').click({ force: true });
  await page.keyboard.type('Too early. ');
  await runCommand(page, 'block.divider');
  await page.request.post(`/__dev/pause?doc=${doc}&paused=0`);
  await expect(page.getByText('First line.')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText('To start the canvas again, ask in Claude Code')).toHaveCount(0);
  await page.getByText('First line.').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Then more.');
  await expectMarkdown(page, path, (md) => expect(md).toBe('# Plan\n\nFirst line. Then more.\n'));
});

test('leaving a document while the canvas is stopped keeps its words', async ({ page }) => {
  const path = await openDoc(page, 'Kept line.\n');
  const doc = encodeURIComponent(path);
  await page.request.post(`/__dev/pause?doc=${doc}&paused=1`);
  await expect(page.getByText(OFFLINE)).toBeVisible();
  // Nothing answers: a page load would show the browser's own error.
  await page.context().setOffline(true);
  await page.getByText('Kept line.').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' One.');
  await page.getByRole('link', { name: 'All files', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Documents' })).toBeVisible();
  const notice = page.getByText('has words that are not saved yet');
  await expect(notice).toBeVisible();
  const asked = page.waitForEvent('dialog');
  await page.close({ runBeforeUnload: true });
  await (await asked).dismiss();

  // Back in the document they are there, and it goes on.
  await page.getByRole('link', { name: path }).first().click();
  await page.getByText('Kept line. One.').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Two.');
  await page.goBack();
  await expect(notice).toBeVisible();

  // They are saved from the page of all documents too.
  await page.context().setOffline(false);
  await page.request.post(`/__dev/pause?doc=${doc}&paused=0`);
  await expectMarkdown(page, path, (md) => expect(md).toBe('Kept line. One. Two.\n'));
  await expect(notice).toHaveCount(0);
});
