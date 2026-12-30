import { expect, expectMarkdown, openDoc, test } from './fixtures';

const TABLE = '| A | B |\n| - | - |\n| 1 | 2 |\n';

test('inserts a table from the command and types in its cells with Tab', async ({ page }) => {
  const path = await openDoc(page, 'Intro.\n');
  await page.getByText('Intro.').click();
  await page.keyboard.press('End');
  expect(await page.evaluate(() => window.__dcRunCommand?.('insert.table'))).toBe(true);
  await expect(page.getByRole('toolbar', { name: 'Table' })).toBeVisible();
  await page.keyboard.type('Name');
  await page.keyboard.press('Tab');
  await page.keyboard.type('Role');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.type('Ada');
  await expectMarkdown(page, path, (md) =>
    expect(md).toMatch(/\| Name +\| Role +\| +\|\n\| -+ \| -+ \| -+ \|\n\| Ada +\| +\| +\|/),
  );
});

test('adds and removes rows and columns from the toolbar', async ({ page }) => {
  const path = await openDoc(page, TABLE);
  await page.getByRole('cell', { name: '1' }).click();
  const toolbar = page.getByRole('toolbar', { name: 'Table' });
  await expect(toolbar).toBeVisible();

  await toolbar.getByRole('button', { name: 'Rows' }).click();
  await page.getByRole('menuitem', { name: 'Insert row below' }).click();
  await page.locator('.dc-prose tr').nth(2).locator('td').first().click();
  await page.keyboard.type('3');
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('| A | B |\n| - | - |\n| 1 | 2 |\n| 3 |   |\n'),
  );

  await toolbar.getByRole('button', { name: 'Columns' }).click();
  await page.getByRole('menuitem', { name: 'Insert column right' }).click();
  await expectMarkdown(page, path, (md) => expect(md.split('\n')[0]).toBe('| A |   | B |'));

  await page.locator('.dc-prose tr').first().locator('th').nth(1).click();
  await toolbar.getByRole('button', { name: 'Columns' }).click();
  await page.getByRole('menuitem', { name: 'Delete column' }).click();
  await page.getByRole('cell', { name: '3' }).click();
  await toolbar.getByRole('button', { name: 'Rows' }).click();
  await page.getByRole('menuitem', { name: 'Delete row' }).click();
  await expectMarkdown(page, path, (md) => expect(md).toBe(TABLE));
});

test('sets column alignment, keeps a header row, and deletes the table', async ({ page }) => {
  const path = await openDoc(page, `Before.\n\n${TABLE}`);
  await page.getByRole('cell', { name: '2' }).click();
  const toolbar = page.getByRole('toolbar', { name: 'Table' });
  await toolbar.getByRole('button', { name: 'Align column center' }).click();
  await expect(toolbar.getByRole('button', { name: 'Align column center' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expectMarkdown(page, path, (md) => expect(md).toContain('| - | :-: |'));
  await toolbar.getByRole('button', { name: 'Align column right' }).click();
  await expectMarkdown(page, path, (md) => expect(md).toContain('| - | -: |'));
  await toolbar.getByRole('button', { name: 'Align column right' }).click();
  await expectMarkdown(page, path, (md) => expect(md).toContain('| - | - |'));

  // Its first row is always the header, as the file has it: also the one that is first later.
  await page.getByRole('columnheader', { name: 'A', exact: true }).click();
  await page.keyboard.press('Home');
  await toolbar.getByRole('button', { name: 'Rows' }).click();
  await page.getByRole('menuitem', { name: 'Insert row above' }).click();
  await expect(page.locator('.dc-prose tr').first().locator('th')).toHaveCount(2);
  await expect(page.locator('.dc-prose th')).toHaveCount(2);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('.dc-prose tr').first().locator('th')).toHaveText(['A', 'B']);

  // The toolbar is reachable from the keyboard and Escape returns to the cell.
  await page.getByRole('cell', { name: '1' }).click();
  await page.keyboard.press('Alt+F10');
  await expect(toolbar.getByRole('button', { name: 'Rows' })).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(toolbar.getByRole('button', { name: 'Delete table' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('.dc-prose table')).toHaveCount(0);
  await expectMarkdown(page, path, (md) => expect(md).toBe('Before.\n'));
});

test('the cursor goes to the new row or column', async ({ page }) => {
  const path = await openDoc(page, TABLE);
  await page.getByRole('cell', { name: '1' }).click();
  const toolbar = page.getByRole('toolbar', { name: 'Table' });
  await toolbar.getByRole('button', { name: 'Rows' }).click();
  await page.getByRole('menuitem', { name: 'Insert row below' }).click();
  await page.keyboard.type('3');
  await toolbar.getByRole('button', { name: 'Columns' }).click();
  await page.getByRole('menuitem', { name: 'Insert column left' }).click();
  await page.keyboard.type('4');
  await expectMarkdown(page, path, (md) =>
    expect(md.replace(/ +/g, ' ')).toBe('| | A | B |\n| - | - | - |\n| | 1 | 2 |\n| 4 | 3 | |\n'),
  );
});

test('a new row and a new column are aligned as the file says', async ({ page }) => {
  await openDoc(page, '| A | B |\n| - | -: |\n| 1 | 2 |\n');
  await page.getByRole('cell', { name: '2' }).click();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.type('300');
  await expect(page.getByRole('cell', { name: '300' })).toHaveCSS('text-align', 'right');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.type('30');
  await expect(page.getByRole('cell', { name: '30', exact: true })).toHaveCSS(
    'text-align',
    /start|left/,
  );
});

test('a column is aligned from the command menu', async ({ page }) => {
  const path = await openDoc(page, TABLE);
  await page.getByRole('cell', { name: '2' }).click();
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('align column right');
  await page.keyboard.press('Enter');
  await expectMarkdown(page, path, (md) => expect(md).toMatch(/\| -+ \| -+: \|/));
});

test('a table with many columns breaks no word and scrolls', async ({ page }) => {
  const names = [
    'Destination',
    'Accommodation',
    'Transportation',
    'Responsibility',
    'Confirmation',
    'Reimbursement',
    'Miscellaneous',
    'Availability',
  ];
  await openDoc(
    page,
    `| ${names.join(' | ')} |\n|${' --- |'.repeat(names.length)}\n| ${names.map(() => 'x').join(' | ')} |\n`,
  );
  const heights = await page
    .locator('.dc-prose th p')
    .evaluateAll((all) => all.map((p) => p.getBoundingClientRect().height));
  expect(Math.max(...heights)).toBeLessThan(40);
  const wrap = page.locator('.dc-prose .tableWrapper');
  expect(await wrap.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('the slash menu in a cell offers what a cell can hold, and puts blocks after the table', async ({
  page,
}) => {
  const path = await openDoc(page, `${TABLE}\nAfter.\n`);
  await page.getByRole('cell', { name: '2' }).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' /');
  const menu = page.getByRole('listbox');
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('option', { name: /Bulleted list/ })).toHaveCount(0);
  await page.keyboard.type('divider');
  await page.keyboard.press('Enter');
  await expectMarkdown(page, path, (md) =>
    expect(md).toMatch(/\| 1 \| 2 +\|\n\n(---|\*\*\*)\n\nAfter\.\n$/),
  );
});

test('several cells take a comment, a question for Claude and a look together', async ({
  page,
}) => {
  const path = await openDoc(
    page,
    '| Month | Cost |\n| - | - |\n| June | 10 |\n| July | 20 |\n| August | 30 |\n',
  );
  const select = async (from: string, to: string) => {
    const [a, b] = [from, to].map((name) => page.getByRole('cell', { name, exact: true }));
    await a!.hover();
    await page.mouse.down();
    await b!.hover();
    await page.mouse.up();
    await expect(page.locator('.dc-prose .selectedCell').first()).toBeVisible();
  };
  const bar = page.getByRole('toolbar', { name: 'Format selection' });
  await select('June', '20');
  await expect(bar).toBeVisible();
  const table = (await page.getByRole('toolbar', { name: 'Table' }).boundingBox())!;
  await expect
    .poll(async () => (await bar.boundingBox())!.y)
    .toBeGreaterThan(table.y + table.height);
  await expect(bar.getByRole('button', { name: 'Link' })).toHaveCount(0);
  await bar.getByRole('button', { name: 'Bold' }).click();
  await expectMarkdown(page, path, (md) => {
    for (const words of ['June', '10', 'July', '20']) expect(md).toContain(`**${words}**`);
    expect(md).not.toContain('**August**');
  });
  // From the last cell back to the first: what is asked about is still all of them, in order.
  await select('20', 'June');
  await bar.getByRole('button', { name: 'Ask AI' }).click();
  await expect(page.locator('.dc-thread')).toContainText(/June\s*10\s*July\s*20/);
  await expect(page.locator('.dc-prose .dc-comment')).toHaveCount(4);
  await page.keyboard.press('Escape');
  await select('June', '20');
  await page.keyboard.press('Alt+a');
  await expect(page.locator('.dc-thread')).toContainText(/June\s*10\s*July\s*20/);
});

test('rows and columns move, and the header row stays first', async ({ page }) => {
  const path = await openDoc(page, '| A | B |\n| - | -: |\n| 1 | 2 |\n| 3 | 4 |\n');
  const toolbar = page.getByRole('toolbar', { name: 'Table' });
  const pick = async (menu: string, item: string) => {
    await toolbar.getByRole('button', { name: menu, exact: true }).click();
    await page.getByRole('menuitem', { name: item }).click();
  };
  await page.getByRole('cell', { name: '3' }).click();
  await pick('Rows', 'Move row up');
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('| A |  B |\n| - | -: |\n| 3 |  4 |\n| 1 |  2 |\n'),
  );
  // The cursor went along, and there is no place above the header row.
  await page.keyboard.type('x');
  await toolbar.getByRole('button', { name: 'Rows', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Move row up' })).toBeDisabled();
  await page.getByRole('menuitem', { name: 'Move row down' }).click();
  await pick('Columns', 'Move column right');
  await expectMarkdown(page, path, (md) => {
    expect(md).toMatch(/^\| +B \| A +\|\n\| -: \| -+ +\|\n\| +2 \| 1 +\|\n\| +4 \| (x3|3x) +\|\n$/);
  });
  await page.keyboard.press('Control+z');
  await expectMarkdown(page, path, (md) => expect(md).toMatch(/^\| A +\| +B \|/));

  await page.getByRole('columnheader', { name: 'B' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Move row or column' }).click();
  await expect(page.getByRole('menuitem', { name: 'Move row up' })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'Move column left' }).click();
  await expectMarkdown(page, path, (md) => expect(md).toMatch(/^\| +B \| A +\|/));
});

test('Shift and the arrows select past a table, and back', async ({ page }) => {
  const path = await openDoc(page, `First.\n\n- item\n\n${TABLE}\nAfter.\n\nLast.\n`);
  const chosen = () => page.evaluate(() => getSelection()!.toString().replace(/\s+/g, ' ').trim());
  await page.getByText('First.').click();
  await page.keyboard.press('Shift+ArrowDown');
  await expect.poll(chosen).toMatch(/^ite/);
  for (const words of ['item A B 1 2', 'item A B 1 2 After.']) {
    await page.keyboard.press('Shift+ArrowDown');
    await expect.poll(chosen).toBe(words);
  }
  await page.keyboard.press('Shift+ArrowUp');
  await page.keyboard.press('Shift+ArrowUp');
  await expect.poll(chosen).not.toContain('A B');
  await page.keyboard.press('Shift+ArrowDown');
  await expect.poll(chosen).toContain('A B 1 2');
  await page.keyboard.press('Delete');
  await expectMarkdown(page, path, (md) => {
    expect(md).not.toContain('|');
    expect(md).toContain('After.');
  });

  // From below, and a letter at a time.
  await page.keyboard.press('Control+z');
  await page.getByText('After.').click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+ArrowLeft');
  await expect.poll(chosen).toBe('A B 1 2');
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(chosen).toBe('');
});
