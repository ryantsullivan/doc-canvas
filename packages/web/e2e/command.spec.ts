import type { Page } from '@playwright/test';
import { expect, expectMarkdown, openDoc, test } from './fixtures';
import { claudeMenu, ranCommands, registerTestCommand, selectText } from './menus-helpers';

const dialog = (page: Page) => page.getByRole('dialog', { name: 'Command menu' });
const search = (page: Page) => dialog(page).getByRole('combobox');

async function caretAtEnd(page: Page, text: string) {
  await page.getByText(text).click();
  await page.keyboard.press('End');
}

test('Mod-K with nothing selected opens the menu, Enter runs, focus returns', async ({ page }) => {
  const path = await openDoc(page, 'A line.\n');
  await caretAtEnd(page, 'A line.');
  await page.keyboard.press('ControlOrMeta+k');
  await expect(dialog(page)).toBeVisible();
  await expect(search(page)).toBeFocused();
  for (const group of ['Format', 'Blocks', 'Insert', 'Edit', 'View']) {
    await expect(dialog(page).getByText(group, { exact: true }).first()).toBeVisible();
  }
  await page.keyboard.type('heading 2');
  await expect(dialog(page).getByRole('option').first()).toContainText('Heading 2');
  await page.keyboard.press('Enter');
  await expect(dialog(page)).toBeHidden();
  await expect(page.locator('.dc-prose')).toBeFocused();
  await expectMarkdown(page, path, (md) => expect(md).toBe('## A line.\n'));
  // The caret is where it was, so typing carries on the line.
  await page.keyboard.type(' More.');
  await expectMarkdown(page, path, (md) => expect(md).toBe('## A line. More.\n'));
});

test('the alternate key opens it anywhere, Escape closes it', async ({ page }) => {
  await openDoc(page, 'Text.\n');
  await page.getByRole('button', { name: 'View', exact: true }).focus();
  await page.keyboard.press('ControlOrMeta+Shift+P');
  await expect(dialog(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  await expect(page.getByRole('button', { name: 'View', exact: true })).toBeFocused();
});

test('finds by part of a name or another word for it, with keys and an empty state', async ({
  page,
}) => {
  await openDoc(page, 'Text.\n');
  await caretAtEnd(page, 'Text.');
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('strik');
  const first = dialog(page).getByRole('option').first();
  await expect(first).toContainText('Strikethrough');
  await expect(first.locator('.dc-kbd')).toBeVisible();
  await search(page).fill('horizontal');
  await expect(first).toContainText('Divider');
  await search(page).fill('qqqzzz');
  await expect(dialog(page)).toContainText('No commands match.');
});

test('lists commands from other features and runs them', async ({ page }) => {
  await openDoc(page, 'Text.\n');
  // An id and title no real feature uses: the suggestions rail registers its own `review.next`, and
  // when it registers after this one it would take the menu entry.
  await registerTestCommand(page, { id: 'test.tidy', title: 'Tidy the margins', group: 'Review' });
  await caretAtEnd(page, 'Text.');
  await page.keyboard.press('ControlOrMeta+k');
  // Type only once the search has focus, and press Enter only once the command is the one picked:
  // on a busy runner, keys typed before then went to the page and Enter ran another command.
  await expect(search(page)).toBeFocused();
  await page.keyboard.type('tidy the margins');
  await expect(dialog(page).getByRole('option').first()).toContainText('Tidy the margins');
  await page.keyboard.press('Enter');
  await expect(dialog(page)).toBeHidden();
  await expect.poll(() => ranCommands(page)).toEqual(['test.tidy']);
});

test('formats a selection from the menu (Mod-Shift-P keeps the selection)', async ({ page }) => {
  const path = await openDoc(page, 'Make this bold.\n');
  await selectText(page, 'this');
  await page.keyboard.press('ControlOrMeta+Shift+P');
  await page.keyboard.type('bold');
  await page.keyboard.press('Enter');
  await expectMarkdown(page, path, (md) => expect(md).toBe('Make **this** bold.\n'));
});

test('undo and redo from the menu', async ({ page }) => {
  const path = await openDoc(page, 'Start\n');
  await caretAtEnd(page, 'Start');
  await page.keyboard.type(' typed');
  await expectMarkdown(page, path, (md) => expect(md).toBe('Start typed\n'));
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('undo');
  await page.keyboard.press('Enter');
  await expectMarkdown(page, path, (md) => expect(md).toBe('Start\n'));
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('redo');
  await page.keyboard.press('Enter');
  await expectMarkdown(page, path, (md) => expect(md).toBe('Start typed\n'));
});

test('theme commands work from the menu and on their keys', async ({ page }) => {
  await openDoc(page, 'Text.\n');
  await caretAtEnd(page, 'Text.');
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('theme dark');
  await page.keyboard.press('Enter');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.keyboard.press('ControlOrMeta+Alt+Shift+L');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  // Switching between Editing and Suggesting leaves the theme alone.
  await page.keyboard.press('ControlOrMeta+Alt+Shift+S');
  await expect(page.getByRole('radio', { name: 'Suggesting' })).toBeChecked();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.keyboard.press('ControlOrMeta+Alt+Shift+A');
  await expect(page.locator('html')).not.toHaveAttribute('data-theme');
});

test('no two commands share a key', async ({ page }) => {
  await openDoc(page, 'Text.\n');
  await caretAtEnd(page, 'Text.');
  await page.keyboard.press('ControlOrMeta+/');
  const rows = page
    .getByRole('dialog', { name: 'Keyboard shortcuts' })
    .locator('.dc-keys-list dl > div');
  await expect(rows.first()).toBeVisible();
  const byKey = new Map<string, Set<string>>();
  for (const row of await rows.all()) {
    const keys = (await row.locator('kbd').allInnerTexts()).join(' ');
    // Keys without Alt, such as Ctrl Enter, may do what fits the block the cursor is in.
    if (!/Alt|⌥/.test(keys)) continue;
    byKey.set(keys, (byKey.get(keys) ?? new Set()).add(await row.locator('dt').innerText()));
  }
  expect(byKey.size).toBeGreaterThan(20);
  expect([...byKey].filter(([, names]) => names.size > 1).map(([key]) => key)).toEqual([]);
});

test('every block command is on a key', async ({ page }) => {
  const path = await openDoc(page, 'Line\n');
  await caretAtEnd(page, 'Line');
  await page.keyboard.press('ControlOrMeta+Alt+3');
  await expectMarkdown(page, path, (md) => expect(md).toBe('### Line\n'));
  await page.keyboard.press('ControlOrMeta+Alt+0');
  await page.keyboard.press('ControlOrMeta+Alt+Shift+4');
  await expectMarkdown(page, path, (md) => expect(md).toBe('> [!WARNING]\n> Line\n'));
});

test('the shortcuts dialog lists every key from the registry', async ({ page }) => {
  await openDoc(page, 'Text.\n');
  await caretAtEnd(page, 'Text.');
  await page.keyboard.press('ControlOrMeta+/');
  const shortcuts = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(shortcuts).toBeVisible();
  for (const [group, name] of [
    ['Format', 'Bold'],
    ['Blocks', 'Heading 1'],
    ['Insert', 'Table'],
    ['Edit', 'Undo'],
    ['View', 'Command menu'],
    ['View', 'Theme: Dark'],
  ] as const) {
    const row = shortcuts
      .locator('section', { has: page.getByRole('heading', { name: group }) })
      .locator('dl > div', { has: page.getByText(name, { exact: true }) });
    await expect(row.locator('.dc-kbd')).toBeVisible();
  }
  await expect(shortcuts.getByRole('heading', { name: 'Markdown as you type' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(shortcuts).toBeHidden();
  await expect(page.locator('.dc-prose')).toBeFocused();

  // Also from the command menu.
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('keyboard shortcuts');
  await page.keyboard.press('Enter');
  await expect(shortcuts).toBeVisible();
});

test('a command run from the menu shows where it acted, however far the page was scrolled', async ({
  page,
}) => {
  const lines = Array.from({ length: 80 }, (_, i) => `Line ${i + 1}.`).join('\n\n');
  await openDoc(page, `First line.\n\n${lines}\n`);
  await page.getByText('First line.').click();
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  await expect(page.getByText('First line.')).not.toBeInViewport();
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('Heading 1');
  await page.getByRole('option', { name: /Heading 1/ }).click();
  await expect(page.getByRole('heading', { name: 'First line.' })).toBeInViewport();

  // From below, it stops clear of the top bar.
  await page.getByText('Line 40.').click();
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('Heading 2');
  await page.getByRole('option', { name: /Heading 2/ }).click();
  const heading = page.getByRole('heading', { name: 'Line 40.' });
  await expect(heading).toBeInViewport();
  const bar = (await page.locator('.dc-topbar').boundingBox())!;
  expect((await heading.boundingBox())!.y).toBeGreaterThanOrEqual(bar.y + bar.height);

  // So does one that opens a field at the cursor.
  await heading.dblclick();
  await page.evaluate(() => scrollTo(0, 0));
  await expect(heading).not.toBeInViewport();
  await page.keyboard.press('ControlOrMeta+Shift+p');
  await page.keyboard.type('Link');
  await page.keyboard.press('Enter');
  await expect(heading).toBeInViewport();
  const address = page.getByRole('textbox', { name: 'Link address' });
  await expect(address).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(address).toBeHidden();
  await expect(page.locator('.dc-prose')).toBeFocused();

  // Closing the menu leaves the page where it is.
  await heading.click();
  // Going back to the page after the link brings the cursor into view a frame later: let that pass.
  await expect(async () => {
    await page.evaluate(() => scrollTo(0, 0));
    await page.waitForTimeout(200);
    expect(await page.evaluate(() => scrollY)).toBe(0);
  }).toPass();
  await page.keyboard.press('ControlOrMeta+Shift+p');
  await expect(dialog(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => scrollY)).toBe(0);
});

test('the review state, how Claude edits, indenting and all documents are in the command menu', async ({
  page,
}) => {
  const path = await openDoc(page, '- One\n- Two\n');
  await caretAtEnd(page, 'Two');
  const run = async (words: string) => {
    await page.keyboard.press('ControlOrMeta+k');
    await page.keyboard.type(words);
    await page.keyboard.press('Enter');
  };
  await run('indent the list');
  await expectMarkdown(page, path, (md) => expect(md).toBe('- One\n  - Two\n'));
  await run('list item back out');
  await expectMarkdown(page, path, (md) => expect(md).toBe('- One\n- Two\n'));
  await run('in review');
  await expect(page.locator('.dc-bar-state')).toHaveText('In review');
  await run('changes land: edit directly');
  await claudeMenu(page).click();
  await expect(page.getByRole('menuitemradio', { name: /^Edit directly/ })).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await run('all documents');
  await expect(page.getByRole('heading', { name: 'Documents' })).toBeVisible();
});

test('an insert goes to what is on the screen when nobody put the cursor anywhere', async ({
  page,
}) => {
  const path = await openDoc(page, '# Fair\n\nFirst.\n\nLast.\n');
  await page.getByRole('button', { name: 'Insert' }).click();
  await page.getByRole('menuitem', { name: 'Divider' }).click();
  await expectMarkdown(page, path, (md) =>
    expect(md).toMatch(/^# Fair\n\nFirst\.\n\nLast\.\n\n---/),
  );
  // A cursor put at the very start is where the person means it to be.
  const other = await openDoc(page, 'First.\n\nLast.\n');
  await page.getByText('First.').click();
  await page.keyboard.press('Home');
  await page.getByRole('button', { name: 'Insert' }).click();
  await page.getByRole('menuitem', { name: 'Divider' }).click();
  await expectMarkdown(page, other, (md) => expect(md).toMatch(/---\n\n(First|Last)/));
});

test('Escape in the Insert menu gives the keys back to the words', async ({ page }) => {
  const path = await openDoc(page, 'Some words.\n');
  await page.getByText('Some words.').click();
  await page.keyboard.press('End');
  await page.getByRole('button', { name: 'Insert', exact: true }).click();
  await expect(page.getByRole('menu', { name: 'Insert' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.dc-prose')).toBeFocused();
  await page.keyboard.type(' More.');
  await expectMarkdown(page, path, (md) => expect(md).toBe('Some words. More.\n'));
});

test('there is nothing to accept or reject without suggestions', async ({ page }) => {
  await openDoc(page, 'Some words.\n');
  await page.getByText('Some words.').click();
  await page.keyboard.press('ControlOrMeta+Shift+p');
  await page.keyboard.type('suggestions');
  const all = page.getByRole('option', { name: /^(Accept|Reject) .*suggestions/ });
  await expect(all).toHaveCount(6);
  for (const option of await all.all())
    await expect(option).toHaveAttribute('aria-disabled', 'true');
});

test('a link with the words of a search opens at them', async ({ page }) => {
  const filler = Array.from({ length: 40 }, (_, i) => `Line ${i}.`).join('\n\n');
  const md = `# A\n\nThe zebra is first.\n\n## B\n\n${filler}\n\nA **zeb**ra crosses.\n\n## C\n\nzebra\n`;
  const path = await openDoc(page, md);
  await page.goto(`/?doc=${encodeURIComponent(path)}&at=b&words=zebra%20crosses`);
  await expect(page.getByText('crosses.')).toBeInViewport();
  const marked = () =>
    page.evaluate(() => [...(CSS.highlights.get('dc-found') ?? [])].map((r) => String(r)));
  expect(await marked()).toEqual(['zebra crosses']);
  expect(page.url()).not.toContain('words');
  // What is typed goes there, and takes the mark away.
  await expect(page.locator('.dc-prose')).toBeFocused();
  await page.keyboard.type('wild ');
  await expectMarkdown(page, path, (now) => expect(now).toContain('A wild **zeb**ra crosses.'));
  expect(await marked()).toEqual([]);
});

test('the document is printed as its file has it, without what is there to work on it', async ({
  page,
}) => {
  const path = await openDoc(
    page,
    '# Plan\n\nThe old way.[^1]\n\n![](x.png)\n\n```js\nlet a;\n```\n\n[^1]: A note.\n',
  );
  await page.request.post('/__dev/claude/suggest', {
    data: { doc: path, find: 'old', replace: 'new', reason: 'It is new.' },
  });
  await expect(page.locator('.dc-prose ins')).toBeVisible();
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.dc-prose ins')).toBeHidden();
  expect(await page.locator('.dc-prose').innerText()).toMatch(/Plan\s+The old way\./);
  for (const part of [
    '.dc-topbar',
    '.dc-statusbar',
    '.dc-review-bar',
    '.dc-suggestion-card',
    '.dc-code-language svg',
    '.dc-image-alt',
    '.dc-note-back',
  ])
    await expect(page.locator(part).first()).toBeHidden();
  await page.emulateMedia({ media: null });
  // The dialog of the browser is its own; that it is asked for is what the page does.
  await page.evaluate(() => (window.print = () => (document.title = 'printed')));
  await page.getByRole('button', { name: 'Export' }).click();
  await page.getByRole('menuitem', { name: 'Print or save as PDF' }).click();
  await expect(page).toHaveTitle('printed');
});
