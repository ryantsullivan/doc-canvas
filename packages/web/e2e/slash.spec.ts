import type { Page } from '@playwright/test';
import { expect, expectMarkdown, openDoc, test } from './fixtures';
import { openEmpty, ranCommands, registerTestCommand } from './menus-helpers';

const menu = (page: Page) => page.getByRole('listbox', { name: 'Blocks' });

test('slash opens a menu of every block while the page keeps focus', async ({ page }) => {
  await openEmpty(page);
  await page.keyboard.type('/');
  const list = menu(page);
  await expect(list).toBeVisible();
  for (const name of [
    'Text',
    'Heading 1',
    'Heading 2',
    'Heading 3',
    'Quote',
    'Code block',
    'Bulleted list',
    'Numbered list',
    'Task list',
    'Note',
    'Tip',
    'Important',
    'Warning',
    'Caution',
    'Table',
    'Divider',
    'Toggle',
    'Math block',
    'Inline math',
    'Footnote',
    'Heading 4',
    'Heading 5',
    'Heading 6',
  ]) {
    await expect(list.getByRole('option', { name, exact: true })).toHaveCount(1);
  }
  // The blocks feature offers image upload, so the image row is there.
  await expect(list.getByRole('option', { name: 'Image' })).toHaveCount(1);
  for (const heading of ['Text', 'Lists', 'Callouts', 'Insert', 'More headings']) {
    await expect(list.locator('.dc-slash-heading', { hasText: heading })).toHaveCount(1);
  }

  const prose = page.locator('.dc-prose');
  await expect(prose).toBeFocused();
  await expect(prose).toHaveAttribute('aria-controls', (await list.getAttribute('id'))!);
  const first = list.getByRole('option').first();
  await expect(first).toHaveAttribute('aria-selected', 'true');
  await expect(prose).toHaveAttribute('aria-activedescendant', (await first.getAttribute('id'))!);

  await page.keyboard.press('ArrowDown');
  const second = list.getByRole('option').nth(1);
  await expect(second).toHaveAttribute('aria-selected', 'true');
  await expect(prose).toHaveAttribute('aria-activedescendant', (await second.getAttribute('id'))!);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect(list.getByRole('option').last()).toHaveAttribute('aria-selected', 'true');
});

test('typing filters, Enter inserts, and the query is removed', async ({ page }) => {
  const path = await openEmpty(page);
  await page.keyboard.type('/head2');
  await expect(menu(page).getByRole('option').first()).toHaveText(/Heading 2/);
  await page.keyboard.press('Enter');
  await expect(menu(page)).toBeHidden();
  await page.keyboard.type('Section');
  await expectMarkdown(page, path, (md) => expect(md).toBe('## Section\n'));
});

test('arrow keys pick a row', async ({ page }) => {
  const path = await openEmpty(page);
  await page.keyboard.type('/list');
  const options = menu(page).getByRole('option');
  await expect(options.first()).toHaveText(/Bulleted list/);
  await page.keyboard.press('ArrowDown');
  await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
  const name = (await options.nth(1).textContent())!;
  await page.keyboard.press('Enter');
  await page.keyboard.type('Item');
  const expected = name.includes('Numbered') ? '1. Item\n' : '- [ ] Item\n';
  await expectMarkdown(page, path, (md) => expect(md).toBe(expected));
});

test('Escape closes the menu and keeps the slash', async ({ page }) => {
  const path = await openEmpty(page);
  await page.keyboard.type('/ta');
  await expect(menu(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu(page)).toBeHidden();
  await expect(page.locator('.dc-prose')).toBeFocused();
  await expect(page.locator('.dc-prose')).not.toHaveAttribute('aria-activedescendant');
  await expectMarkdown(page, path, (md) => expect(md).toBe('/ta\n'));
});

test('a filter that matches nothing says so', async ({ page }) => {
  await openEmpty(page);
  await page.keyboard.type('/zzzq');
  await expect(menu(page)).toContainText('No blocks match');
});

test('the mouse picks a row too', async ({ page }) => {
  const path = await openEmpty(page);
  await page.keyboard.type('/');
  await menu(page).getByRole('option', { name: 'Table' }).click();
  await expect(menu(page)).toBeHidden();
  await expect(page.locator('.dc-prose table tr')).toHaveCount(3);
  await expect(page.locator('.dc-prose table th')).toHaveCount(3);
  await page.keyboard.type('A');
  await expectMarkdown(page, path, (md) => {
    expect(md).toMatch(/^\| A +\| +\| +\|\n\| -+ \| -+ \| -+ \|\n(\| +\| +\| +\|\n){2}$/);
  });
});

test('opens after a space in a line, not inside a word', async ({ page }) => {
  await openEmpty(page);
  await page.keyboard.type('and/or');
  await expect(menu(page)).toBeHidden();
  await page.keyboard.type(' /');
  await expect(menu(page)).toBeVisible();
  await page.keyboard.press('Escape');
});

test('does not open inside a code block', async ({ page }) => {
  await openDoc(page, '```\ncode\n```\n');
  await page.locator('.dc-prose pre').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' /');
  await expect(menu(page)).toBeHidden();
});

const blocks: [string, string, (md: string) => void][] = [
  ['Text', 'x', (md) => expect(md).toBe('x\n')],
  ['Heading 1', 'x', (md) => expect(md).toBe('# x\n')],
  ['Heading 3', 'x', (md) => expect(md).toBe('### x\n')],
  ['Heading 6', 'x', (md) => expect(md).toBe('###### x\n')],
  ['Bulleted list', 'x', (md) => expect(md).toBe('- x\n')],
  ['Numbered list', 'x', (md) => expect(md).toBe('1. x\n')],
  ['Task list', 'x', (md) => expect(md).toBe('- [ ] x\n')],
  ['Quote', 'x', (md) => expect(md).toBe('> x\n')],
  ['Note', 'x', (md) => expect(md).toBe('> [!NOTE]\n> x\n')],
  ['Tip', 'x', (md) => expect(md).toBe('> [!TIP]\n> x\n')],
  ['Important', 'x', (md) => expect(md).toBe('> [!IMPORTANT]\n> x\n')],
  ['Warning', 'x', (md) => expect(md).toBe('> [!WARNING]\n> x\n')],
  ['Caution', 'x', (md) => expect(md).toBe('> [!CAUTION]\n> x\n')],
  ['Code block', 'x', (md) => expect(md).toBe('```\nx\n```\n')],
  ['Divider', '', (md) => expect(md).toContain('---')],
  ['Toggle', 'x', (md) => expect(md).toContain('<details open>')],
  ['Math block', '', (md) => expect(md).toContain('$$')],
  ['Inline math', 'x\n', (md) => expect(md).toMatch(/\$x\$/)],
  ['Footnote', 'x', (md) => expect(md).toBe('[^1]\n\n[^1]: x\n')],
];

for (const [name, typed, check] of blocks) {
  test(`inserts ${name}`, async ({ page }) => {
    const path = await openEmpty(page);
    await page.keyboard.type('/');
    await menu(page).getByRole('option', { name, exact: true }).click();
    if (typed.endsWith('\n')) {
      // The formula editor opens for an empty formula; type it and confirm.
      await page.keyboard.type(typed.slice(0, -1));
      await page.keyboard.press('Enter');
    } else if (typed) await page.keyboard.type(typed);
    await expectMarkdown(page, path, check);
  });
}

test('lists Insert commands from other features, and Image when upload is there', async ({
  page,
}) => {
  await openEmpty(page);
  await registerTestCommand(page, { id: 'insert.widget', title: 'Widget', group: 'Insert' });
  await registerTestCommand(page, { id: 'insert.image', title: 'Upload image', group: 'Insert' });
  await page.keyboard.type('/');
  await expect(menu(page).getByRole('option', { name: 'Image', exact: true })).toBeVisible();
  // insert.image shows once, as the Image block, not twice.
  await expect(menu(page).getByRole('option', { name: 'Upload image' })).toHaveCount(0);
  await page.keyboard.type('widg');
  await page.keyboard.press('Enter');
  expect(await ranCommands(page)).toEqual(['insert.widget']);
});

const shortcuts: [string, string, string][] = [
  ['# ', 'x', '# x\n'],
  ['## ', 'x', '## x\n'],
  ['### ', 'x', '### x\n'],
  ['#### ', 'x', '#### x\n'],
  ['##### ', 'x', '##### x\n'],
  ['###### ', 'x', '###### x\n'],
  ['- ', 'x', '- x\n'],
  ['* ', 'x', '- x\n'],
  ['1. ', 'x', '1. x\n'],
  ['[ ] ', 'x', '- [ ] x\n'],
  ['> ', 'x', '> x\n'],
  ['``` ', 'x', '```\nx\n```\n'],
  ['**bold** ', 'x', '**bold** x\n'],
  ['*it* ', 'x', '*it* x\n'],
  ['~~gone~~ ', 'x', '~~gone~~ x\n'],
  ['`code` ', 'x', '`code` x\n'],
];

for (const [typed, after, expected] of shortcuts) {
  test(`Markdown shortcut ${JSON.stringify(typed)}`, async ({ page }) => {
    const path = await openEmpty(page);
    await page.keyboard.type(typed);
    if (after) await page.keyboard.type(after);
    await expectMarkdown(page, path, (md) => expect(md).toBe(expected));
  });
}

test('Markdown shortcut "---" makes a divider', async ({ page }) => {
  const path = await openEmpty(page);
  await page.keyboard.type('---');
  await expect(page.locator('.dc-prose hr')).toHaveCount(1);
  await expectMarkdown(page, path, (md) => expect(md).toMatch(/^---\n/));
});

test('the page stays where it is when the menu opens, wherever the line is', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openDoc(page, `${Array.from({ length: 60 }, (_, i) => `Line ${i}.`).join('\n\n')}\n`);
  for (const top of [420, 480, 520, 560, 600, 700]) {
    const line = page.getByText('Line 30.', { exact: true });
    await line.evaluate((el, y) => scrollBy(0, el.getBoundingClientRect().top - y), top);
    await line.click();
    await page.keyboard.press('End');
    const before = await page.evaluate(() => scrollY);
    await page.keyboard.type(' /');
    await expect(page.getByRole('listbox', { name: 'Blocks' })).toBeVisible();
    await page.waitForTimeout(200);
    expect(await page.evaluate(() => scrollY), `at ${top}`).toBe(before);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
  }
});
