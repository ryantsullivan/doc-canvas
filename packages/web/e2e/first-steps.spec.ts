import type { Page } from '@playwright/test';
import { expect, expectMarkdown, openDoc, test } from './fixtures';

const steps = (page: Page) => page.getByRole('region', { name: 'Where to begin' });
const step = (page: Page, name: string) => steps(page).getByRole('button', { name });

test('a doc with only a title offers ways to go on, which leave with the first words', async ({
  page,
}) => {
  const path = await openDoc(page, '# Garden club\n');
  await expect(steps(page).getByRole('button')).toHaveText([
    'Ask AI for a draft',
    'Memo',
    'More templates',
    '',
  ]);
  // All on one line.
  const tops = await steps(page)
    .getByRole('button')
    .evaluateAll((all) => all.map((b) => Math.round(b.getBoundingClientRect().top)));
  expect(new Set(tops.slice(0, 3)).size).toBe(1);
  // The page still fits the window.
  expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBe(0);
  await page.locator('.dc-prose').click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('S');
  await expect(steps(page)).toHaveCount(0);
  // It does not come back for this doc, here or after loading it again.
  await page.keyboard.press('Backspace');
  await expectMarkdown(page, path, (md) => expect(md.trim()).toBe('# Garden club'));
  await expect(steps(page)).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.dc-prose h1')).toHaveText('Garden club');
  await expect(page.locator('.dc-connection')).toHaveAttribute('data-status', 'connected');
  await expect(steps(page)).toHaveCount(0);
});

test('one press puts in a template under the title, and one undo takes it out', async ({
  page,
}) => {
  const path = await openDoc(page, '# Hours & *stars*\n'.replace(/\*/g, '\\*'));
  await step(page, 'Memo').click();
  await expect(page.locator('.dc-prose')).toBeFocused();
  // The first words to write are picked, with no toolbar over the title above them.
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBeTruthy();
  await expect(page.getByRole('toolbar', { name: 'Format selection' })).toBeHidden();
  await page.keyboard.type('Finance team');
  await expectMarkdown(page, path, (md) => {
    expect(md).toMatch(/^# Hours & \\\*stars\\\*\n/);
    expect(md).toContain('**To:** Finance team\n\n**From:** You');
  });
  await page.keyboard.press('ControlOrMeta+z');
  await page.keyboard.press('ControlOrMeta+z');
  await expectMarkdown(page, path, (md) => expect(md.trim()).toBe('# Hours & \\*stars\\*'));
});

test('the other templates are one press further', async ({ page }) => {
  await openDoc(page, '# Trip\n');
  await step(page, 'More templates').click();
  const dialog = page.getByRole('dialog', { name: 'Start from a template' });
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(step(page, 'More templates')).toBeFocused();
  await page.keyboard.press('Enter');
  await dialog.getByRole('button', { name: /Project plan/ }).click();
  await expect(page.locator('.dc-prose h2').first()).toHaveText('Goal');
  await expect(page.locator('.dc-prose')).toBeFocused();
});

test('asks Claude for a draft about the title', async ({ page }) => {
  await openDoc(page, '# What a late evening costs\n');
  await step(page, 'Ask AI for a draft').click();
  const box = page.getByRole('textbox', { name: 'Question for the AI' });
  await expect(box).toBeFocused();
  await expect(box).toHaveValue('Write a first draft. ');
  await page.keyboard.type('Compare the costs');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.locator('li.dc-comment')).toContainText(
    'Write a first draft. Compare the costs',
  );
  await expect(steps(page)).toHaveCount(0);
});

test('Claude can fill in a template that nobody has written in', async ({ page }) => {
  const path = await openDoc(page, '# Late trains\n');
  await step(page, 'Memo').click();
  await expectMarkdown(page, path, (md) => expect(md).toContain('## Why now'));
  await expect(steps(page).getByRole('button')).toHaveText(['Ask AI to fill it in', '']);
  // It is offered again after a reload, and goes with the first word.
  await page.reload();
  await expect(step(page, 'Ask AI to fill it in')).toBeVisible();
  await step(page, 'Ask AI to fill it in').click();
  const box = page.getByRole('textbox', { name: 'Question for the AI' });
  await expect(box).toHaveValue('Fill in this template. ');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.locator('li.dc-comment')).toContainText('Fill in this template.');
  await expect(steps(page)).toHaveCount(0);

  await openDoc(page, '# Early trains\n');
  await step(page, 'Memo').click();
  await expect(step(page, 'Ask AI to fill it in')).toBeVisible();
  await page.keyboard.type('Finance team');
  await expect(steps(page)).toHaveCount(0);
});

test('an empty doc says how to ask Claude, and the offer can be closed for good', async ({
  page,
}) => {
  await openDoc(page, '');
  await expect(steps(page)).toContainText('Or ask in Claude Code.');
  await expect(step(page, 'Ask AI for a draft')).toHaveCount(0);
  await step(page, 'Close').click();
  await expect(steps(page)).toHaveCount(0);
  await expect(page.locator('.dc-prose')).toBeFocused();
  await page.reload();
  await expect(page.locator('.dc-connection')).toHaveAttribute('data-status', 'connected');
  await expect(steps(page)).toHaveCount(0);
});

for (const width of [1280, 720, 500]) {
  test(`all ways to begin can be pressed in a window ${width} pixels wide`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 });
    await openDoc(page, '# Narrow\n');
    for (const button of await steps(page).getByRole('button').all())
      await button.click({ trial: true });
  });
}

test('a template is where a doc starts from, also while the page is set to suggest', async ({
  page,
}) => {
  const path = await openDoc(page, '# Trip\n');
  await page.getByRole('radio', { name: 'Suggesting' }).click();
  await step(page, 'Memo').click();
  await expectMarkdown(page, path, (md) => expect(md).toMatch(/^# Trip\n[\s\S]*\*\*To:\*\*/));
  await expect(page.locator('.dc-prose [data-suggestion]')).toHaveCount(0);
});

test('nothing offers to begin the doc while an earlier version stands in its place', async ({
  page,
}) => {
  const path = await openDoc(page, '# Trip\n');
  await page.request.post('/__dev/history', {
    data: { doc: path, markdown: '# Trip\n\nBy the sea.\n', message: 'Full', date: '2026-12-01' },
  });
  await expect(steps(page)).toBeVisible();
  await page.getByRole('button', { name: 'View', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Version history' }).click();
  const panel = page.getByRole('region', { name: 'Version history' });
  await panel.getByRole('button', { name: /Full/ }).click();
  await expect(page.getByRole('region', { name: /^Version from/ })).toContainText('By the sea.');
  await expect(steps(page)).toHaveCount(0);
});

test('a doc made anew where another one was offers the ways to begin again', async ({ page }) => {
  const title = `Notes ${Math.random().toString(36).slice(2, 8)}`;
  for (const round of [1, 2]) {
    await page.goto('/');
    await page.getByRole('textbox', { name: 'Title of a new document' }).fill(title);
    await page.keyboard.press('Enter');
    await expect(steps(page)).toBeVisible();
    if (round === 2) break;
    await step(page, 'Close').click();
    await page.goto('/');
    await page.locator('.dc-file').getByRole('link', { name: title }).focus();
    await page.keyboard.press('Delete');
    await expect(page.getByText(`“${title}” was deleted.`)).toBeVisible();
  }
});

test('the ways to begin wait while Claude is asked for a first version', async ({ page }) => {
  const path = 'e2e/from-files.md';
  const asks = [{ id: 'a1', text: 'Write it', at: 1, state: 'away', files: ['a.txt'] }];
  await page.route('/api/home/asks', (route) => route.fulfill({ json: { asks } }));
  await page.addInitScript(
    (all) => sessionStorage.setItem('dc-first-versions', JSON.stringify(all)),
    [{ id: 'a1', kind: 'doc', path }],
  );
  await openDoc(page, '# From files\n', path);
  // The page is there in a release, with its kind in the address.
  await page.goto(`/k/doc/?doc=${encodeURIComponent(path)}`);
  const card = page.getByRole('region', { name: 'First version by the AI' });
  await expect(card).toBeVisible();
  const steps = page.getByRole('region', { name: 'Where to begin' });
  await expect(steps).toBeHidden();
  await card.getByRole('button', { name: 'Close' }).click();
  await expect(steps).toBeVisible();
});
