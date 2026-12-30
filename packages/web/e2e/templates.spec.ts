import { expect, markdownOf, newDocDialog, openDoc, runCommand, test } from './fixtures';

const unique = () => Math.random().toString(36).slice(2, 8);

test('a new doc without a draft is blank below its title, and named from it (W3)', async ({
  page,
}) => {
  await page.goto('/');
  await newDocDialog(page);
  const dialog = page.getByRole('dialog', { name: 'New document' });
  await expect(dialog.getByRole('textbox', { name: 'Name' })).toBeFocused();
  await expect(dialog.getByRole('radio', { name: /Blank/ })).toBeChecked();
  const name = `Launch plan ${unique()}`;
  await page.keyboard.type(name);
  const path = `${name.toLowerCase().replace(/ /g, '-')}.md`;
  await expect(dialog.getByRole('textbox', { name: 'Saved as' })).toHaveValue(path);
  await dialog.getByRole('button', { name: 'Create without a draft' }).click();
  await expect(page).toHaveURL(new RegExp(`doc=${encodeURIComponent(path)}`));
  await expect(page.locator('.dc-prose')).toBeVisible();
  expect((await markdownOf(page, path)).trim()).toBe(`# ${name}`);
});

test('Claude drafts a new doc from a few words, in the shape of a template', async ({ page }) => {
  const asked: { text: string; file: { kind: string; path: string }; begins: boolean }[] = [];
  let isThere = false;
  await page.route('/api/home/ask', (route) => {
    if (!isThere)
      return route.fulfill({ status: 400, contentType: 'text/plain', body: 'It was not sent.' });
    asked.push(route.request().postDataJSON());
    return route.fulfill({ json: { id: 'a1' } });
  });
  await page.goto('/');
  await newDocDialog(page);
  const dialog = page.getByRole('dialog', { name: 'New document' });
  const draft = dialog.getByRole('button', { name: 'Create and draft' });
  await draft.click();
  await expect(dialog.getByRole('alert')).toContainText('Say what it is about first');
  const name = `Late trains ${unique()}`;
  await dialog.getByRole('textbox', { name: 'Name' }).fill(name);
  const say = dialog.getByRole('textbox', { name: 'What should it say?' });
  // Ctrl+Alt+Enter accepts a suggestion, and leaves words that are not finished alone.
  await say.fill('For the board.');
  await say.press('Control+Alt+Enter');
  await say.fill('For the board. Use notes/trains.md.');
  await dialog.getByRole('radio', { name: /Memo/ }).check();
  await draft.click();
  // The words stay, and another try goes on with the same document.
  await expect(dialog.getByRole('alert')).toContainText(
    'The document was made, but the AI was not',
  );
  isThere = true;
  await draft.click();
  await expect(dialog).toBeHidden();
  const path = `${name.toLowerCase().replace(/ /g, '-')}.md`;
  await expect(page).toHaveURL(new RegExp(`doc=${encodeURIComponent(path)}`));
  expect(asked).toHaveLength(1);
  expect(asked[0]).toMatchObject({ file: { kind: 'doc', path, title: name }, begins: true });
  expect(asked[0]!.text).toMatch(/^For the board\. Use notes\/trains\.md\.\n\n.*“Memo”/);
  expect(await markdownOf(page, path)).toContain('## Why now');
});

test('a new doc can start from a template in the repo', async ({ page }) => {
  const from = await openDoc(page, '# Here\n\nText.\n', `team/${unique()}.md`);
  await runCommand(page, 'workspace.new');
  const dialog = page.getByRole('dialog', { name: 'New document' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Storage choice');
  // The new doc goes beside the open one.
  const folder = from.slice(0, from.lastIndexOf('/'));
  await expect(dialog.getByRole('textbox', { name: 'Saved as' })).toHaveValue(
    `${folder}/storage-choice.md`,
  );
  await dialog.getByRole('radio', { name: /Architecture decision record/ }).check();
  await dialog.getByRole('button', { name: 'Create without a draft' }).click();
  await expect(page.locator('.dc-prose h1')).toHaveText('ADR: Storage choice');
  expect(await markdownOf(page, `${folder}/storage-choice.md`)).toContain('## Context');
});

test('Create stays in sight in a short window, clear of the template in use', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 420 });
  await page.goto('/');
  await newDocDialog(page);
  const dialog = page.getByRole('dialog', { name: 'New document' });
  const create = dialog.getByRole('button', { name: 'Create without a draft' });
  await expect(create).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole('radio', { name: /Architecture decision record/ })).toBeVisible();
  // An error makes the footer taller.
  await dialog.getByRole('textbox', { name: 'Saved as' }).fill('/abs.md');
  await create.click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await dialog.getByRole('radio', { name: /Blank/ }).focus();
  await page.keyboard.press('ArrowUp');
  const last = dialog.getByRole('radio').last();
  await expect(last).toBeChecked();
  const bottom = async () => {
    const box = await dialog.locator('.dc-newdoc-template').last().boundingBox();
    return box!.y + box!.height;
  };
  const footer = dialog.locator('.dc-newdoc-footer');
  await expect.poll(bottom).toBeLessThanOrEqual((await footer.boundingBox())!.y);
  await expect(create).toBeInViewport({ ratio: 1 });
  // Tabbing back to it, too.
  await dialog.getByRole('textbox', { name: 'Name' }).focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press('Tab');
  await expect(last).toBeFocused();
  await expect.poll(bottom).toBeLessThanOrEqual((await footer.boundingBox())!.y);
});

test('a path that is taken or outside the repo is refused with the reason', async ({ page }) => {
  const taken = await openDoc(page, '# Taken\n', `e2e/${unique()}.md`);
  await page.keyboard.press('ControlOrMeta+Alt+n');
  const dialog = page.getByRole('dialog', { name: 'New document' });
  const pathBox = dialog.getByRole('textbox', { name: 'Saved as' });
  await pathBox.fill(taken);
  await dialog.getByRole('button', { name: 'Create without a draft' }).click();
  await expect(dialog.getByRole('alert')).toHaveText(
    `There is already a document at ${taken}. Open it`,
  );
  await expect(pathBox).toHaveAttribute('aria-invalid', 'true');
  for (const [bad, reason] of [
    ['../escape.md', 'without hidden folders'],
    ['/abs.md', 'inside the project'],
    ['notes/plan.txt', 'must end in .md'],
  ] as const) {
    await pathBox.fill(bad);
    await dialog.getByRole('button', { name: 'Create without a draft' }).click();
    await expect(dialog.getByRole('alert')).toContainText(reason);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('the New document dialog passes an accessibility check', async ({ page }) => {
  const { default: AxeBuilder } = await import('@axe-core/playwright');
  await page.goto('/');
  await newDocDialog(page);
  await expect(page.getByRole('dialog')).toBeVisible();
  const results = await new AxeBuilder({ page }).include('[role=dialog]').analyze();
  expect(
    results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(', ')}`),
  ).toEqual([]);
});

test('a doc made since the dialog opened is not opened as a new one', async ({ page }) => {
  await page.goto('/');
  await newDocDialog(page);
  const dialog = page.getByRole('dialog', { name: 'New document' });
  const path = `e2e/late-${unique()}.md`;
  // Claude makes the file while the dialog is open.
  await page.request.post('/__dev/seed', { data: { path, markdown: '# Made by Claude\n' } });
  await dialog.getByRole('textbox', { name: 'Saved as' }).fill(path);
  await dialog.getByRole('button', { name: 'Create without a draft' }).click();
  await expect(dialog.getByRole('alert')).toContainText(`There is already a document at ${path}.`);
});

test('a letter typed with AltGr and N stays text', async ({ page }) => {
  await openDoc(page, '# Keys\n\nText.\n');
  await page.locator('.dc-prose p').click();
  await page.evaluate(() => {
    const e = new KeyboardEvent('keydown', {
      key: 'ń',
      code: 'KeyN',
      ctrlKey: true,
      altKey: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(e);
  });
  await expect(page.getByRole('dialog', { name: 'New document' })).toHaveCount(0);
});
