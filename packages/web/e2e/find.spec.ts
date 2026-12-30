import { expect, expectMarkdown, openDoc, test } from './fixtures';

const doc = `# Cats and catalogs

The cat sat. A Cat ran. Concatenate the catalog.

\`\`\`
const cat = 1;
\`\`\`

Last cat here.
`;

const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

test('Mod-F opens the bar, counts matches and steps through them', async ({ page }) => {
  await openDoc(page, doc);
  await page.getByText('Last cat here.').click();
  await page.keyboard.press('Home');
  await page.keyboard.press(`${mod}+f`);
  const bar = page.getByRole('search', { name: 'Find and replace' });
  const input = bar.getByRole('textbox', { name: 'Find in document' });
  await expect(input).toBeFocused();
  await input.fill('cat');
  // Heading (2), paragraph (4), code block (1), last paragraph (1); case-insensitive by default.
  await expect(bar.getByText(/of 8$/)).toBeVisible();
  await expect(page.locator('.dc-find-match')).toHaveCount(8);
  await expect(page.locator('.dc-find-current')).toHaveCount(1);
  // The search starts from the cursor, which was in the last paragraph.
  await expect(bar.getByText('8 of 8')).toBeVisible();
  await input.press('Enter');
  await expect(bar.getByText('1 of 8')).toBeVisible();
  await input.press('Enter');
  await expect(bar.getByText('2 of 8')).toBeVisible();
  await input.press('Shift+Enter');
  await expect(bar.getByText('1 of 8')).toBeVisible();
  await page.keyboard.press(`${mod}+g`);
  await expect(bar.getByText('2 of 8')).toBeVisible();
  await page.keyboard.press(`${mod}+Shift+g`);
  await expect(bar.getByText('1 of 8')).toBeVisible();
  await bar.getByRole('button', { name: 'Next match' }).click();
  await expect(bar.getByText('2 of 8')).toBeVisible();
});

test('case and whole-word toggles narrow the matches; code blocks are searched', async ({
  page,
}) => {
  await openDoc(page, doc);
  await page.locator('.dc-prose').click();
  await page.keyboard.press(`${mod}+f`);
  const bar = page.getByRole('search', { name: 'Find and replace' });
  await bar.getByRole('textbox', { name: 'Find in document' }).fill('cat');
  await bar.getByRole('button', { name: 'Whole word' }).click();
  await expect(bar.getByRole('button', { name: 'Whole word' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  // cat, Cat, cat (code), cat (last): "Cats", "Concatenate", "catalog(s)" no longer match.
  await expect(bar.getByText(/of 4$/)).toBeVisible();
  await bar.getByRole('button', { name: 'Match case' }).click();
  await expect(bar.getByText(/of 3$/)).toBeVisible();
  await expect(page.locator('pre .dc-find-match')).toHaveCount(1);
  await bar.getByRole('textbox', { name: 'Find in document' }).fill('dog');
  await expect(bar.getByText('No results')).toBeVisible();
});

test('Escape closes the bar, clears the marks and returns focus to the page', async ({ page }) => {
  await openDoc(page, doc);
  await page.getByText('Last cat here.').click();
  await page.keyboard.press(`${mod}+f`);
  const bar = page.getByRole('search', { name: 'Find and replace' });
  await bar.getByRole('textbox', { name: 'Find in document' }).fill('sat');
  await expect(bar.getByText('1 of 1')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(bar).toHaveCount(0);
  await expect(page.locator('.dc-find-match')).toHaveCount(0);
  await expect(page.locator('.dc-prose')).toBeFocused();
  // The match is selected, so typing replaces it.
  await page.keyboard.type('stood');
  await expect(page.getByText('The cat stood.')).toBeVisible();
});

test('replace one, then replace all as a single undo step', async ({ page }) => {
  const path = await openDoc(page, 'one fish, two fish, red fish, blue fish\n');
  await page.locator('.dc-prose').click();
  await page.keyboard.press('Home');
  await page.keyboard.press(`${mod}+h`);
  const bar = page.getByRole('search', { name: 'Find and replace' });
  // With nothing to find yet, what to find comes first.
  await expect(bar.getByRole('textbox', { name: 'Find in document' })).toBeFocused();
  await page.keyboard.type('fish');
  await expect(bar.getByText('1 of 4')).toBeVisible();
  await bar.getByRole('textbox', { name: 'Replace with' }).fill('cat');
  await bar.getByRole('button', { name: 'Replace', exact: true }).click();
  await expect(bar.getByText('1 of 3')).toBeVisible();
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('one cat, two fish, red fish, blue fish\n'),
  );
  await bar.getByRole('button', { name: 'Replace all' }).click();
  await expect(bar.getByText('3 replaced')).toBeVisible();
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('one cat, two cat, red cat, blue cat\n'),
  );
  await page.keyboard.press('Escape');
  await expect(page.locator('.dc-prose')).toBeFocused();
  await page.keyboard.press(`${mod}+z`);
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('one cat, two fish, red fish, blue fish\n'),
  );
});

test('the replace toggle shows and hides the replace row', async ({ page }) => {
  await openDoc(page, doc);
  await page.locator('.dc-prose').click();
  await page.keyboard.press(`${mod}+f`);
  const bar = page.getByRole('search', { name: 'Find and replace' });
  await expect(bar.getByRole('textbox', { name: 'Replace with' })).toHaveCount(0);
  await bar.getByRole('button', { name: 'Show replace' }).click();
  await expect(bar.getByRole('textbox', { name: 'Replace with' })).toBeVisible();
  await bar.getByRole('button', { name: 'Hide replace' }).click();
  await expect(bar.getByRole('textbox', { name: 'Replace with' })).toHaveCount(0);
});

test('Replace all says how many it replaced', async ({ page }) => {
  await openDoc(page, 'One cat, two cat.\n');
  await page.getByText('One cat').click();
  await page.keyboard.press('Control+h');
  await page.getByRole('textbox', { name: 'Find in document' }).fill('cat');
  await page.getByRole('textbox', { name: /Replace/ }).fill('dog');
  await page.getByRole('button', { name: 'Replace all' }).click();
  await expect(page.locator('.dc-find-count')).toHaveText('2 replaced');
  await page.getByRole('textbox', { name: 'Find in document' }).fill('cow');
  await expect(page.locator('.dc-find-count')).toHaveText('No results');
});

test('a word found in commented text keeps its line, and has the color of what is found', async ({
  page,
}) => {
  await openDoc(page, 'Alpha beta gamma delta.\n');
  await page.getByText('Alpha beta').click();
  await page.keyboard.press('ControlOrMeta+Alt+m');
  await page.keyboard.type('Why these?');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.locator('.dc-prose .dc-comment').first()).toBeVisible();
  const height = () =>
    page
      .locator('.dc-prose .dc-comment')
      .evaluateAll((all) => all.map((e) => e.getBoundingClientRect().height));
  const [before] = await height();
  await page.keyboard.press('ControlOrMeta+f');
  await page.keyboard.type('beta');
  const found = page.locator('.dc-prose .dc-find-match');
  await expect(found).toHaveText('beta');
  for (const h of await height()) expect(Math.abs(h - before!)).toBeLessThan(1);
  const color = (of: ReturnType<typeof page.locator>) =>
    of.evaluate((e) => getComputedStyle(e).backgroundColor);
  expect(await color(found)).not.toBe(await color(page.locator('.dc-prose .dc-comment').first()));
});

test('Replace all says so also when the new words hold the old ones', async ({ page }) => {
  await openDoc(page, 'A para and a para.\n');
  await page.keyboard.press('ControlOrMeta+h');
  const bar = page.getByRole('search');
  await bar.getByRole('textbox').first().fill('para');
  await bar.getByRole('textbox').nth(1).fill('paragraph');
  await bar.getByRole('button', { name: 'Replace all' }).click();
  await expect(bar.locator('.dc-find-count')).toHaveText('2 replaced');
  await bar.getByRole('button', { name: 'Next' }).click();
  await expect(bar.locator('.dc-find-count')).toHaveText(/of 2/);
});

test('Tab goes from Find to Replace with, and back over the buttons', async ({ page }) => {
  await openDoc(page, 'one two one\n');
  await page.locator('.dc-prose').click();
  await page.keyboard.press('Control+h');
  await page.getByRole('textbox', { name: 'Find' }).fill('one');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('textbox', { name: 'Replace with' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('.dc-find button:focus')).toHaveCount(1);
});
