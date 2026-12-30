import AxeBuilder from '@axe-core/playwright';
import { expect, expectMarkdown, openDoc, runCommand, test } from './fixtures';

test.use({ actionTimeout: 5000 });

test('version history: view an earlier version and restore it (W5)', async ({ page }) => {
  const path = await openDoc(page, '# Plan\n\nThe plan as it stands now.\n');
  const add = (markdown: string, message: string, date: string) =>
    page.request.post('/__dev/history', { data: { doc: path, markdown, message, date } });
  await add('# Plan\n\nThe first draft of the plan.\n', 'First draft', '2026-12-01T10:00:00Z');
  await add('# Plan\n\nA second pass at the plan.\n', 'Second pass', '2026-12-10T10:00:00Z');

  await page.getByRole('button', { name: 'View', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Version history' }).click();
  const panel = page.getByRole('region', { name: 'Version history' });
  await expect(panel).toBeVisible();
  const items = panel.getByRole('listitem');
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toContainText('Current version');
  await expect(items.nth(1)).toContainText('Second pass');
  await expect(items.nth(2)).toContainText('First draft');
  await expect(items.nth(2)).toContainText('Commit by Sam');

  // Choosing a version shows it, read-only, in place of the page.
  await items.nth(2).getByRole('button').click();
  const preview = page.getByRole('region', { name: /^Version from/ });
  await expect(preview).toContainText('The first draft of the plan.');
  await expect(preview.locator('[contenteditable="false"]')).toBeVisible();
  // The first version has none before it, so nothing in it is marked.
  await expect(preview.locator('ins, del')).toHaveCount(0);
  await expect(page.locator('.dc-page:not(.dc-history-page)')).toBeHidden();
  await expect(items.nth(2).getByRole('button')).toHaveAttribute('aria-current', 'true');

  const axe = await new AxeBuilder({ page })
    .include('.dc-history')
    .include('.dc-history-preview')
    .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
    .analyze();
  expect(axe.violations).toEqual([]);

  // Back to the current version, then restore the first draft.
  await preview.getByRole('button', { name: 'Back to current' }).click();
  await expect(preview).toBeHidden();
  await expect(page.locator('.dc-prose').first()).toContainText('The plan as it stands now.');
  await items.nth(2).getByRole('button').click();
  await page.getByRole('button', { name: 'Restore this version' }).click();
  await expect(page.getByRole('region', { name: /^Version from/ })).toBeHidden();
  await expect(page.locator('.dc-prose').first()).toContainText('The first draft of the plan.');
  await expectMarkdown(page, path, (md) => expect(md).toContain('The first draft of the plan.'));
  await expect(page.locator('#dc-live')).toContainText('Restored the version from');
  // The doc as it was before the restore is kept as a snapshot.
  await expect(items.nth(1)).toContainText('Before restoring a version');
  await expect(items.nth(1)).toContainText('Saved by the canvas');

  // Escape closes the panel.
  await panel.getByRole('button').first().focus();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  // Focus goes back to the page, not to nowhere.
  await expect(page.locator('.dc-page [contenteditable="true"]')).toBeFocused();
});

test('an earlier version shows its images as the page does', async ({ page }) => {
  const path = await openDoc(page, 'Now.\n', 'e2e/hist/imgs.md');
  await page.route('**/img/chart.png', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg"/>',
    }),
  );
  await page.request.post('/__dev/history', {
    data: { doc: path, markdown: 'Then.\n\n![Chart](img/chart.png)\n', message: 'With chart' },
  });
  await page.getByRole('button', { name: 'View', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Version history' }).click();
  await page
    .getByRole('region', { name: 'Version history' })
    .getByRole('button', { name: /With chart/ })
    .click();
  await expect(page.locator('.dc-history-page img')).toHaveAttribute(
    'src',
    '/api/doc/files/e2e/hist/img/chart.png',
  );
});

test('in a narrow window an earlier version takes the place of the list, and focus follows', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 780 });
  const path = await openDoc(page, '# Plan\n\nThe plan as it stands now.\n');
  await page.request.post('/__dev/history', {
    data: {
      doc: path,
      markdown: '# Plan\n\nThe first draft.\n',
      message: 'First draft of the plan, with a commit message much longer than the banner is wide',
    },
  });
  await page.getByRole('button', { name: /^Comments/ }).click();
  await runCommand(page, 'view.history');
  const panel = page.getByRole('region', { name: 'Version history' });
  await panel.getByRole('button', { name: /First draft/ }).click();
  await expect(panel).toBeHidden();
  await expect(page.locator('[data-rail="comments"]')).toBeHidden();
  const preview = page.getByRole('region', { name: /^Version from/ });
  await expect(preview.getByText('The first draft.')).toBeInViewport({ ratio: 1 });
  await expect(preview.getByRole('button', { name: 'Restore this version' })).toBeInViewport({
    ratio: 1,
  });
  await expect(preview.getByRole('button', { name: 'Back to current' })).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);

  await page.keyboard.press('Escape');
  await expect(preview).toBeHidden();
  await expect(panel.getByRole('button', { name: /Current version/ })).toBeFocused();

  // Asking for the history again goes back to the list.
  await panel.getByRole('button', { name: /First draft/ }).click();
  await expect(panel).toBeHidden();
  await runCommand(page, 'view.history');
  await expect(panel).toBeVisible();
  await expect(preview).toBeHidden();
});

test('the history has focus however it is opened, and again when asked for once more', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 780 });
  const path = await openDoc(page, '# Plan\n\nNow.\n');
  await page.request.post('/__dev/history', {
    data: { doc: path, markdown: '# Plan\n\nBefore.\n', message: 'First draft' },
  });
  const panel = page.getByRole('region', { name: 'Version history' });
  const ways = {
    'the command menu': async () => {
      await page.keyboard.press('ControlOrMeta+k');
      await page.keyboard.type('Version history');
      await page.getByRole('option', { name: /Version history/ }).click();
    },
    'the More menu': async () => {
      await page.getByRole('button', { name: 'More', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Version history' }).click();
    },
  };
  for (const [name, open] of Object.entries(ways)) {
    await page.locator('.dc-prose').click();
    await open();
    await page.waitForTimeout(300);
    await expect(panel.locator(':focus'), name).toHaveCount(1);
    await panel.getByRole('button', { name: /First draft/ }).click();
    await expect(panel).toBeHidden();
    await open();
    await expect(panel).toBeVisible();
    await page.waitForTimeout(300);
    await expect(panel.locator(':focus'), `${name}, again`).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
  }
});

test('an earlier version marks what it changed, and a restore can be undone', async ({ page }) => {
  const path = await openDoc(page, '# Plan\n\nThe plan as it stands now.\n');
  const add = (markdown: string, message: string, date: string) =>
    page.request.post('/__dev/history', { data: { doc: path, markdown, message, date } });
  await add(
    '# Plan\n\nWe start in March with two teams.\n\nOld closing words.\n\n- One\n- Two\n',
    'First draft',
    '2026-12-01T10:00:00Z',
  );
  await add(
    '# Plan\n\nWe start in April with two teams.\n\nA budget nobody mentioned.\n\n- One\n- Two\n- Three\n',
    'Second pass',
    '2026-12-10T10:00:00Z',
  );
  await page.getByRole('button', { name: 'View', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Version history' }).click();
  const items = page.getByRole('region', { name: 'Version history' }).getByRole('listitem');
  await items.nth(1).getByRole('button').click();
  const preview = page.getByRole('region', { name: /^Version from/ });
  await expect(preview).toContainText('Since the version before: added removed');
  const shown = preview.locator('.dc-prose');
  await expect(shown.locator('ins')).toHaveText(['April']);
  await expect(shown.locator('del')).toHaveText(['March', 'Old closing words.']);
  await expect(shown.locator('.dc-version-added')).toHaveText([
    'A budget nobody mentioned.',
    'Three',
  ]);

  await page.getByRole('button', { name: 'Restore this version' }).click();
  const live = page.locator('.dc-page:not(.dc-history-page) .dc-prose');
  await expect(live).toContainText('We start in April');
  const notice = page.locator('.dc-notice');
  await expect(notice).toContainText('Restored the version from');
  await notice.getByRole('button', { name: 'Undo' }).click();
  await expect(live).toContainText('The plan as it stands now.');
  await expect(notice).toBeHidden();
  await expectMarkdown(page, path, (md) => expect(md).toContain('The plan as it stands now.'));
});

test('an earlier version shows its charts, formulas, callouts and toggles, for reading only', async ({
  page,
}) => {
  const path = await openDoc(page, 'Now.\n');
  await page.request.post('/__dev/history', {
    data: {
      doc: path,
      message: 'Rich',
      markdown:
        'Then, with $$a^2$$ in it.\n\n> [!WARNING]\n> Mind the step.\n\n:::chart{type=bar title="Rides"}\n```csv\nmonth,rides\nJan,10\nFeb,20\n```\n:::\n\n:::chart{type=bar src="no-such.csv" title="From a file"}\n:::\n\n$$\n\\frac{1}{2}\n$$\n\n<details>\n<summary>More</summary>\n\nHidden words.\n\n</details>\n\n- [ ] A task\n\n```js\nconst a = 1;\n```\n',
    },
  });
  await page.getByRole('button', { name: 'View', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Version history' }).click();
  await page
    .getByRole('region', { name: 'Version history' })
    .getByRole('button', { name: /Rich/ })
    .click();
  const shown = page.locator('.dc-history-page');
  await expect(shown.locator('.dc-chart svg.dc-diagram-svg')).toBeVisible();
  await expect(shown.locator('.dc-math-block .katex')).toBeVisible();
  await expect(shown.locator('.dc-math-inline .katex')).toBeVisible();
  await expect(shown.locator('.dc-callout')).toContainText('Warning');
  await expect(shown.locator('pre')).toContainText('const a = 1;');

  await expect(page.locator('.dc-history-banner')).toContainText(
    'Charts and drawings that come from a file show what is in it now.',
  );

  // Only a toggle does something, and it changes nothing but what is in sight.
  await expect(shown.getByText('Hidden words.')).toBeHidden();
  await shown.getByRole('button', { name: 'Show the content' }).click();
  await expect(shown.getByText('Hidden words.')).toBeVisible();
  await shown.locator('.dc-math-block').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await shown.getByRole('checkbox').click();
  await expect(shown.getByRole('checkbox')).not.toBeChecked();
  await page.screenshot({ path: '/tmp/ux/hist.png', fullPage: true });
  const { violations } = await new AxeBuilder({ page }).include('.dc-history-preview').analyze();
  expect(violations.map((v) => [v.id, v.nodes[0]!.html])).toEqual([]);
});

test('another document opens as it is now, also from an earlier version of the last one', async ({
  page,
}) => {
  const other = await openDoc(page, 'Another one.\n');
  const path = await openDoc(page, 'Now.\n');
  await page.request.post('/__dev/history', {
    data: { doc: path, markdown: 'Then.\n', message: 'Before' },
  });
  await runCommand(page, 'view.history');
  await page
    .getByRole('region', { name: 'Version history' })
    .getByRole('button', { name: /Before/ })
    .click();
  await expect(page.locator('.dc-history-page')).toBeVisible();
  await page.getByRole('link', { name: 'All files', exact: true }).click();
  await page
    .locator(`a[href*="${encodeURIComponent(other)}"]`)
    .first()
    .click();
  await expect(page.getByText('Another one.')).toBeVisible();
  await expect(page.locator('.dc-history-page')).toHaveCount(0);
});

test('an earlier version opens at its start, also when it is much shorter', async ({ page }) => {
  const words = Array.from({ length: 40 }, (_, i) => `Paragraph ${i} of the plan.`);
  const path = await openDoc(page, `# Plan\n\n${words.join('\n\n')}\n`);
  await page.request.post('/__dev/history', {
    data: { doc: path, markdown: '# Plan\n\nOne line.\n', message: 'Short', date: '2026-12-01' },
  });
  // The card in the margin keeps the page long.
  await page.request.post('/__dev/claude/suggest', {
    data: { doc: path, find: 'Paragraph 39', replace: 'Part 39', reason: 'Shorter.' },
  });
  await expect(page.locator('.dc-suggestion-card')).toBeVisible();
  await page.evaluate(() => scrollTo(0, 900));
  await runCommand(page, 'view.history');
  await page.getByRole('button', { name: /Short/ }).click();
  const preview = page.getByRole('region', { name: /^Version from/ });
  await expect(preview.getByRole('heading', { name: 'Plan' })).toBeInViewport();
  await expect(preview.getByText('One line.')).toBeInViewport();
  // The counts are of the document as it is now.
  await expect(page.locator('.dc-status-counts')).toHaveCount(0);
  await preview.getByRole('button', { name: 'Back to current' }).click();
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(900);
});
