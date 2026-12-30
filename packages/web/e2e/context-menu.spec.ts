import type { Locator, Page } from '@playwright/test';
import { expect, expectMarkdown, openDoc, test } from './fixtures';
import { selectText } from './menus-helpers';

const menu = (page: Page) => page.getByRole('menu', { name: 'Page actions' });
const item = (page: Page, name: string | RegExp) =>
  page.getByRole('menuitem', { name, exact: typeof name === 'string' });

/** The middle of some words in the page, which may be part of a longer run of text. */
async function pointOf(page: Page, text: string): Promise<{ x: number; y: number }> {
  return page.evaluate((t) => {
    const walker = document.createTreeWalker(
      document.querySelector('.dc-prose')!,
      NodeFilter.SHOW_TEXT,
    );
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.textContent!.indexOf(t);
      if (i < 0) continue;
      const range = document.createRange();
      range.setStart(n, i);
      range.setEnd(n, i + t.length);
      const r = range.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    throw new Error(`text not found: ${t}`);
  }, text);
}

async function rightClick(page: Page, text: string): Promise<void> {
  const { x, y } = await pointOf(page, text);
  await page.mouse.click(x, y, { button: 'right' });
}

/** Whether a right-click at a place is left to the browser's own menu. */
async function browserMenu(page: Page, act: () => Promise<void>): Promise<boolean> {
  await page.evaluate(() => {
    const w = window as unknown as { __native?: boolean };
    delete w.__native;
    addEventListener('contextmenu', (e) => (w.__native = !e.defaultPrevented), { once: true });
  });
  await act();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __native?: boolean }).__native))
    .toBeDefined();
  return page.evaluate(() => (window as unknown as { __native?: boolean }).__native!);
}

const openSub = async (page: Page, name: string): Promise<Locator> => {
  await item(page, name).click();
  const sub = page.getByRole('menu', { name });
  await expect(sub).toBeVisible();
  return sub;
};

test('opens at the pointer, puts the cursor there, and Escape goes back to the page', async ({
  page,
}) => {
  const path = await openDoc(page, 'First line here.\n\nSecond line here.\n');
  const { x, y } = await pointOf(page, 'Second');
  await page.mouse.click(x, y, { button: 'right' });
  await expect(menu(page)).toBeVisible();
  const box = (await menu(page).boundingBox())!;
  expect(Math.abs(box.x - x)).toBeLessThan(12);
  // Nothing is selected, so there is nothing to cut or copy.
  await expect(item(page, /^(Cut|Copy)/)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(menu(page)).toBeHidden();
  await expect(page.locator('.dc-prose')).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.type('The ');
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('First line here.\n\nThe Second line here.\n'),
  );
});

test('a second right-click moves the menu, and a click elsewhere closes it', async ({ page }) => {
  await openDoc(page, 'First line here.\n\nSecond line here.\n\nThird line here.\n');
  await rightClick(page, 'Third');
  await expect(menu(page)).toBeVisible();
  const before = (await menu(page).boundingBox())!;
  await rightClick(page, 'First');
  await expect(menu(page)).toHaveCount(1);
  await expect.poll(async () => (await menu(page).boundingBox())!.y).not.toBe(before.y);
  await page.keyboard.press('ArrowDown');
  await expect(menu(page).locator('[data-highlighted]')).toHaveCount(1);
  await page.mouse.click(5, 400);
  await expect(menu(page)).toBeHidden();
});

test('cuts, copies and pastes', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const path = await openDoc(page, 'Some **bold** words.\n\nEnd: \n');
  await selectText(page, 'bold');
  await rightClick(page, 'bold');
  await item(page, /^Copy (Control|Command)/).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('bold');
  await rightClick(page, 'End');
  await page.keyboard.press('Escape');
  await expect(page.locator('.dc-prose')).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+F10');
  await item(page, /^Paste (Control|Command)/).click();
  await expectMarkdown(page, path, (md) => expect(md).toMatch(/End: ?\*\*bold\*\*/));

  await selectText(page, 'words');
  await rightClick(page, 'words');
  await item(page, /^Cut/).click();
  await expectMarkdown(page, path, (md) => expect(md).toMatch(/^Some \*\*bold\*\* \.\n/));

  // As plain text, Markdown stays as it was typed.
  await page.evaluate(() => navigator.clipboard.writeText('# not a heading'));
  await rightClick(page, 'Some');
  await item(page, /^Paste as plain text/).click();
  await expect(page.locator('.dc-prose')).toContainText('# not a heading');
  await expect(page.locator('.dc-prose h1')).toHaveCount(0);
});

test('formats the selected text and turns its block into another', async ({ page }) => {
  const path = await openDoc(page, 'A line to change.\n');
  await selectText(page, 'line');
  await rightClick(page, 'line');
  const format = await openSub(page, 'Format');
  await format.getByRole('menuitemcheckbox', { name: /Bold/ }).click();
  await expectMarkdown(page, path, (md) => expect(md).toBe('A **line** to change.\n'));
  await rightClick(page, 'line');
  await expect(
    (await openSub(page, 'Format')).getByRole('menuitemcheckbox', { name: /Bold/ }),
  ).toBeChecked();
  await page.keyboard.press('Escape');
  await rightClick(page, 'change');
  await (
    await openSub(page, 'Turn into')
  )
    .getByRole('menuitemcheckbox', { name: /Heading 2/ })
    .click();
  await expectMarkdown(page, path, (md) => expect(md).toBe('## A **line** to change.\n'));
});

test('comments on the selection, or on the whole block without one', async ({ page }) => {
  await openDoc(page, 'One sentence to discuss.\n\n- An item\n');
  await rightClick(page, 'sentence');
  await item(page, 'Comment on this paragraph').click();
  await expect(page.getByRole('textbox', { name: 'Comment' })).toBeFocused();
  await page.keyboard.type('Is this right?');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.locator('.dc-prose [data-comment]').first()).toHaveText(
    'One sentence to discuss.',
  );

  await rightClick(page, 'sentence');
  await item(page, 'Resolve the comment').click();
  await expect(page.locator('.dc-thread[data-status="open"]')).toHaveCount(0);

  await rightClick(page, 'An item');
  await expect(item(page, 'Comment on this item')).toBeVisible();
  await item(page, 'Ask AI about this item').click();
  await expect(page.getByRole('textbox', { name: 'Question for the AI' })).toBeFocused();
});

test('opens, edits and removes a link', async ({ page }) => {
  const path = await openDoc(page, 'Read the [guide](https://docs.example/guide) today.\n');
  await rightClick(page, 'guide');
  await expect(item(page, 'Open link')).toBeVisible();
  const link = await openSub(page, 'Link');
  await expect(link.getByRole('menuitem', { name: 'Copy link' })).toBeVisible();
  await link.getByRole('menuitem', { name: /^Edit link/ }).click();
  const field = page.getByRole('textbox', { name: 'Link address' });
  await expect(field).toBeFocused();
  await field.fill('https://docs.example/new');
  await page.keyboard.press('Enter');
  await expectMarkdown(page, path, (md) => expect(md).toContain('(https://docs.example/new)'));
  await rightClick(page, 'guide');
  await (await openSub(page, 'Link')).getByRole('menuitem', { name: 'Remove link' }).click();
  await expectMarkdown(page, path, (md) => expect(md).toBe('Read the guide today.\n'));
});

test('changes the table under the pointer, and keeps selected cells', async ({ page }) => {
  const path = await openDoc(page, '| A | B |\n| - | - |\n| 1 | 2 |\n| 3 | 4 |\n');
  await rightClick(page, '1');
  await (
    await openSub(page, 'Insert row or column')
  )
    .getByRole('menuitem', { name: 'Insert row above' })
    .click();
  await expect(page.locator('.dc-prose tr')).toHaveCount(4);
  await rightClick(page, '2');
  await expect(item(page, /^Undo/)).toBeVisible();
  const remove = await openSub(page, 'Delete from table');
  await remove.getByRole('menuitem', { name: 'Delete column' }).click();
  await expectMarkdown(page, path, (md) => expect(md).not.toContain('B'));

  const from = await pointOf(page, '1');
  const to = await pointOf(page, '3');
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
  await expect(page.locator('.dc-prose .selectedCell')).toHaveCount(2);
  await rightClick(page, '3');
  await expect(page.locator('.dc-prose .selectedCell')).toHaveCount(2);
  await (
    await openSub(page, 'Delete from table')
  )
    .getByRole('menuitem', { name: 'Delete row' })
    .click();
  await expectMarkdown(page, path, (md) => expect(md).not.toMatch(/[13]/));
});

test('selects a formula or a picture whole, with its own actions', async ({ page }) => {
  const path = await openDoc(page, 'Intro.\n\n$$\na^2\n$$\n\n![A cat](cat.png)\n\nEnd.\n');
  await page.locator('.dc-math-block').click({ button: 'right' });
  await item(page, /^Edit the formula/).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('.dc-image').click({ button: 'right' });
  await expect(item(page, /^Edit the alt text/)).toBeVisible();
  const block = await openSub(page, 'Block');
  await block.getByRole('menuitem', { name: 'Delete block' }).click();
  await expectMarkdown(page, path, (md) => expect(md).not.toContain('cat.png'));
});

test('settles the suggestion under the pointer', async ({ page }) => {
  const path = await openDoc(page, 'Some plain words.\n');
  await selectText(page, 'plain');
  await page.keyboard.press('ControlOrMeta+Alt+Shift+S');
  await page.keyboard.type('clear');
  await expect(page.locator('.dc-prose ins')).toHaveText('clear');
  await rightClick(page, 'clear');
  await item(page, /^Accept this suggestion/).click();
  await expectMarkdown(page, path, (md) => expect(md).toBe('Some clear words.\n'));

  await selectText(page, 'Some');
  await page.keyboard.type('Few');
  const card = page.locator('[data-suggestion-card]');
  await card.click({ button: 'right' });
  await expect(page.getByRole('menu', { name: 'Suggestion actions' })).toBeVisible();
  await item(page, 'Reject').click();
  await expect(card).toHaveCount(0);
  await expect(page.locator('.dc-prose')).toHaveText('Some clear words.');
});

test('a comment card has its own menu', async ({ page }) => {
  await openDoc(page, 'Text to discuss.\n');
  await selectText(page, 'discuss');
  await page.keyboard.press('ControlOrMeta+Alt+M');
  await page.keyboard.type('First thought');
  await page.keyboard.press('ControlOrMeta+Enter');
  const body = page.locator('.dc-comment-body', { hasText: 'First thought' });
  await body.click({ button: 'right' });
  await expect(page.getByRole('menu', { name: 'Comment actions' })).toBeVisible();
  await expect(item(page, 'Send to the AI')).toBeVisible();
  await item(page, 'Edit').click();
  const field = page.getByRole('textbox', { name: 'Edit comment' });
  await expect(field).toBeFocused();
  expect(await browserMenu(page, () => field.click({ button: 'right' }))).toBe(true);
  await page.keyboard.press('Escape');
  await body.click({ button: 'right' });
  await item(page, 'Delete comment').click();
  await expect(page.locator('.dc-thread')).toHaveCount(0);
});

test('a heading in the outline selects its section', async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 800 });
  await openDoc(page, '# Plan\n\n## Scope\n\nInside words.\n\n## Later\n\nOutside words.\n');
  const nav = page.getByRole('navigation', { name: 'Table of contents' });
  await nav.getByRole('button', { name: 'Scope' }).click({ button: 'right' });
  await item(page, 'Select this section').click();
  const selected = () => page.evaluate(() => getSelection()!.toString());
  await expect.poll(selected).toContain('Scope');
  const words = await selected();
  expect(words).toContain('Inside words.');
  expect(words).not.toContain('Later');
});

test('opens from the keyboard at the cursor', async ({ page }) => {
  await openDoc(page, 'First.\n\nSecond line.\n');
  await selectText(page, 'line');
  const { y } = await pointOf(page, 'line');
  await page.keyboard.press('Shift+F10');
  await expect(menu(page)).toBeVisible();
  // The selection is what the menu is about, wherever the pointer rests.
  await expect(item(page, /^Cut/)).not.toHaveAttribute('aria-disabled', 'true');
  const box = (await menu(page).boundingBox())!;
  expect(box.y).toBeLessThan(y + 40);
  await page.keyboard.press('Escape');
  await expect(page.locator('.dc-prose')).toBeFocused();
});

test('Shift and right-click keeps the browser’s menu, for its spelling suggestions', async ({
  page,
}) => {
  await openDoc(page, 'A sentnce to check.\n');
  const { x, y } = await pointOf(page, 'sentnce');
  await page.keyboard.down('Shift');
  expect(await browserMenu(page, () => page.mouse.click(x, y, { button: 'right' }))).toBe(true);
  await page.keyboard.up('Shift');
  await expect(menu(page)).toBeHidden();
  expect(await browserMenu(page, () => page.mouse.click(x, y, { button: 'right' }))).toBe(false);
  await expect(menu(page)).toContainText('For spelling, hold Shift and right-click.');
});

test('says so when the browser does not let the page paste', async ({ page }) => {
  await page.addInitScript(() => {
    const status = Object.assign(new EventTarget(), { state: 'denied' });
    navigator.permissions.query = () => Promise.resolve(status as unknown as PermissionStatus);
  });
  await openDoc(page, 'Words.\n');
  await rightClick(page, 'Words');
  await expect(item(page, /^Paste (Control|Command)/)).toHaveAttribute('aria-disabled', 'true');
  await expect(menu(page)).toContainText('Use the paste keys');
});

test('acts on what is under the pointer, not on the rest of the selection', async ({ page }) => {
  await openDoc(page, 'Some plain words.\n\nAnother paragraph.\n');
  await selectText(page, 'plain');
  await page.keyboard.press('ControlOrMeta+Alt+Shift+S');
  await page.keyboard.type('clear');
  await expect(page.locator('.dc-prose ins')).toHaveText('clear');
  await page.keyboard.press('ControlOrMeta+a');
  await rightClick(page, 'Another');
  await expect(item(page, /^Cut/)).not.toHaveAttribute('aria-disabled', 'true');
  await expect(item(page, /^Accept this suggestion/)).toHaveCount(0);
  await rightClick(page, 'clear');
  await expect(item(page, /^Accept this suggestion/)).toBeVisible();
});

test('a section is copied whole, also when the page changes under the menu', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 1500, height: 800 });
  await openDoc(page, '# Plan\n\nTop.\n\n## Scope\n\nInside.\n\n$$\na^2\n$$\n\n## Later\n');
  const nav = page.getByRole('navigation', { name: 'Table of contents' });
  await nav.getByRole('button', { name: 'Scope' }).click({ button: 'right' });
  await page.evaluate(() => window.__dcRunCommand?.('block.duplicate'));
  await item(page, 'Copy as Markdown').click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe('## Scope\n\nInside.\n\n$$\na^2\n$$\n');
});

test('shows a line when a paste is refused', async ({ page }) => {
  await page.addInitScript(() => {
    navigator.permissions.query = () => Promise.reject(new TypeError('unknown name'));
    navigator.clipboard.read = () => Promise.reject(new DOMException('no', 'NotAllowedError'));
  });
  await openDoc(page, 'Words.\n');
  await rightClick(page, 'Words');
  await item(page, /^Paste (Control|Command)/).click();
  await expect(page.locator('.dc-notice')).toContainText('did not allow pasting');
  await rightClick(page, 'Words');
  await expect(item(page, /^Paste (Control|Command)/)).toHaveAttribute('aria-disabled', 'true');
});

test('steps back and forward with nothing selected, and every action has an icon', async ({
  page,
}) => {
  await openDoc(page, 'Words here.\n');
  await page.getByText('Words here.').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' More.');
  await rightClick(page, 'Words');
  await expect(item(page, /^Redo/)).toHaveAttribute('aria-disabled', 'true');
  const items = menu(page).locator('.dc-menu-item');
  await expect(menu(page).locator('.dc-menu-item .dc-menu-icon svg')).toHaveCount(
    await items.count(),
  );
  await item(page, /^Undo/).click();
  await expect(page.locator('.dc-prose')).toHaveText('Words here.');
  await selectText(page, 'Words');
  await rightClick(page, 'Words');
  await expect(item(page, /^Undo/)).toHaveCount(0);
});

test('anywhere else the page has a short menu of its own', async ({ page }) => {
  await openDoc(page, 'Words here.\n');
  await selectText(page, 'Words');
  const shell = page.getByRole('menu', { name: 'This page' });
  await page.locator('.dc-topbar').click({ button: 'right', position: { x: 300, y: 5 } });
  await expect(shell).toBeVisible();
  await expect(item(page, /^New document/)).toBeVisible();
  await item(page, /^Keyboard shortcuts/).click();
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('.dc-statusbar').click({ button: 'right', position: { x: 300, y: 5 } });
  await item(page, /^Comment/).click();
  await expect(page.getByRole('textbox', { name: 'Comment' })).toBeFocused();
  // With the cursor on nothing that can have a comment, both stay in the menu, dimmed.
  await openDoc(page, '');
  await page.locator('.dc-topbar').click({ button: 'right', position: { x: 300, y: 5 } });
  await expect(item(page, 'Comment')).toHaveAttribute('aria-disabled', 'true');
  await expect(item(page, 'Ask AI')).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Escape');
  // Fields and links keep the browser's.
  const home = page.getByRole('link', { name: 'All files' });
  expect(await browserMenu(page, () => home.click({ button: 'right' }))).toBe(true);
  const title = page.getByRole('textbox', { name: 'Document title' });
  expect(await browserMenu(page, () => title.click({ button: 'right' }))).toBe(true);
});

test('the first press of the menu key opens the menu, at the top of a long page too', async ({
  page,
}) => {
  await openDoc(page, Array.from({ length: 60 }, (_, i) => `Paragraph ${i}.`).join('\n\n'));
  await page.getByText('Paragraph 3.').click();
  await page.keyboard.press('Shift+F10');
  await expect(menu(page)).toBeVisible();
  await page.waitForTimeout(300);
  await expect(menu(page)).toBeVisible();
  expect(await page.evaluate(() => scrollY)).toBe(0);
  // It still goes when its place does.
  await page.evaluate(() => scrollTo(0, 200));
  await expect(menu(page)).toBeHidden();
});
