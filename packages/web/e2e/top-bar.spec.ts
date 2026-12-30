import type { Locator, Page } from '@playwright/test';
import { expect, expectMarkdown, openDoc, test } from './fixtures';
import { claudeUndo, selectText } from './menus-helpers';

const title = (page: Page) => page.getByRole('textbox', { name: 'Document title' });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

test('the title is renamed where it stands, and undo takes it back', async ({ page }) => {
  const path = await openDoc(page, '# Spring **fair** plan\n\nWords.\n');
  await expect(title(page)).toHaveValue('Spring fair plan');
  await title(page).fill('Summer fair plan');
  await page.keyboard.press('Enter');
  // Only the words that differ change, so the rest keeps its formatting.
  await expectMarkdown(page, path, (md) => expect(md).toBe('# Summer **fair** plan\n\nWords.\n'));
  await expect(page).toHaveTitle('Summer fair plan · doc-canvas');
  await button(page, 'Undo').click();
  await expect(title(page)).toHaveValue('Spring fair plan');

  await title(page).fill('Something else');
  await page.keyboard.press('Escape');
  await expect(title(page)).toHaveValue('Spring fair plan');
  await title(page).fill('  ');
  await page.keyboard.press('Enter');
  await expect(title(page)).toHaveValue('Spring fair plan');
});

test('a document without a heading is given one', async ({ page }) => {
  const path = await openDoc(page, 'Just words.\n', `e2e/plain-${Date.now()}.md`);
  await expect(title(page)).toHaveValue(/^plain-/);
  await title(page).fill('Notes on hours');
  await page.keyboard.press('Enter');
  await expectMarkdown(page, path, (md) => expect(md).toBe('# Notes on hours\n\nJust words.\n'));
});

test('a title in the front matter is changed there, and undone', async ({ page }) => {
  const path = await openDoc(page, '---\ntitle: Old name\nowner: Sam\n---\n\n# Heading\n');
  await expect(title(page)).toHaveValue('Old name');
  await title(page).fill('Plan: part 2');
  await page.keyboard.press('Enter');
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('---\ntitle: "Plan: part 2"\nowner: Sam\n---\n\n# Heading\n'),
  );
  await expect(title(page)).toHaveValue('Plan: part 2');
  await button(page, 'Undo').click();
  await expect(title(page)).toHaveValue('Old name');
  await button(page, 'Redo').click();
  await expect(title(page)).toHaveValue('Plan: part 2');
});

test('a heading that repeats the front matter is renamed with it, as one step', async ({
  page,
}) => {
  const path = await openDoc(page, '---\ntitle: Old name\n---\n\n# Old name\n');
  await title(page).fill('New name');
  await page.keyboard.press('Enter');
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('---\ntitle: New name\n---\n\n# New name\n'),
  );
  await button(page, 'Undo').click();
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('---\ntitle: Old name\n---\n\n# Old name\n'),
  );
});

test('undo takes back a rename also when the front matter changed since', async ({ page }) => {
  const path = await openDoc(page, '---\ntitle: Old\nstatus: draft\n---\n\n# Heading\n\nWords.\n');
  await page.getByText('Words.').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' More.');
  await title(page).fill('New');
  await page.keyboard.press('Enter');
  await expect(title(page)).toHaveValue('New');
  await page.request.post('/__dev/frontmatter', {
    data: { path, frontmatter: 'title: New\nstatus: approved' },
  });
  await expectMarkdown(page, path, (md) => expect(md).toContain('status: approved'));
  await button(page, 'Undo').click();
  await expectMarkdown(page, path, (md) => {
    expect(md).toContain('title: Old\nstatus: approved');
    expect(md).toContain('Words. More.');
  });
  await button(page, 'Redo').click();
  await expect(title(page)).toHaveValue('New');
});

test('a rename keeps a formula in the heading', async ({ page }) => {
  const path = await openDoc(page, '# Cost of $x^2$ plan\n');
  await title(page).fill('Price of  notes');
  await page.keyboard.press('Enter');
  await expectMarkdown(page, path, (md) => expect(md).toMatch(/^# Price of.*\$x\^2\$/));
});

test('nothing in the bar changes the page while an earlier version is shown', async ({ page }) => {
  const path = await openDoc(page, '# Plan\n\nNow.\n');
  await page.request.post('/__dev/history', {
    data: { doc: path, markdown: '# Plan\n\nBefore.\n', message: 'First draft' },
  });
  await page.getByText('Now.').click();
  await page.keyboard.type('x');
  await button(page, 'View').click();
  await page.getByRole('menuitem', { name: 'Version history' }).click();
  await page.getByRole('button', { name: /First draft/ }).click();
  await expect(button(page, 'Undo')).toBeDisabled();
  await expect(button(page, 'Insert')).toBeDisabled();
  await expect(title(page)).not.toBeEditable();
  // The list closes first, and then the earlier version.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('region', { name: 'Version history' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Back to current' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(button(page, 'Undo')).toBeEnabled();
});

test('a title in the front matter stays as it is while suggesting', async ({ page }) => {
  await openDoc(page, '---\ntitle: Old name\n---\n\n# Heading\n');
  await page.getByRole('radio', { name: 'Suggesting' }).click();
  await expect(title(page)).not.toBeEditable();
});

test('a rename while suggesting is a suggestion, and the title shows the new name', async ({
  page,
}) => {
  await openDoc(page, '# Old plan\n\nWords.\n');
  await page.getByRole('radio', { name: 'Suggesting' }).click();
  await title(page).fill('New plan');
  await page.keyboard.press('Enter');
  await expect(page.locator('.dc-prose h1 del')).toHaveText('Old');
  await expect(page.locator('.dc-prose h1 ins')).toHaveText('New');
  await expect(title(page)).toHaveValue('New plan');
});

test('inserts at the cursor, and steps back and forward', async ({ page }) => {
  const path = await openDoc(page, 'First.\n');
  await expect(button(page, 'Undo')).toBeDisabled();
  await expect(button(page, 'Redo')).toBeDisabled();
  await page.getByText('First.').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await button(page, 'Insert').click();
  const menu = page.getByRole('menu', { name: 'Insert' });
  await expect(menu.locator('.dc-menu-icon svg')).toHaveCount(14);
  await menu.getByRole('menuitem', { name: /^Table/ }).click();
  await expect(page.locator('.dc-prose table')).toBeVisible();
  // The cursor is in the new table, ready to type. The typing is a step of its own after a pause.
  await page.waitForTimeout(600);
  await page.keyboard.type('Day');
  await expectMarkdown(page, path, (md) => expect(md).toContain('| Day |'));
  await button(page, 'Undo').click();
  await button(page, 'Undo').click();
  await expect(page.locator('.dc-prose table')).toHaveCount(0);
  await button(page, 'Redo').click();
  await expect(page.locator('.dc-prose table')).toBeVisible();

  await page.getByText('First.').click();
  await button(page, 'Insert').click();
  await menu.getByRole('menuitem', { name: 'Callout' }).click();
  await page.getByRole('menu', { name: 'Callout' }).getByRole('menuitem', { name: /^Tip/ }).click();
  await expect(page.locator('.dc-prose aside[data-kind="tip"]')).toContainText('First.');
});

test('asks Claude for a diagram from Insert', async ({ page }) => {
  await openDoc(page, 'How an order moves.\n');
  await page.getByText('How an order').click();
  await button(page, 'Insert').click();
  await page.getByRole('menuitem', { name: 'Diagram drawn by the AI' }).click();
  await expect(page.getByRole('textbox', { name: 'Question for the AI' })).toBeFocused();
});

test('folds redo and the way to edit into More in a narrow window', async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 700 });
  await openDoc(page, '# Plan\n\nWords.\n');
  await expect(button(page, 'Redo')).toHaveCount(0);
  await expect(button(page, 'View')).toHaveCount(0);
  await page.getByText('Words.').click();
  await page.keyboard.type('More ');
  await button(page, 'Undo').click();
  await button(page, 'More').click();
  await page.getByRole('menuitem', { name: /^Redo/ }).click();
  await expect(page.locator('.dc-prose')).toContainText('More');
  await button(page, 'More').click();
  await page.getByRole('menuitem', { name: /^Command menu/ }).click();
  await expect(page.getByRole('combobox')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(button(page, 'More')).toBeFocused();
  // "Saved" is a dot here, with its word in a tooltip and for screen readers.
  await expect(page.locator('.dc-connection')).toHaveText('Saved');
  const dot = (await page.locator('.dc-connection-dot').boundingBox())!;
  expect(dot.width).toBe(dot.height);
  await page.locator('.dc-bar-saved').hover();
  await expect(page.getByRole('tooltip', { name: 'Saved' })).toBeVisible();
});

test('what Claude does moves no button of the bar', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 700 });
  const path = await openDoc(page, 'Words.\n');
  const undo = claudeUndo(page);
  await undo.expectOn(false);
  const insert = page.getByRole('button', { name: 'Insert', exact: true });
  const before = await insert.boundingBox();
  await page.request.post('/__dev/claude/insert', {
    data: { doc: path, after: 'Words.', text: ' Soon.' },
  });
  await undo.expectOn(true);
  await page.request.post(`/__dev/claude-link?doc=${encodeURIComponent(path)}`, {
    data: { listening: false, deaf: 'once' },
  });
  await undo.expectOn(true);
  expect(await insert.boundingBox()).toEqual(before);
  // Nothing waits for Claude, so the status bar has nothing to say about it.
  await expect(page.locator('.dc-statusbar')).not.toContainText('AI');
});

test('with forced colors, the chosen mode stands out', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await openDoc(page, 'Words.\n');
  const look = (name: string) =>
    page.getByRole('radio', { name }).evaluate((el) => getComputedStyle(el).backgroundColor);
  await expect.poll(async () => (await look('Editing')) !== (await look('Suggesting'))).toBe(true);
  const chosen = await look('Editing');
  await page.getByRole('radio', { name: 'Suggesting' }).click();
  await expect.poll(() => look('Suggesting')).toBe(chosen);
  // Nor does a menu run into the page.
  await page.getByRole('button', { name: 'Insert', exact: true }).click();
  await expect(page.getByRole('menu')).toHaveCSS('border-top-width', '1px');
});

test('the bar takes one row at any width, whatever it holds', async ({ page }) => {
  const path = await openDoc(page, '# A title that says rather a lot about the plan\n\nWords.\n');
  await page.request.post('/__dev/claude/insert', {
    data: { doc: path, after: 'Words.', text: ' Soon.' },
  });
  await expect(page.locator('.dc-prose')).toContainText('Soon.');
  for (const width of [1440, 1280, 1201, 1200, 1100, 961, 960, 861, 860, 720, 480, 360]) {
    await page.setViewportSize({ width, height: 700 });
    await expect(async () => {
      const bar = (await page.locator('.dc-topbar').boundingBox())!;
      expect(bar.height, `at ${width}`).toBe(48);
      expect((await title(page).boundingBox())!.width, `at ${width}`).toBeGreaterThan(
        width < 480 ? 24 : 70,
      );
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    }).toPass({ timeout: 3000 });
  }
});

test('the shared keys comment, ask Claude and undo Claude', async ({ page }) => {
  test.skip(process.platform === 'darwin', 'Option types letters on a Mac');
  const path = await openDoc(page, 'Words to discuss.\n');
  await selectText(page, 'Words');
  await page.keyboard.press('Alt+m');
  await expect(page.getByRole('textbox', { name: 'Comment' })).toBeFocused();
  await page.keyboard.press('Escape');
  await selectText(page, 'discuss');
  await page.keyboard.press('Alt+a');
  await expect(page.getByRole('textbox', { name: 'Question for the AI' })).toBeFocused();
  await page.keyboard.press('Escape');
  await page.request.post('/__dev/claude/insert', {
    data: { doc: path, after: 'discuss.', text: ' Soon.' },
  });
  await expect(page.locator('.dc-prose')).toContainText('Soon.');
  await page.locator('.dc-prose').click();
  await page.keyboard.press('Alt+z');
  await expect(page.locator('.dc-prose')).not.toContainText('Soon.');
});

test('the command menu renames the document too', async ({ page }) => {
  const path = await openDoc(page, '# Old name\n\nWords.\n');
  await page.getByText('Words.').click();
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('rename');
  await page.keyboard.press('Enter');
  await expect(title(page)).toBeFocused();
  await page.keyboard.type('New name');
  await page.keyboard.press('Enter');
  await expectMarkdown(page, path, (md) => expect(md).toBe('# New name\n\nWords.\n'));
});

test('undo and redo follow a decision that is taken back from the keyboard', async ({ page }) => {
  const path = await openDoc(page, 'Alpha beta.\n');
  await page.request.post('/__dev/claude/suggest', {
    data: { doc: path, find: 'beta', replace: 'gamma', reason: 'Better.' },
  });
  const [undo, redo] = ['Undo', 'Redo'].map((name) =>
    page.locator('.dc-topbar').getByRole('button', { name: new RegExp(`^${name}(?! AI)`) }),
  ) as [Locator, Locator];
  await page.getByRole('button', { name: 'Accept all' }).click();
  await expect(undo).toBeEnabled();
  await page.locator('.dc-prose').click();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('.dc-prose ins')).toHaveText('gamma');
  await expect(redo).toBeEnabled();
  await expect(undo).toBeDisabled();
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(page.locator('.dc-prose ins')).toHaveCount(0);
  await expect(undo).toBeEnabled();
  await expect(redo).toBeDisabled();
});
