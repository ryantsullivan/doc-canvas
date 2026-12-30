import { expect, openDoc, runCommand, test } from './fixtures';

const long = (n: number) =>
  Array.from(
    { length: n },
    (_, i) => `Paragraph ${i + 1} of filler text that takes up some room on the page.`,
  ).join('\n\n');

const doc = `# Plan

${long(4)}

## Goals

${long(12)}

### A very long heading that keeps going well past the width of the outline rail

${long(12)}

## Risks

${long(12)}
`;

test.use({ viewport: { width: 1440, height: 900 } });

test('lists the headings, indented by level, and hides with fewer than two', async ({ page }) => {
  await openDoc(page, doc);
  const toc = page.getByRole('navigation', { name: 'Table of contents' });
  await expect(toc).toBeVisible();
  const items = toc.getByRole('button');
  await expect(items).toHaveText([
    'Plan',
    'Goals',
    'A very long heading that keeps going well past the width of the outline rail',
    'Risks',
  ]);
  const pad = async (i: number) =>
    parseFloat(await items.nth(i).evaluate((el) => getComputedStyle(el).paddingLeft));
  expect(await pad(1)).toBeGreaterThan(await pad(0));
  expect(await pad(2)).toBeGreaterThan(await pad(1));
  // Long headings are cut with an ellipsis instead of wrapping.
  const long = items.nth(2);
  expect(await long.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);

  await openDoc(page, '# Only one\n\nText.\n');
  await expect(page.getByRole('navigation', { name: 'Table of contents' })).toHaveCount(0);
});

test('click jumps to the heading, puts the cursor there and marks the section', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openDoc(page, doc);
  const toc = page.getByRole('navigation', { name: 'Table of contents' });
  await expect(toc.getByRole('button', { name: 'Plan' })).toHaveAttribute(
    'aria-current',
    'location',
  );
  await toc.getByRole('button', { name: 'Risks' }).click();
  const risks = page.locator('.dc-prose h2', { hasText: 'Risks' });
  await expect(risks).toBeInViewport();
  await expect(toc.getByRole('button', { name: 'Risks' })).toHaveAttribute(
    'aria-current',
    'location',
  );
  // The cursor is at the start of the heading: typing goes before its text.
  await page.keyboard.type('Top ');
  await expect(risks).toHaveText('Top Risks');
  await expect(toc.getByRole('button', { name: 'Top Risks' })).toBeVisible();
});

test('Enter on a heading in the outline moves there; scrolling updates the mark', async ({
  page,
}) => {
  await openDoc(page, doc);
  const toc = page.getByRole('navigation', { name: 'Table of contents' });
  await toc.getByRole('button', { name: 'Goals' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.dc-prose h2', { hasText: 'Goals' })).toBeInViewport();
  await expect(toc.getByRole('button', { name: 'Goals' })).toHaveAttribute(
    'aria-current',
    'location',
  );
  await page.evaluate(() => scrollTo(0, 0));
  await expect(toc.getByRole('button', { name: 'Plan' })).toHaveAttribute(
    'aria-current',
    'location',
  );
});

test('the command toggles the outline, and narrow windows show it behind a button', async ({
  page,
}) => {
  await openDoc(page, doc);
  const toc = page.getByRole('navigation', { name: 'Table of contents' });
  await expect(toc).toBeVisible();
  await runCommand(page, 'view.outline');
  await expect(toc).toHaveCount(0);
  await runCommand(page, 'view.outline');
  await expect(toc).toBeVisible();

  await page.setViewportSize({ width: 900, height: 800 });
  await expect(toc).toBeHidden();
  await page.getByRole('button', { name: 'Table of contents' }).click();
  const pop = page.getByRole('dialog', { name: 'Table of contents' });
  await pop.getByRole('button', { name: 'Risks' }).click();
  await expect(page.locator('.dc-prose h2', { hasText: 'Risks' })).toBeInViewport();
  await expect(pop).toHaveCount(0);
});

test('in a page that fits the window, the section with the cursor is the marked one', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1500, height: 900 });
  await openDoc(page, '# Plan\n\nTop.\n\n## Cost\n\nMoney.\n\n## Dates\n\nMay.\n');
  const current = page
    .locator('.dc-outline [aria-current], [aria-label="Table of contents"] [aria-current]')
    .first();
  await page.getByText('Money.').click();
  await expect(current).toHaveText('Cost');
  await page.getByText('May.').click();
  await expect(current).toHaveText('Dates');
});

test('the section in view is marked again when what is written elsewhere moves the headings', async ({
  page,
  context,
}) => {
  const path = await openDoc(page, '# Plan\n\nIt.\n\n## Cost\n\nMoney.\n\n## Dates\n\nMay.\n');
  const current = page.locator('.dc-outline-item[aria-current]');
  await page.getByText('May.').click();
  await expect(current).toHaveText('Dates');
  const other = await context.newPage();
  await other.goto(`/?doc=${encodeURIComponent(path)}`);
  await other.getByText('It.').click();
  await other.keyboard.press('End');
  await page.bringToFront();
  await page.waitForTimeout(300);
  await other.keyboard.insertText(' More of it.'.repeat(700));
  await expect(page.getByText('More of it.')).toHaveCount(1);
  expect(await page.evaluate(() => scrollY)).toBe(0);
  await expect(current).toHaveText('Plan');
});

test('a link to a heading opens the doc there, and the address forgets it', async ({ page }) => {
  const path = await openDoc(page, doc);
  await page.goto(`/?doc=${encodeURIComponent(path)}&at=risks`);
  const heading = page.getByRole('heading', { name: 'Risks' });
  await expect(heading).toBeInViewport();
  await expect(page.getByRole('heading', { name: 'Goals' })).not.toBeInViewport();
  expect(page.url()).not.toContain('at=');
});

test('a link to a block that shows more than words opens with all of it in view', async ({
  page,
}) => {
  const chart = ':::chart{type=bar}\n```csv\nmonth,rides\nMay,12\nJune,15\n```\n:::\n';
  const text = `# Plan\n\n${long(40)}\n\n${chart}`;
  const path = await openDoc(page, text);
  await page.goto(`/?doc=${encodeURIComponent(path)}&at=~0`);
  const block = page.locator('.ProseMirror-selectednode');
  await expect(block.locator('svg').first()).toBeVisible();
  await expect(block).toBeInViewport({ ratio: 0.99 });
  // From here the person moves on their own.
  await page.mouse.move(600, 300);
  await page.mouse.wheel(0, -3000);
  await expect(page.getByRole('heading', { name: 'Plan' })).toBeInViewport();
});
