import { expect, expectMarkdown, markdownOf, newDocDialog, openDoc, test } from './fixtures';

const unique = () => Math.random().toString(36).slice(2, 8);

test('a new doc has the name it was given, and the first words go below it', async ({ page }) => {
  await page.goto('/');
  await newDocDialog(page);
  const id = unique();
  await page.keyboard.type(`Garden Club budget ${id}`);
  await page.getByRole('button', { name: 'Create without a draft' }).click();
  await expect(page.locator('.dc-prose h1')).toHaveText(`Garden Club budget ${id}`);
  await expect(page.locator('.dc-prose')).toBeFocused();
  await page.keyboard.type('Seeds first.');
  await expectMarkdown(page, `garden-club-budget-${id}.md`, (md) =>
    expect(md).toBe(`# Garden Club budget ${id}\n\nSeeds first.\n`),
  );
  await expect(page).toHaveTitle(`Garden Club budget ${id} · doc-canvas`);
});

test('typing in a doc from a template replaces its first hint', async ({ page }) => {
  await page.goto('/');
  await newDocDialog(page);
  const dialog = page.getByRole('dialog', { name: 'New document' });
  const id = unique();
  await page.keyboard.type(`Trip ${id}`);
  await dialog.getByRole('radio', { name: /Project plan/ }).check();
  await dialog.getByRole('button', { name: 'Create without a draft' }).click();
  await expect(page.locator('.dc-prose h1')).toHaveText(`Trip ${id}`);
  await expect(page.locator('.dc-prose')).toBeFocused();
  await page.keyboard.type('Four days by the sea.');
  await expectMarkdown(page, `trip-${id}.md`, (md) => {
    expect(md).toContain('## Goal\n\nFour days by the sea.\n\n## Who is involved');
    expect(md).not.toContain('What will be true');
  });
});

test('typing in a new memo keeps the label of its first field', async ({ page }) => {
  await page.goto('/');
  await newDocDialog(page);
  const dialog = page.getByRole('dialog', { name: 'New document' });
  const id = unique();
  await page.keyboard.type(`Hours ${id}`);
  await dialog.getByRole('radio', { name: /Memo/ }).check();
  await dialog.getByRole('button', { name: 'Create without a draft' }).click();
  await expect(page.locator('.dc-prose h1')).toHaveText(`Hours ${id}`);
  await expect(page.locator('.dc-prose')).toBeFocused();
  await page.keyboard.type('Finance team');
  await expectMarkdown(page, `hours-${id}.md`, (md) =>
    expect(md).toContain('**To:** Finance team\n\n**From:** You'),
  );
});

test('an empty doc takes the first words without a click', async ({ page }) => {
  const path = await openDoc(page, '');
  await expect(page.locator('.dc-prose')).toBeFocused();
  await page.keyboard.type('Hello');
  await expectMarkdown(page, path, (md) => expect(md).toBe('Hello\n'));
});

test('a doc with content does not take the focus', async ({ page }) => {
  await openDoc(page, '# Here\n\nText.\n');
  await page.waitForTimeout(200);
  await expect(page.locator('.dc-prose')).not.toBeFocused();
});

test('the tab follows the first heading', async ({ page }) => {
  await openDoc(page, '# Plan\n\nText.\n');
  await expect(page).toHaveTitle('Plan · doc-canvas');
  await page.locator('.dc-prose h1').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' B');
  await expect(page).toHaveTitle('Plan B · doc-canvas');
});

test('text pasted from other editors keeps its bold, italic and struck words', async ({ page }) => {
  const path = await openDoc(page, '');
  await page.locator('.dc-prose').evaluate((el) => {
    const data = new DataTransfer();
    data.setData(
      'text/html',
      '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1">' +
        '<h1><span style="font-weight:700">Budget</span></h1>' +
        '<p><span style="font-weight:400">Plain, </span><span style="font-weight:700">bold</span>' +
        '<span style="font-style:italic;font-weight:400"> slanted</span>' +
        '<span style="text-decoration:line-through"> gone</span></p><br>' +
        '<ul><li><p><span style="font-weight:400">One</span></p></li></ul></b>',
    );
    data.setData('text/plain', 'Budget');
    el.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
    );
  });
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('# Budget\n\nPlain, **bold** *slanted* ~~gone~~\n\n- One\n'),
  );
});

for (const [typed, start, words] of [
  ['diagram', 'Draw a diagram after this, showing ', 'who opens the door'],
  ['drawn', 'Make a chart after this, from ', 'data/visits.csv'],
  ['ask', 'After this, write ', 'what it costs'],
] as const) {
  test(`/${typed} asks Claude at the cursor`, async ({ page }) => {
    const path = await openDoc(page, '# Evenings\n\nThe doors stay open late.\n');
    await page.locator('.dc-prose p').click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type(`/${typed}`);
    const name = {
      diagram: 'Diagram drawn by the AI',
      drawn: 'Chart drawn by the AI',
      ask: 'Ask AI to write here',
    }[typed];
    await page.getByRole('option', { name }).click();
    const box = page.getByRole('textbox', { name: 'Question for the AI' });
    await expect(box).toBeFocused();
    await expect(box).toHaveValue(start);
    await page.keyboard.type(words);
    await page.getByRole('button', { name: 'Ask AI' }).last().click();
    await expect(page.locator('.dc-comment').getByText(start + words)).toBeVisible();
    // The request hangs on the words before the cursor, and leaves nothing of the menu behind.
    await expect(page.locator('.dc-prose span[data-comment]')).toHaveText(
      'The doors stay open late.',
    );
    expect(await markdownOf(page, path)).not.toContain('/');
  });
}

test('a request below a block without words is on that block', async ({ page }) => {
  await openDoc(page, '# Setup\n\nRun these.\n\n```sh\nmake\n```\n\n```sh\nmake test\n```\n\nx\n');
  await page.locator('.dc-prose p').last().click();
  await page.keyboard.press('End');
  await page.keyboard.press('Backspace');
  await page.keyboard.type('/diagram');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('textbox', { name: 'Question for the AI' })).toHaveValue(
    'Draw a diagram after this, showing ',
  );
  await expect(page.locator('.dc-prose span[data-comment]')).toHaveCount(0);
  await expect(page.locator('.dc-thread .dc-quote, .dc-thread blockquote').first()).toContainText(
    'The code block: make test',
  );
  await expect(page.locator('.dc-block-commented')).toContainText('make test');
});

test('an empty page does not offer what needs words to hang on', async ({ page }) => {
  await openDoc(page, '');
  await expect(page.locator('.dc-prose')).toBeFocused();
  await page.keyboard.type('/diagram');
  await expect(page.getByText('No blocks match “diagram”.')).toBeVisible();
});

test('empty toggles, tasks and notes say what goes there', async ({ page }) => {
  await openDoc(page, 'Text.\n');
  const hint = (text: string) => page.locator(`.dc-prose [data-placeholder="${text}"]`);
  await page.locator('.dc-prose p').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/toggle');
  await page.keyboard.press('Enter');
  await expect(hint('Toggle title')).toBeVisible();
  await openDoc(page, '');
  await expect(page.locator('.dc-prose')).toBeFocused();
  await page.keyboard.type('/task');
  await page.keyboard.press('Enter');
  await expect(hint('To do')).toBeVisible();
});

test('the outline of a long doc follows the reader', async ({ page }) => {
  await openDoc(
    page,
    '# Long\n\n' +
      Array.from({ length: 70 }, (_, i) => `## Part ${i}\n\n${'Words. '.repeat(120)}\n`).join('\n'),
  );
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  await expect(page.locator('.dc-outline [aria-current]')).toBeInViewport({ ratio: 1 });
});

test('a short page fills the window and does not scroll', async ({ page }) => {
  await openDoc(page, 'Text.\n');
  for (const [width, height] of [
    [1440, 900],
    [500, 800],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollHeight - innerHeight))
      .toBe(0);
    const sheet = (await page.locator('.dc-prose').boundingBox())!;
    expect(height - (sheet.y + sheet.height)).toBeLessThan(110);
  }
});
