import { barProblems } from '../../../vendor/canvas-design/plugin/bar-check.mjs';
import { expect, test } from './studio';

test('the bar sets how Claude’s changes land and where the document stands', async ({
  page,
  studio,
}) => {
  const path = 'docs/bar.md';
  await studio.write(path, '# Bar\n\nIn May.\n');
  const { summary } = await studio.call('open_doc', { path });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(String(summary.url));
  await page.getByRole('button', { name: /^AI/ }).click();
  await page.getByRole('menuitemradio', { name: /^Always suggest/ }).click();
  await page.getByRole('button', { name: 'More for the review' }).click();
  await page.getByRole('menuitemradio', { name: 'In review' }).click();
  await expect(page.locator('.dc-bar-state')).toHaveText('In review');

  await studio.call('propose_edit', {
    path,
    find: 'In May.',
    replace: 'In June.',
    reason: 'The date moved.',
  });
  // Beside the page they always show, so Review goes to the first of them.
  await page.getByRole('button', { name: 'Review 1: 1 suggestion' }).click();
  await page.keyboard.press('Control+Alt+Enter');
  await expect(page.getByRole('button', { name: 'Review', exact: true })).toBeVisible();
  await expect.poll(() => studio.file(path)).toContain('In June.');
});

test('every part of the bar stays within reach as the window narrows', async ({ page, studio }) => {
  const path = 'docs/narrow.md';
  await studio.write(
    path,
    '# A title that is long enough to need the room it is given\n\nWords.\n',
  );
  const { summary } = await studio.call('open_doc', { path });
  await page.goto(String(summary.url));
  for (const width of [1240, 900, 600, 390]) {
    await page.setViewportSize({ width, height: 800 });
    const over = () =>
      page.locator('.dc-topbar').evaluate((bar) => bar.scrollWidth - bar.clientWidth);
    await expect.poll(over, { message: `at ${width} pixels` }).toBe(0);
    await expect(page.getByRole('button', { name: /^AI/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Review/ })).toBeVisible();
  }
  await page.getByRole('button', { name: 'More', exact: true }).click();
  for (const name of ['Redo', 'Export', 'Theme', 'Command menu'])
    await expect(page.getByRole('menuitem', { name })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Review', exact: true }).click();
  await expect(page.getByText('No comments yet.')).toBeVisible();
});

test('the bar is the one that every canvas has', async ({ page, studio }) => {
  const path = 'docs/shared.md';
  await studio.write(path, '# Shared\n\nWords.\n');
  const { summary } = await studio.call('open_doc', { path });
  await page.goto(String(summary.url));
  expect(await barProblems(page, { own: ['Editing', 'Suggesting'] })).toEqual([]);
});
