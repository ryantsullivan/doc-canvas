import type { Page } from '@playwright/test';
import { expect, test, type Studio } from './studio';

const card = (page: Page, title: string) =>
  page.locator('.dc-file').filter({ has: page.getByText(title, { exact: true }) });

/** Opens the home page the way a person gets there, from a doc that Claude opened. */
async function openHome(page: Page, studio: Studio, path: string) {
  const { summary } = await studio.call('open_doc', { path });
  await page.goto(String(summary.url));
  await expect(page.locator('.dc-prose h1')).toBeVisible();
  // The list that stands in for the page of all files where that cannot be reached.
  await page.route('**/api/home/where', (route) => route.abort());
  await page.goto(`${new URL(page.url()).origin}/k/doc/`);
  await expect(page.getByRole('heading', { name: 'Documents' })).toBeVisible();
}

test('home renames, duplicates, deletes and brings back a doc on disk', async ({
  page,
  studio,
}) => {
  await studio.write('docs/here.md', '# Here\n');
  await studio.write('docs/trip.md', '---\nowner: Sam\n---\n\n# Trip\n\nBy the *sea*.\n');
  await studio.call('comment', { path: 'docs/trip.md', find: 'sea', body: 'Which one?' });
  await openHome(page, studio, 'docs/here.md');
  await expect(card(page, 'Trip')).toContainText('4 words');

  await card(page, 'Trip').getByRole('link').focus();
  await page.keyboard.press('F2');
  await page.getByRole('textbox', { name: 'Title of the document' }).fill('Long trip');
  await page.keyboard.press('Enter');
  await expect(card(page, 'Long trip')).toBeVisible();
  await expect
    .poll(() => studio.file('docs/trip.md'))
    .toBe('---\nowner: Sam\n---\n\n# Long trip\n\nBy the *sea*.\n');

  await card(page, 'Long trip').hover();
  await page.getByRole('button', { name: 'More for Long trip', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Duplicate' }).click();
  await expect(card(page, 'Long trip copy')).toBeVisible();
  await expect
    .poll(() => studio.file('docs/trip-copy.md'))
    .toBe('---\nowner: Sam\n---\n\n# Long trip copy\n\nBy the *sea*.\n');

  await card(page, 'Long trip').getByRole('link').focus();
  await page.keyboard.press('Delete');
  await expect(card(page, 'Long trip')).toHaveCount(0);
  await expect(studio.file('docs/trip.md')).rejects.toThrow('ENOENT');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(card(page, 'Long trip')).toBeVisible();
  expect(await studio.file('docs/trip.md')).toContain('# Long trip\n');
  // Its comment came back with it, still on its words.
  await card(page, 'Long trip').getByRole('link').click();
  await expect(page.locator('.dc-prose span[data-comment]')).toHaveText('sea');
  await expect(page.getByText('Which one?')).toBeVisible();
});

test('a doc started from home takes a template, and its file has the title', async ({
  page,
  studio,
}) => {
  await studio.write('docs/here.md', '# Here\n');
  await openHome(page, studio, 'docs/here.md');
  await page.getByRole('textbox', { name: 'Title of a new document' }).fill('Spring fair');
  await page.keyboard.press('Enter');
  await expect(page.locator('.dc-prose h1')).toHaveText('Spring fair');
  await page.getByRole('button', { name: 'Memo' }).click();
  await expect(page.locator('.dc-prose h2').first()).toBeVisible();
  const path = new URL(page.url()).searchParams.get('doc')!;
  await expect.poll(() => studio.file(path)).toMatch(/^# Spring fair\n[\s\S]*\n## /m);
});
