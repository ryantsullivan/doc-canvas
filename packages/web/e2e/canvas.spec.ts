import { expect, expectMarkdown, openDoc, test } from './fixtures';
import { openView } from './menus-helpers';

test('shows the doc from the studio and writes typing back to Markdown', async ({ page }) => {
  const path = await openDoc(page, '# Title\n\nFirst paragraph.\n');
  await expect(page.getByRole('heading', { level: 1, name: 'Title' })).toBeVisible();
  await page.getByText('First paragraph.').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' More text.');
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('# Title\n\nFirst paragraph. More text.\n'),
  );
});

test('two pages on one doc see each other’s edits', async ({ page, browser }) => {
  const path = await openDoc(page, 'Shared line.\n');
  const other = await browser.newPage();
  await other.goto(`/?doc=${encodeURIComponent(path)}`);
  await expect(other.getByText('Shared line.')).toBeVisible();
  await page.getByText('Shared line.').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Hello');
  await expect(other.getByText('Shared line. Hello')).toBeVisible();
  await other.close();
});

test('lists the workspace when no doc is named', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Documents' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Welcome to doc-canvas/ })).toBeVisible();
});

test('follows the system theme and lets the person choose one', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await openDoc(page, 'Theme test.\n');
  const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(await bg()).toBe('rgb(22, 22, 21)');
  await (await openView(page, 'Theme')).getByRole('menuitemcheckbox', { name: 'Light' }).click();
  expect(await bg()).toBe('rgb(247, 246, 243)');
  await page.reload();
  expect(await bg()).toBe('rgb(247, 246, 243)');
});

test('Wide page widens the text and is remembered', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await openDoc(page, 'Width test.\n');
  const width = () => page.locator('.dc-prose').evaluate((el) => el.getBoundingClientRect().width);
  const standard = await width();
  await (
    await openView(page, 'Page width')
  )
    .getByRole('menuitemcheckbox', { name: 'Wide' })
    .click();
  await expect.poll(width).toBeGreaterThan(standard + 100);
  await page.reload();
  await expect.poll(width).toBeGreaterThan(standard + 100);
});
