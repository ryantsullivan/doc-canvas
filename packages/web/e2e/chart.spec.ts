import { expect, markdownOf, openDoc, runCommand, test } from './fixtures';

const chart = (attrs: string, csv: string) =>
  `:::chart{${attrs}}\n\`\`\`csv\n${csv.trim()}\n\`\`\`\n:::\n`;

const QUARTERS = 'quarter,revenue,cost\nQ1,$10,$4\nQ2,$12,$5\nQ3,$9,$6';

test('an inline chart is drawn in the page and shows values on hover (R5)', async ({ page }) => {
  await openDoc(page, `# Charts\n\n${chart('type=bar title="Revenue by quarter"', QUARTERS)}`);
  const svg = page.locator('.dc-chart svg.dc-diagram-svg');
  await expect(svg).toBeVisible();
  await expect(svg).toHaveAttribute('aria-label', 'Revenue by quarter');
  const bar = svg.locator('[data-anchor="bar-Q2-revenue"]');
  await expect(bar).toHaveAttribute('aria-label', 'Q2 · revenue: $12');
  await bar.hover();
  await expect(page.locator('.dc-chart-tip')).toHaveText('Q2 · revenue: $12');
  // The browser's own tooltip would repeat it.
  await expect(bar.locator('title')).toHaveCount(0);
  await page.locator('.dc-prose h1').hover();
  await expect(page.locator('.dc-chart-tip')).toHaveCount(0);
});

for (const kind of ['line', 'area', 'pie'] as const) {
  test(`a ${kind} chart draws its marks`, async ({ page }) => {
    await openDoc(page, `# Charts\n\n${chart(`type=${kind} x=quarter y=revenue`, QUARTERS)}`);
    const marks = page.locator('.dc-chart svg [data-tip]');
    await expect(marks.first()).toBeVisible();
    expect(await marks.count()).toBeGreaterThanOrEqual(3);
    await expect(marks.filter({ hasNot: page.locator('title') }).first()).toHaveAttribute(
      'aria-label',
      /Q1.*\$10/,
    );
  });
}

test('a chart reads its rows from a CSV file in the repo', async ({ page }) => {
  const doc = `e2e/${Math.random().toString(36).slice(2)}.md`;
  const res = await page.request.post(
    `/api/doc/assets?doc=${encodeURIComponent(doc)}&name=sales.csv`,
    {
      data: 'month,sales\nJan,3\nFeb,7\nMar,5\n',
      headers: { 'content-type': 'text/csv' },
    },
  );
  expect(res.ok()).toBeTruthy();
  await openDoc(
    page,
    '# Sales\n\n:::chart{type=bar src="assets/sales.csv" title="Sales"}\n:::\n',
    doc,
  );
  const bar = page.locator('.dc-chart svg [data-anchor="bar-Feb-sales"]');
  await expect(bar).toHaveAttribute('aria-label', /Feb.*7/);
});

test('a chart that cannot be drawn says why', async ({ page }) => {
  await openDoc(page, `# Charts\n\n${chart('type=bar y=profit', QUARTERS)}`);
  await expect(page.locator('.dc-chart .dc-diagram-issues')).toContainText(
    'There is no column called "profit"',
  );
  const doc = `e2e/${Math.random().toString(36).slice(2)}.md`;
  await openDoc(page, '# Sales\n\n:::chart{type=bar src="assets/none.csv"}\n:::\n', doc);
  await expect(page.locator('.dc-chart .dc-diagram-issues')).toContainText(
    'The data file assets/none.csv could not be read.',
  );
});

test('values can be read from the keyboard once the chart is selected', async ({ page }) => {
  await openDoc(page, `# Charts\n\n${chart('type=bar title="Revenue"', QUARTERS)}`);
  await expect(page.locator('.dc-chart svg')).toBeVisible();
  await page.locator('.dc-chart').click({ position: { x: 4, y: 4 } });
  await page.keyboard.press('Tab');
  const focused = page.locator('.dc-chart [data-tip]:focus');
  await expect(focused).toHaveCount(1);
  await expect(page.locator('.dc-chart-tip')).toHaveText(
    (await focused.getAttribute('aria-label'))!,
  );
});

test('the chart passes an accessibility check', async ({ page }) => {
  const { default: AxeBuilder } = await import('@axe-core/playwright');
  await openDoc(page, `# Charts\n\n${chart('type=bar title="Revenue"', QUARTERS)}`);
  await expect(page.locator('.dc-chart svg')).toBeVisible();
  await page.locator('.dc-chart [data-anchor="bar-Q1-revenue"]').hover();
  const results = await new AxeBuilder({ page }).include('.dc-chart').analyze();
  expect(
    results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(', ')}`),
  ).toEqual([]);
});

test('a chart fetches only from the repo, and follows its data file', async ({ page }) => {
  const outside: string[] = [];
  page.on('request', (r) => {
    if (/elsewhere\.example|\/api\/workspace\?x/.test(r.url())) outside.push(r.url());
  });
  await openDoc(
    page,
    '# Charts\n\n:::chart{src="//elsewhere.example/x.csv"}\n:::\n\n:::chart{src="/api/doc/workspace?x=1"}\n:::\n',
  );
  await expect(page.locator('.dc-chart .dc-diagram-issues').first()).toContainText(
    'A chart reads its data from a file in the project.',
  );
  expect(outside).toEqual([]);

  const doc = `e2e/${Math.random().toString(36).slice(2)}.md`;
  const write = (name: string, csv: string) =>
    page.request.post(`/api/doc/assets?doc=${encodeURIComponent(doc)}&name=${name}`, {
      data: csv,
      headers: { 'content-type': 'text/csv' },
    });
  await write('a.csv', 'month,sales\nJan,3\nFeb,7\n');
  const path = await openDoc(page, '# Sales\n\n:::chart{type=bar src="assets/a.csv"}\n:::\n', doc);
  const feb = page.locator('.dc-chart svg [data-anchor="bar-Feb-sales"]');
  await expect(feb).toHaveAttribute('aria-label', /Feb.*7/);
  // The file changes on disk: the chart follows.
  await write('a.csv', 'month,sales\nJan,3\nFeb,9\n');
  await expect(feb).toHaveAttribute('aria-label', /Feb.*9/, { timeout: 10_000 });
  // The block points at a file that is not there: no stale rows, a reason instead.
  await page.request.post('/__dev/seed', {
    data: { path, markdown: '# Sales\n\n:::chart{type=bar src="assets/typo.csv"}\n:::\n' },
  });
  await expect(page.locator('.dc-chart .dc-diagram-issues')).toContainText(
    'The data file assets/typo.csv could not be read.',
  );
  await expect(page.locator('.dc-chart svg.dc-diagram-svg')).toHaveCount(0);
});

test('a chart is made and changed without Claude', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const path = await openDoc(page, '# Sales\n\nx\n');
  await page.locator('.dc-prose p').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Backspace');
  await page.keyboard.type('/chart');
  await expect(page.getByRole('option').first()).toHaveText(/^Chart$/);
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'New chart' });
  await expect(dialog.getByRole('textbox', { name: 'Title' })).toBeFocused();
  await page.keyboard.type('Sales by month');
  await expect(dialog.locator('.dc-chart-preview svg')).toBeVisible();

  // Rows from a spreadsheet, on the first cell.
  await page.evaluate(() =>
    navigator.clipboard.writeText('Month\tSales\tCosts\nJan\t3\t2\nFeb\t7\t4\n'),
  );
  await dialog.getByRole('textbox', { name: 'Name of column 1' }).focus();
  await page.keyboard.press('Control+v');
  await expect(dialog.getByRole('textbox', { name: 'Costs, row 2' })).toHaveValue('4');
  await dialog.getByRole('button', { name: 'Remove column Costs' }).click();
  await dialog.getByRole('radio', { name: 'Lines' }).check();
  await dialog.getByRole('button', { name: 'Add chart' }).click();
  const markdown = () => markdownOf(page, path);
  await expect
    .poll(markdown)
    .toContain(
      ':::chart{type=line title="Sales by month"}\n```csv\nMonth,Sales\nJan,3\nFeb,7\n```\n:::',
    );

  await page.locator('.dc-chart').click({ position: { x: 8, y: 8 } });
  await page.keyboard.press('Enter');
  const edit = page.getByRole('dialog', { name: 'Edit chart' });
  const last = edit.getByRole('textbox', { name: 'Sales, row 2' });
  await last.fill('9');
  await last.press('Enter');
  await expect(edit.getByRole('textbox', { name: 'Sales, row 3' })).toBeFocused();
  // Ctrl+Alt+Enter accepts a suggestion, and leaves words that are not finished alone.
  await last.fill('8');
  await last.press('Control+Alt+Enter');
  await last.fill('9');
  await page.keyboard.press('Control+Enter');
  await expect.poll(markdown).toContain('Feb,9\n```');
  await page.keyboard.press('Control+z');
  await expect.poll(markdown).toContain('Feb,7\n```');
});

test('a table pasted into a new chart takes the place of the example', async ({ page }) => {
  await openDoc(page, 'Text.\n');
  await page.getByText('Text.').click();
  await runCommand(page, 'insert.chart');
  const dialog = page.getByRole('dialog', { name: /chart/i });
  const cells = dialog.getByRole('table').getByRole('textbox');
  await cells.nth(3).focus();
  await cells.nth(3).evaluate((el) => {
    const data = new DataTransfer();
    data.setData('text/plain', 'City\tRides\nOslo\t12\nBern\t9');
    el.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
    );
  });
  await expect(cells.nth(0)).toHaveValue('City');
  await expect(cells.nth(1)).toHaveValue('Rides');
  await expect(dialog.locator('svg [data-anchor="bar-Oslo-Rides"]')).toBeVisible();
  await expect(dialog.locator('svg [data-anchor^="bar-"]')).toHaveCount(2);
});

test('a cell that is not a number leaves a gap, or the editor says what it leaves out', async ({
  page,
}) => {
  await openDoc(page, 'Text.\n');
  await page.getByText('Text.').click();
  await runCommand(page, 'insert.chart');
  const dialog = page.getByRole('dialog', { name: /chart/i });
  const cells = dialog.getByRole('table').getByRole('textbox');
  await cells.nth(3).focus();
  await cells.nth(3).evaluate((el) => {
    const data = new DataTransfer();
    data.setData('text/plain', 'Month\tTeam A\tTeam B\nMay\t12\tn/a\nJune\t9\t11');
    el.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
    );
  });
  const bars = dialog.locator('svg [data-anchor^="bar-"]');
  await expect(bars).toHaveCount(3);
  await expect(dialog.getByRole('status')).toBeHidden();
  await cells.nth(5).fill('about 10');
  await expect(bars).toHaveCount(2);
  await expect(dialog.getByRole('status')).toHaveText(
    '“about 10” in row 1 of “Team B” is not a number, so the chart leaves that column out.',
  );
});

test('Escape asks before it throws away a changed chart', async ({ page }) => {
  await openDoc(page, 'Text.\n');
  await page.getByText('Text.').click();
  await runCommand(page, 'insert.chart');
  const dialog = page.getByRole('dialog', { name: 'New chart' });
  const title = dialog.getByRole('textbox', { name: 'Title' });
  await expect(title).toBeFocused();
  await page.keyboard.type('Rides');
  await page.keyboard.press('Escape');
  await expect(dialog.getByText('Close without adding this chart?')).toBeVisible();
  // Escape again goes back to where the person was.
  await page.keyboard.press('Escape');
  await expect(title).toBeFocused();
  await expect(title).toHaveValue('Rides');
  await page.keyboard.press('Escape');
  await dialog.getByRole('button', { name: 'Discard' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.dc-chart')).toHaveCount(0);
  await expect(page.locator('.dc-prose')).toBeFocused();

  // With nothing changed there is nothing to ask.
  await runCommand(page, 'insert.chart');
  await expect(title).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('a person points things out in a chart', async ({ page }) => {
  const path = await openDoc(page, `# Charts\n\n${chart('type=bar title="Revenue"', QUARTERS)}`);
  await page.locator('.dc-chart svg').dblclick({ position: { x: 4, y: 4 } });
  const editor = page.getByRole('dialog');
  await editor.getByText('Point things out').click();
  await editor.getByLabel('Highlight').fill('Q2');
  await editor.getByLabel('Notes').fill('Q2: New prices');
  await editor.getByLabel('Lines to compare with').fill('11: Target');
  await editor.getByRole('button', { name: 'Save' }).click();
  const drawn = page.locator('.dc-chart svg');
  await expect(drawn.locator('[data-note="Q2"]')).toContainText('New prices');
  await expect(drawn.locator('[data-line="11"]')).toContainText('Target');
  await expect
    .poll(() => markdownOf(page, path))
    .toContain('highlight=Q2 notes="Q2: New prices" lines="11: Target"');
  // They are open to change the next time.
  await page.locator('.dc-chart svg').dblclick({ position: { x: 4, y: 4 } });
  await expect(editor.getByLabel('Notes')).toHaveValue('Q2: New prices');
});
