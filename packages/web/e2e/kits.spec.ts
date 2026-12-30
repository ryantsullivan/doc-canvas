import type { BrowserContext, Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { expect, openDoc, test } from './fixtures';
import { openView } from './menus-helpers';

/** Gives this test its own kit choice on the shared dev server. */
async function ownKits(context: BrowserContext, baseURL: string | undefined): Promise<void> {
  const owner = Math.random().toString(36).slice(2);
  await context.addCookies([{ name: 'dc-dev-kits', value: owner, url: baseURL! }]);
}

const accent = (page: Page) =>
  page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--color-accent').trim(),
  );

test('the View menu lists brand kits and applies the chosen one for the repo', async ({
  page,
  context,
  baseURL,
}) => {
  await ownKits(context, baseURL);
  await openDoc(page, '# Kits\n\nBrand kits restyle the canvas.\n');
  const neutralAccent = await accent(page);

  const menu = await openView(page, 'Kit');
  // Neutral first, then kits by label; the local kit is marked, and one with weak contrast says so.
  await expect(menu.getByRole('menuitemcheckbox')).toHaveText([
    'Neutral',
    'Dusk (some text may be hard to read)',
    'Harbor',
    'Sketch (local)',
  ]);
  await expect(menu.getByRole('menuitemcheckbox', { name: 'Neutral' })).toBeChecked();
  // A kit that failed to load is listed with the reason.
  await expect(menu.getByRole('menuitem', { name: /broken could not be loaded: / })).toBeDisabled();

  await menu.getByRole('menuitemcheckbox', { name: /^Harbor/ }).click();
  await expect(page.locator('html')).toHaveAttribute('data-kit', 'harbor');
  await expect.poll(() => accent(page)).toBe('#0b5d4b');
  await expect(page.locator('#dc-live')).toContainText('Harbor theme.');

  // The choice is saved for the repo: a new page opens with it.
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-kit', 'harbor');
  await expect.poll(() => accent(page)).toBe('#0b5d4b');

  // The canvas still passes axe (WCAG 2.2 AA) with the kit.
  const axe = await new AxeBuilder({ page })
    .include('.dc-shell')
    .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
    .analyze();
  expect(axe.violations).toEqual([]);

  // Back to neutral.
  await (await openView(page, 'Kit')).getByRole('menuitemcheckbox', { name: 'Neutral' }).click();
  await expect(page.locator('html')).not.toHaveAttribute('data-kit', /.*/);
  await expect.poll(() => accent(page)).toBe(neutralAccent);
  await page.reload();
  await expect(page.locator('html')).not.toHaveAttribute('data-kit', /.*/);
});
