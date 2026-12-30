import { expect, openDoc, test } from './fixtures';
import { claudePresence } from './claude-client';

test('shows the doc’s word count, character count and reading time', async ({ page }) => {
  await openDoc(page, '# Title\n\nOne two three four.\n');
  const counts = page.locator('.dc-status-counts');
  await expect(counts.locator('[data-count="words"]')).toHaveText('5 words');
  await expect(counts.locator('[data-count="characters"]')).toHaveText('24 characters');
  await expect(counts.locator('[data-count="reading"]')).toHaveText('1 min read');

  await page.getByText('One two three four.').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Five six.');
  await expect(counts.locator('[data-count="words"]')).toHaveText('7 words');
});

test('counts the selection when there is one', async ({ page }) => {
  await openDoc(page, '# Title\n\nAlpha beta gamma delta.\n');
  await page.getByText('Alpha beta gamma delta.').click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  const counts = page.locator('.dc-status-counts');
  await expect(counts).toContainText('Selection');
  await expect(counts.locator('[data-count="words"]')).toHaveText('1 word');
  await expect(counts.locator('[data-count="characters"]')).toHaveText('5 characters');
  await page.keyboard.press('End');
  await expect(counts).not.toContainText('Selection');
  await expect(counts.locator('[data-count="words"]')).toHaveText('5 words');
});

test('counts every table cell in a selection', async ({ page }) => {
  await openDoc(page, 'Text.\n\n| One | Two three |\n| --- | --- |\n| Four |  |\n');
  const cells = page.locator('.dc-prose :is(td, th)');
  await cells.nth(0).click();
  const to = (await cells.nth(3).boundingBox())!;
  const from = (await cells.nth(0).boundingBox())!;
  await page.mouse.move(from.x + 20, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + 20, to.y + to.height / 2, { steps: 6 });
  await page.mouse.up();
  const counts = page.locator('.dc-status-counts');
  await expect(counts).toContainText('Selection');
  await expect(counts.locator('[data-count="words"]')).toHaveText('4 words');
});

test('keeps the doc’s counts while an image is selected', async ({ page }) => {
  await openDoc(page, 'One two.\n\n![Gone](assets/none.png)\n');
  await page.locator('.dc-image').click();
  await expect(page.locator('.dc-image[data-selected]')).toBeVisible();
  // The counts follow a selection after a moment.
  await page.waitForTimeout(400);
  const counts = page.locator('.dc-status-counts');
  await expect(counts).not.toContainText('Selection');
  await expect(counts.locator('[data-count="words"]')).toHaveText('2 words');
});

test('a click toggles which counts show, and the choice is kept', async ({ page }) => {
  await openDoc(page, 'Some words here.\n');
  const counts = page.locator('.dc-status-counts');
  await expect(counts).toHaveAttribute('aria-pressed', 'true');
  await counts.click();
  await expect(counts).toHaveAttribute('aria-pressed', 'false');
  await expect(counts.locator('[data-count="characters"]')).toHaveCount(0);
  await expect(counts.locator('[data-count="words"]')).toHaveText('3 words');
  await page.reload();
  await expect(page.locator('.dc-status-counts [data-count="characters"]')).toHaveCount(0);
  await page.keyboard.press('Tab');
  await page.locator('.dc-status-counts').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.dc-status-counts [data-count="characters"]')).toBeVisible();
});

test('shows the connection state and Claude’s status line', async ({ page }) => {
  const path = await openDoc(page, '## Risks\n\nSome risk.\n');
  await expect(page.locator('.dc-connection')).toHaveText(/Saved/);
  await claudePresence(page, path, { status: 'Drafting Risks' });
  await expect(page.locator('.dc-statusbar')).toContainText('AI·Drafting Risks');
});

test('the bars come back when the person pauses, without the mouse', async ({ page }) => {
  await openDoc(page, '# One\n\nWords.\n\n## Two\n\nMore.\n');
  const shell = page.locator('.dc-shell');
  await page.getByText('Words.').click();
  await page.keyboard.type('More words');
  await expect(shell).toHaveAttribute('data-typing', 'true');
  await expect(shell).not.toHaveAttribute('data-typing', /.*/, { timeout: 3000 });
  // At once when the keyboard goes elsewhere.
  await page.keyboard.type('x');
  await page.keyboard.press('ControlOrMeta+f');
  await expect(shell).not.toHaveAttribute('data-typing', /.*/, { timeout: 800 });
});
