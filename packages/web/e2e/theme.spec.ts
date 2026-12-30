import type { Page } from '@playwright/test';
import { expect, openDoc, test } from './fixtures';
import { openView } from './menus-helpers';

const bg = (page: Page) =>
  page.locator('.dc-prose').evaluate((el) => {
    // The page colour behind the text: the first ancestor with a solid background.
    for (let e: Element | null = el; e; e = e.parentElement) {
      const c = getComputedStyle(e).backgroundColor;
      if (c && c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') return c;
    }
    return '';
  });
const isDark = (rgb: string) => {
  const [r, g, b] = (rgb.match(/\d+/g) ?? []).map(Number);
  return (r! + g! + b!) / 3 < 100;
};
const chooseTheme = async (page: Page, name: string) => {
  await (await openView(page, 'Theme')).getByRole('menuitemcheckbox', { name }).click();
};

test('the page follows the system theme, live (E19)', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await openDoc(page, '# Theme\n\nText.\n');
  expect(isDark(await bg(page))).toBe(false);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(async () => isDark(await bg(page))).toBe(true);
  await expect(page.locator('html')).not.toHaveAttribute('data-theme', /.*/);
});

test('a chosen theme overrides the system and is kept after a reload', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  const path = await openDoc(page, '# Theme\n\nText.\n');
  await chooseTheme(page, 'Light');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect.poll(async () => isDark(await bg(page))).toBe(false);

  await page.goto(`/?doc=${encodeURIComponent(path)}`);
  await expect(page.locator('.dc-prose')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(isDark(await bg(page))).toBe(false);

  // Back to following the system.
  await chooseTheme(page, 'As the system');
  await expect(page.locator('html')).not.toHaveAttribute('data-theme', /.*/);
  await expect.poll(async () => isDark(await bg(page))).toBe(true);
  await page.reload();
  await expect(page.locator('.dc-prose')).toBeVisible();
  await expect(page.locator('html')).not.toHaveAttribute('data-theme', /.*/);
});
