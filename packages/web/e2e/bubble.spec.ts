import type { Page } from '@playwright/test';
import { expect, expectMarkdown, openDoc, test } from './fixtures';
import { ranCommands, registerTestCommand, selectText } from './menus-helpers';

const bar = (page: Page) => page.getByRole('toolbar', { name: 'Format selection' });

test('appears over a text selection and formats it', async ({ page }) => {
  const path = await openDoc(page, 'Plain words here.\n');
  await expect(bar(page)).toBeHidden();
  await selectText(page, 'words');
  await expect(bar(page)).toBeVisible();
  await bar(page).getByRole('button', { name: 'Bold' }).click();
  await expect(bar(page).getByRole('button', { name: 'Bold' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await bar(page).getByRole('button', { name: 'Italic' }).click();
  await expect(page.locator('.dc-prose')).toBeFocused();
  await expectMarkdown(page, path, (md) => expect(md).toBe('Plain **_words_** here.\n'));
  await bar(page).getByRole('button', { name: 'Bold' }).click();
  await bar(page).getByRole('button', { name: 'Italic' }).click();
  await bar(page).getByRole('button', { name: 'Strikethrough' }).click();
  await expectMarkdown(page, path, (md) => expect(md).toBe('Plain ~~words~~ here.\n'));
  await bar(page).getByRole('button', { name: 'Strikethrough' }).click();
  await bar(page).getByRole('button', { name: 'Inline code' }).click();
  await expectMarkdown(page, path, (md) => expect(md).toBe('Plain `words` here.\n'));
  await bar(page).getByRole('button', { name: 'Inline code' }).click();
  await bar(page).getByRole('button', { name: 'Highlight' }).click();
  await expectMarkdown(page, path, (md) => expect(md).toBe('Plain <mark>words</mark> here.\n'));
});

test('hides for an empty selection and in code blocks', async ({ page }) => {
  await openDoc(page, 'Some text.\n\n```\ncode here\n```\n');
  await selectText(page, 'Some');
  await expect(bar(page)).toBeVisible();
  await page.keyboard.press('End');
  await expect(bar(page)).toBeHidden();
  await selectText(page, 'code here');
  await page.waitForTimeout(300);
  await expect(bar(page)).toBeHidden();
});

test('turns the block into another', async ({ page }) => {
  const path = await openDoc(page, 'A line to change.\n');
  await selectText(page, 'line');
  const turn = bar(page).getByRole('button', { name: /Turn into/ });
  await expect(turn).toHaveText('Text');
  await turn.click();
  await page.getByRole('menuitem', { name: /Heading 2/ }).click();
  await expectMarkdown(page, path, (md) => expect(md).toBe('## A line to change.\n'));
  await expect(page.locator('.dc-prose')).toBeFocused();
  await expect(turn).toHaveText('Heading 2');
  await turn.click();
  await page.getByRole('menuitem', { name: /Bulleted list/ }).click();
  await expectMarkdown(page, path, (md) => expect(md).toBe('- A line to change.\n'));
  await expect(page.locator('.dc-prose')).toBeFocused();
  await expect(turn).toHaveText('Bulleted list');
  await turn.click();
  await page.getByRole('menuitem', { name: /Quote/ }).click();
  await expectMarkdown(page, path, (md) => expect(md).toBe('> A line to change.\n'));
  await expect(page.locator('.dc-prose')).toBeFocused();
  await expect(turn).toHaveText('Quote');
  await turn.click();
  await page.getByRole('menuitem', { name: /^Text/ }).click();
  await expectMarkdown(page, path, (md) => expect(md).toBe('A line to change.\n'));
});

test('adds, edits and removes a link, with Mod-K too', async ({ page }) => {
  const path = await openDoc(page, 'Read the guide today.\n');
  await selectText(page, 'guide');
  await bar(page).getByRole('button', { name: 'Link' }).click();
  const field = page.getByRole('textbox', { name: 'Link address' });
  await expect(field).toBeFocused();
  await field.fill('example.com/guide');
  await page.keyboard.press('Enter');
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('Read the [guide](https://example.com/guide) today.\n'),
  );
  await expect(page.locator('.dc-prose')).toBeFocused();

  // Mod-K on a selection opens the field with the current address.
  await selectText(page, 'guide');
  await page.keyboard.press('ControlOrMeta+k');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('https://example.com/guide');
  await field.fill('https://example.org');
  await page.keyboard.press('Enter');
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('Read the [guide](https://example.org) today.\n'),
  );

  // Escape leaves the link as it was.
  await selectText(page, 'guide');
  await page.keyboard.press('ControlOrMeta+k');
  await field.fill('changed.test');
  await page.keyboard.press('Escape');
  await expect(field).toBeHidden();
  await expect(page.locator('.dc-prose')).toBeFocused();

  await selectText(page, 'guide');
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByRole('button', { name: 'Remove link' }).click();
  await expectMarkdown(page, path, (md) => expect(md).toBe('Read the guide today.\n'));
});

test('offers Comment and Ask Claude, which run their commands', async ({ page }) => {
  await openDoc(page, 'Text to discuss.\n');
  await selectText(page, 'discuss');
  await expect(bar(page)).toBeVisible();
  // The comments feature registers both; a test stand-in records what runs.
  await registerTestCommand(page, { id: 'comment.add', title: 'Comment', group: 'Review' });
  await registerTestCommand(page, { id: 'claude.ask', title: 'Ask Claude', group: 'Claude' });
  await selectText(page, 'Text');
  await expect(bar(page).getByRole('button', { name: 'Comment' })).toBeVisible();
  await expect(bar(page).getByRole('button', { name: 'Ask AI' })).toBeVisible();
  await bar(page).getByRole('button', { name: 'Ask AI' }).click();
  expect(await ranCommands(page)).toEqual(['claude.ask']);
  await selectText(page, 'Text');
  await bar(page).getByRole('button', { name: 'Comment' }).click();
  expect(await ranCommands(page)).toEqual(['claude.ask', 'comment.add']);
});

test('shows a tooltip with the key and is reachable from the keyboard', async ({ page }) => {
  await openDoc(page, 'Keyboard reach.\n');
  await selectText(page, 'reach');
  await bar(page).getByRole('button', { name: 'Bold' }).hover();
  await expect(page.getByRole('tooltip')).toContainText('Bold');
  await page.mouse.move(0, 0);
  await selectText(page, 'reach');
  await page.keyboard.press('Alt+F10');
  await expect(bar(page).getByRole('button', { name: /Turn into/ })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(bar(page).getByRole('button', { name: 'Bold' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(bar(page).getByRole('button', { name: 'Bold' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.keyboard.press('Escape');
  await expect(page.locator('.dc-prose')).toBeFocused();
});
