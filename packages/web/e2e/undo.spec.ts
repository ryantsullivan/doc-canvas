import { expect, expectMarkdown, openDoc, test } from './fixtures';
import { claudeUndo } from './menus-helpers';
import { claudeInsert } from './claude-client';

test('Mod-Z undoes the person’s own typing, never Claude’s edit', async ({ page }) => {
  const path = await openDoc(page, '# Notes\n\nFirst line.\n\nSecond line.\n');
  await page.getByText('First line.').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Mine.');
  await expectMarkdown(page, path, (md) => expect(md).toContain('First line. Mine.'));

  await claudeInsert(page, path, { after: 'Second line.', text: ' From Claude.' });
  await expect(page.getByText('Second line. From Claude.')).toBeVisible();

  await page.getByText('First line. Mine.').click();
  await page.keyboard.press('ControlOrMeta+z');
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('# Notes\n\nFirst line.\n\nSecond line. From Claude.\n'),
  );
  // Nothing of the person's is left to undo, so another Mod-Z leaves Claude's text alone.
  await page.keyboard.press('ControlOrMeta+z');
  await page.waitForTimeout(300);
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('# Notes\n\nFirst line.\n\nSecond line. From Claude.\n'),
  );
  await expect(page.getByText('Second line. From Claude.')).toBeVisible();
});

test('Undo Claude undoes only Claude’s last change (L7)', async ({ page }) => {
  const path = await openDoc(page, 'Alpha beta.\n');
  // The page's text, without Claude's caret label.
  const text = () =>
    page.locator('.dc-prose').evaluate((el) => {
      const copy = el.cloneNode(true) as HTMLElement;
      copy.querySelectorAll('.dc-caret').forEach((c) => c.remove());
      return copy.textContent;
    });
  const undo = claudeUndo(page);
  await undo.expectOn(false);

  const claudeTypes = (after: string, text: string) =>
    page.request.post('/__dev/claude/insert', { data: { doc: path, after, text } });
  await claudeTypes('Alpha', ' one');
  await claudeTypes('beta', ' two');
  await expect.poll(text).toBe('Alpha one beta two.');

  // The person's own edit in between stays.
  await page.getByText('Alpha one').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Mine.');
  await expect.poll(text).toBe('Alpha one beta two. Mine.');

  await undo.click();
  await expect.poll(text).toBe('Alpha one beta. Mine.');
  await expect(page.locator('#dc-live')).toContainText('Undid the last AI change.');
  await undo.click();
  await expect.poll(text).toBe('Alpha beta. Mine.');
  await undo.expectOn(false);
  await expectMarkdown(page, path, (md) => expect(md).toBe('Alpha beta. Mine.\n'));
});

test('Mod-Z undoes a change that makes a new block', async ({ page }) => {
  const path = await openDoc(page, '# Notes\n\nFirst line.\n');
  await page.getByText('First line.').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Second line.');
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('# Notes\n\nFirst line.\n\nSecond line.\n'),
  );
  await page.keyboard.press('ControlOrMeta+z');
  await expectMarkdown(page, path, (md) => expect(md).toBe('# Notes\n\nFirst line.\n'));
  await expect(page.locator('.dc-prose p')).toHaveCount(1);
  // Redo brings the new block back with its text.
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('# Notes\n\nFirst line.\n\nSecond line.\n'),
  );
});

test('a failed Undo Claude says so, and the message goes once it works', async ({ page }) => {
  const path = await openDoc(page, 'Alpha beta.\n');
  await claudeInsert(page, path, { after: 'Alpha beta.', text: ' Gamma.' });
  await page.route('**/api/doc/claude/undo', (route) => route.abort(), { times: 1 });
  const undo = claudeUndo(page);
  await undo.click();
  const notice = page.locator('.dc-notice');
  await expect(notice).toHaveText('The AI change could not be undone. Try again in a moment.');
  await page.waitForTimeout(1100);
  await undo.click();
  await expect(notice).toContainText('Undid the last AI change.');
});

test('one undo takes back a few words, and a new paragraph is a step of its own', async ({
  page,
}) => {
  const path = await openDoc(page, 'Start.\n');
  await page.getByText('Start.').click();
  await page.keyboard.press('End');
  await page.keyboard.type(
    ' The first words that are typed without a pause go on for quite a while.',
  );
  await page.keyboard.press('Enter');
  await page.keyboard.type('Second paragraph.');
  const text = page.locator('.dc-prose');
  await expect(text).toContainText('Second paragraph.');

  await page.keyboard.press('ControlOrMeta+z');
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe(
      'Start. The first words that are typed without a pause go on for quite a while.\n',
    ),
  );
  await page.keyboard.press('ControlOrMeta+z');
  await expectMarkdown(page, path, (md) =>
    expect(md).toMatch(/^Start\. The first words that are typed without\n$/),
  );
  await page.keyboard.press('ControlOrMeta+z');
  await expectMarkdown(page, path, (md) => expect(md).toBe('Start.\n'));
  for (let i = 0; i < 3; i++) await page.keyboard.press('ControlOrMeta+Shift+z');
  await expectMarkdown(page, path, (md) => expect(md).toContain('\n\nSecond paragraph.\n'));

  // What is taken out is a step after what was typed.
  for (let i = 0; i < 6; i++) await page.keyboard.press('Backspace');
  await expect(text).not.toContainText('graph.');
  await page.keyboard.press('ControlOrMeta+z');
  await expectMarkdown(page, path, (md) => expect(md).toContain('\n\nSecond paragraph.\n'));
});

test('while suggesting, one undo takes back a few words too', async ({ page }) => {
  const path = await openDoc(page, 'Start.\n');
  await page.getByRole('radio', { name: 'Suggesting' }).click();
  await page.getByText('Start.').click();
  await page.keyboard.press('End');
  await page.keyboard.type(
    ' The first words that are typed without a pause go on for quite a while.',
  );
  await page.keyboard.press('ControlOrMeta+z');
  const ins = page.locator('.dc-prose ins[data-suggestion]');
  await expect(ins).toHaveText(/^ The first words that are typed without *$/);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(ins).toHaveCount(0);
  await expectMarkdown(page, path, (md) => expect(md).toContain('Start.'));
});

test('undo and redo from the keyboard bring what they changed into view', async ({ page }) => {
  await openDoc(page, `First.\n\n${'A line further on.\n\n'.repeat(80)}`);
  const first = page.locator('.dc-prose p').first();
  await first.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Mine.');
  for (const [keys, text] of [
    ['ControlOrMeta+z', 'First.'],
    ['ControlOrMeta+Shift+z', 'First. Mine.'],
  ] as const) {
    await page.mouse.wheel(0, 2000);
    await expect(first).not.toBeInViewport();
    await page.keyboard.press(keys);
    await expect(first).toHaveText(text);
    await expect(first).toBeInViewport();
  }
});

test('redo with nothing left to redo changes nothing', async ({ page }) => {
  await openDoc(page, 'First.\n');
  const first = page.locator('.dc-prose p').first();
  await first.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Mine.');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(first).toHaveText('First.');
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect(first).toHaveText('First. Mine.');
  }
});
