import { expect, expectMarkdown, openDoc, test } from './fixtures';
import type { Page } from '@playwright/test';

const run = (page: Page, id: string) =>
  page.evaluate((cmd) => window.__dcRunCommand?.(cmd) ?? false, id);

test.describe('code', () => {
  test('highlights, changes language from the picker and copies', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const path = await openDoc(page, '```js\nconst x = 1;\n```\n');
    const block = page.locator('.dc-code');
    await expect(block.locator('.hljs-keyword', { hasText: 'const' })).toBeVisible();
    await block.getByRole('button', { name: 'Code language: JavaScript' }).click();
    const search = page.getByRole('combobox', { name: 'Search languages' });
    await expect(search).toBeFocused();
    await search.fill('pyth');
    await page.keyboard.press('Enter');
    await expect(block.getByRole('button', { name: 'Code language: Python' })).toBeVisible();
    await expectMarkdown(page, path, (md) => expect(md).toBe('```python\nconst x = 1;\n```\n'));

    await block.hover();
    await block.getByRole('button', { name: 'Copy code' }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('const x = 1;');
  });

  test('the picker is reachable from the keyboard and keeps fence metadata', async ({ page }) => {
    const path = await openDoc(page, '```ts title="a.ts"\nlet a = 2;\n```\n');
    await page.locator('.dc-code code').click();
    await page.keyboard.press('Alt+F10');
    await expect(page.getByRole('button', { name: 'Code language: TypeScript' })).toBeFocused();
    await page.keyboard.press('Enter');
    await page.keyboard.type('rust');
    await page.keyboard.press('Enter');
    await expectMarkdown(page, path, (md) =>
      expect(md).toBe('```rust title="a.ts"\nlet a = 2;\n```\n'),
    );
  });
});

test('callout: shows its kind and switches it', async ({ page }) => {
  const path = await openDoc(page, '> [!NOTE]\n> Read this first.\n');
  const callout = page.getByRole('note', { name: 'Note' });
  await expect(callout).toContainText('Read this first.');
  await callout.getByRole('button', { name: 'Callout kind: Note' }).click();
  await page.getByRole('menuitemradio', { name: 'Warning' }).click();
  await expect(page.getByRole('note', { name: 'Warning' })).toBeVisible();
  await expectMarkdown(page, path, (md) => expect(md).toBe('> [!WARNING]\n> Read this first.\n'));
});

test('toggle: the disclosure button opens it and the open state is written back', async ({
  page,
}) => {
  const path = await openDoc(
    page,
    '<details>\n<summary>More</summary>\n\nHidden text.\n\n</details>\n',
  );
  await expect(page.getByText('Hidden text.')).toBeHidden();
  const button = page.getByRole('button', { name: 'Show the content' });
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await button.click();
  await expect(page.getByText('Hidden text.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Hide the content' })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  await expectMarkdown(page, path, (md) => expect(md).toContain('<details open>'));

  // From the keyboard: Mod-Enter in the summary closes it again.
  await page.getByText('More').click();
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.getByText('Hidden text.')).toBeHidden();
  await expectMarkdown(page, path, (md) => expect(md).toMatch(/^<details>\n<summary>More/));
});

test('footnote: numbered by the page, notes at the end, jump and insert', async ({ page }) => {
  const path = await openDoc(
    page,
    'First.[^z] Second.[^a]\n\n[^a]: Note on a.\n\nThird.\n\n[^z]: Note on z.\n',
  );
  const refs = page.locator('sup[data-footnote-ref]');
  await expect(refs).toHaveText(['1', '2']);
  await expect(page.getByRole('heading', { name: 'Notes' })).toBeVisible();

  // Notes are listed by number at the end of the page, after "Third.".
  const top = async (text: string) => (await page.getByText(text).boundingBox())!.y;
  expect(await top('Note on z.')).toBeGreaterThan(await top('Third.'));
  expect(await top('Note on a.')).toBeGreaterThan(await top('Note on z.'));

  // Click a reference to go to its note, and come back.
  await refs.first().locator('a').click();
  await page.keyboard.type('See: ');
  await expectMarkdown(page, path, (md) => expect(md).toContain('[^z]: See: Note on z.'));
  await page.getByRole('button', { name: 'Back to footnote 1 in the text' }).click();
  await page.keyboard.type('!');
  await expectMarkdown(page, path, (md) => expect(md).toContain('First.[^z]! Second.'));
  await page.keyboard.press('Backspace');

  // Insert a new footnote: the next free label, the cursor in its note.
  await page.getByText('Third.').click();
  await page.keyboard.press('End');
  expect(await run(page, 'insert.footnote')).toBe(true);
  await page.keyboard.type('A new note.');
  await expect(refs).toHaveText(['1', '2', '3']);
  await expectMarkdown(page, path, (md) => {
    expect(md).toContain('Third.[^1]');
    expect(md).toContain('[^1]: A new note.');
    expect(md).toContain('[^a]: Note on a.');
  });

  // `/` needs a space before it, which does not stay before the number.
  await page.getByText('Second.').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Fourth /footnote');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Its note.');
  await expectMarkdown(page, path, (md) => {
    expect(md).toContain(' Fourth[^2]');
    expect(md).toContain('[^2]: Its note.');
  });
});

test('math: renders with KaTeX, edits in a popover and shows errors calmly', async ({ page }) => {
  const path = await openDoc(page, 'Inline $a+b$ here.\n\n$$\nx^2\n$$\n');
  await expect(page.locator('.dc-math-inline .katex')).toBeVisible();
  await expect(page.locator('.dc-math-block .katex-display')).toBeVisible();

  await page.locator('.dc-math-block').click();
  const input = page.getByRole('textbox', { name: 'Formula (LaTeX)' });
  await expect(input).toBeFocused();
  // Ctrl+Alt+Enter accepts a suggestion, and leaves words that are not finished alone.
  await input.fill('y^2');
  await input.press('Control+Alt+Enter');
  await input.fill('y^3');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expectMarkdown(page, path, (md) => expect(md).toContain('$$\ny^3\n$$'));

  await page.locator('.dc-math-inline').click();
  const inline = page.getByRole('textbox', { name: 'Inline formula (LaTeX)' });
  await inline.fill('\\frac{1}{');
  await page.keyboard.press('Enter');
  await expect(page.locator('.dc-math-inline[data-error] .dc-math-source')).toHaveText(
    '\\frac{1}{',
  );
  await expectMarkdown(page, path, (md) => expect(md).toContain('Inline $\\frac{1}{$ here.'));

  // Escape leaves the formula as it was.
  await page.locator('.dc-math-block').click();
  await page.getByRole('textbox', { name: 'Formula (LaTeX)' }).fill('z');
  await page.keyboard.press('Escape');
  await expectMarkdown(page, path, (md) => expect(md).toContain('$$\ny^3\n$$'));

  // Insert a formula block from the command.
  await page.getByText('here.').click();
  expect(await run(page, 'insert.mathBlock')).toBe(true);
  await page.getByRole('textbox', { name: 'Formula (LaTeX)' }).fill('E = mc^2');
  await page.getByRole('button', { name: 'Done' }).click();
  await expectMarkdown(page, path, (md) => expect(md).toContain('$$\nE = mc^2\n$$'));
});

test('the rich blocks pass an accessibility check in both themes', async ({ page }) => {
  const { default: AxeBuilder } = await import('@axe-core/playwright');
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await openDoc(
      page,
      [
        '> [!TIP]\n> A tip.',
        '```ts\nconst a: number = 1; // one\n```',
        '| A | B |\n| :- | -: |\n| 1 | 2 |',
        'Math $a^2$ and a note.[^1]',
        '$$\nx^2\n$$',
        '- Plain\n- [ ] Task',
        '<details>\n<summary>More</summary>\n\nInside.\n\n</details>',
        '[^1]: The note.',
      ].join('\n\n') + '\n',
    );
    await expect(page.locator('.katex').first()).toBeVisible();
    const results = await new AxeBuilder({ page }).include('.dc-prose').analyze();
    expect(
      results.violations.map(
        (v) => `${scheme}: ${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
      ),
    ).toEqual([]);
  }
});

test('math: $$x$$ and $$$x$$$ typed in the page become formulas, single dollars stay text', async ({
  page,
}) => {
  const path = await openDoc(page, 'Start.\n');
  await page.getByText('Start.').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' It costs $5 and $10. Then $$x^2$$');
  await expect(page.locator('.dc-math-inline')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await page.keyboard.type('$$$a+b$$$');
  await expect(page.locator('.dc-math-block')).toHaveCount(1);
  await expectMarkdown(page, path, (md) => {
    expect(md).toContain('It costs \\$5 and \\$10.');
    expect(md).toContain('$x^2$');
    expect(md).toContain('a+b');
  });
});

test('HTML and comments in the file say what they are', async ({ page }) => {
  await openDoc(
    page,
    'Before.\n\n<!-- Ask Sam first -->\n\n<div align="center">Hi</div>\n\nAfter.\n',
  );
  const note = page.getByRole('figure', { name: 'Note in the file, kept as it is in the file' });
  await expect(note).toContainText('Ask Sam first');
  await expect(page.getByRole('figure', { name: /^HTML/ })).toContainText('<div align="center">');
});

test('typing while a block without words is selected does not replace it', async ({ page }) => {
  const path = await openDoc(page, 'Before.\n\n<div>Hi</div>\n\nAfter.\n');
  await page.getByRole('figure', { name: /^HTML/ }).click();
  await page.keyboard.type('New');
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('Before.\n\n<div>Hi</div>\n\nNew\n\nAfter.\n'),
  );
});

test('lists, quotes and tables in a right-to-left script start at the right', async ({ page }) => {
  await openDoc(
    page,
    '- שלום\n- עולם\n\n> ציטוט\n\n| שם | גיל |\n| --- | --- |\n| דן | 5 |\n\n1. One\n',
  );
  for (const tag of ['ul', 'blockquote', '.tableWrapper'])
    await expect(page.locator(`.dc-prose ${tag}`)).toHaveAttribute('dir', 'rtl');
  await expect(page.locator('.dc-prose ol')).not.toHaveAttribute('dir');
  const list = (await page.locator('.dc-prose ul').boundingBox())!;
  const words = (await page.locator('.dc-prose ul p').first().boundingBox())!;
  expect(list.x + list.width - (words.x + words.width)).toBeGreaterThan(12);
});

test('a new toggle is open, and Enter in its title goes on inside it', async ({ page }) => {
  const path = await openDoc(page, '');
  await page.locator('.dc-prose').click();
  await page.keyboard.type('/toggle');
  await expect(page.getByRole('option', { name: 'Toggle' })).toBeVisible();
  await page.keyboard.press('Enter');
  await page.keyboard.type('Details');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Inside.');
  await expect(page.getByText('Inside.')).toBeVisible();
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('<details open>\n<summary>Details</summary>\n\nInside.\n\n</details>\n'),
  );
  // An empty line at the end goes on below it.
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Below.');
  await expectMarkdown(page, path, (md) =>
    expect(md).toMatch(/Inside\.\n\n<\/details>\n\nBelow\./),
  );
});

test('Backspace under a nested list joins the words to the last ones in it', async ({ page }) => {
  const path = await openDoc(page, '- Beta\n  - Beta one\n- Gamma\n\nEnd\n');
  await page.getByText('Gamma').click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Backspace');
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('- Beta\n  - Beta one\n\n  Gamma\n\nEnd\n'),
  );
  await page.keyboard.press('Backspace');
  await page.keyboard.type(', ');
  await expectMarkdown(page, path, (md) => expect(md).toBe('- Beta\n  - Beta one, Gamma\n\nEnd\n'));
});

test('Down leaves a callout, a toggle or a table that ends the page', async ({ page }) => {
  for (const [block, words] of [
    ['> [!NOTE]\n> First.\n>\n> Last.\n', 'Last.'],
    ['| A   | B   |\n| --- | --- |\n| one | two |\n', 'one'],
  ] as const) {
    const path = await openDoc(page, `Before.\n\n${block}`);
    await page.getByText(words, { exact: true }).click();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.type('After.');
    await expectMarkdown(page, path, (md) => expect(md).toBe(`Before.\n\n${block}\nAfter.\n`));
  }
  // While the menu is open there, the key moves in the menu.
  await openDoc(page, '> [!NOTE]\n> Last.\n');
  await page.getByText('Last.').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/');
  await expect(page.getByRole('option').first()).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('option').nth(1)).toHaveAttribute('aria-selected', 'true');
});
