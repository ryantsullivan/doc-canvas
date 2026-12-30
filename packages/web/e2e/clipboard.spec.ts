import type { Page } from '@playwright/test';
import { expect, expectMarkdown, openDoc, runCommand, test } from './fixtures';

const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

async function paste(page: Page, data: Record<string, string>) {
  await page.locator('.dc-prose').evaluate((el, items) => {
    const dt = new DataTransfer();
    for (const [type, value] of Object.entries(items)) dt.setData(type, value);
    el.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }),
    );
  }, data);
}

test.describe('copy as Markdown', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

  test('copies the whole doc, or only the selection', async ({ page }) => {
    await openDoc(
      page,
      '# Notes\n\nSome **bold** text and a [link](https://example.com).\n\n- one\n- two\n',
    );
    await page.locator('.dc-prose').click();
    await page.keyboard.press(`${mod}+End`);
    await runCommand(page, 'clipboard.copyMarkdown');
    await expect(page.locator('#dc-live').last()).toHaveText('Copied the document as Markdown.');
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe('# Notes\n\nSome **bold** text and a [link](https://example.com).\n\n- one\n- two\n');

    // Select the paragraph's line.
    await page.getByText('Some').click();
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');
    // ProseMirror reads a keyboard selection change a moment later; retry until it has, then read
    // the clipboard only once the write has finished, so the read never races it.
    await expect(async () => {
      await runCommand(page, 'clipboard.copyMarkdown');
      await expect(page.locator('#dc-live').last()).toHaveText(
        'Copied the selection as Markdown.',
        {
          timeout: 500,
        },
      );
    }).toPass();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe('Some **bold** text and a [link](https://example.com).\n');
  });
});

test.describe('copy', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

  test('a place that takes only plain text gets the words, without Markdown signs', async ({
    page,
  }) => {
    await openDoc(
      page,
      '## Goals\n\nShip the **whole** [canvas](https://a.example).\n\n- One\n- Two\n',
    );
    await page.locator('.dc-prose').click();
    await page.keyboard.press(`${mod}+a`);
    await page.keyboard.press(`${mod}+c`);
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe('Goals\n\nShip the whole canvas.\n\n- One\n- Two');
    await page.getByText('whole').dblclick();
    await page.keyboard.press(`${mod}+c`);
    await page.keyboard.press(`${mod}+f`);
    await page.keyboard.press(`${mod}+a`);
    await page.keyboard.press(`${mod}+v`);
    await expect(page.locator('input:focus')).toHaveValue('whole');
  });
});

test('pasting plain text that is Markdown inserts rich content', async ({ page }) => {
  const path = await openDoc(page, 'Start.\n');
  await page.getByText('Start.').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await paste(page, { 'text/plain': '## Pasted\n\n- first\n- **second**\n\n> quoted\n' });
  await expect(page.getByRole('heading', { level: 2, name: 'Pasted' })).toBeVisible();
  await expect(page.locator('.dc-prose li strong')).toHaveText('second');
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('Start.\n\n## Pasted\n\n- first\n- **second**\n\n> quoted\n'),
  );
});

test('plain text without Markdown pastes as text, and inline Markdown flows into the line', async ({
  page,
}) => {
  const path = await openDoc(page, 'Hello\n');
  await page.getByText('Hello').click();
  await page.keyboard.press('End');
  await paste(page, { 'text/plain': ' and *maybe* 2 * 3' });
  await expectMarkdown(page, path, (md) => expect(md).toBe('Hello and *maybe* 2 \\* 3\n'));
  await paste(page, { 'text/plain': ' with `code` inside' });
  await expect(page.locator('.dc-prose p code')).toHaveText('code');
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('Hello and *maybe* 2 \\* 3 with `code` inside\n'),
  );
});

test('pasted HTML is sanitised: scripts and event handlers are dropped', async ({ page }) => {
  const path = await openDoc(page, 'Before.\n');
  await page.getByText('Before.').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.evaluate(() => ((window as unknown as { __pwned: number }).__pwned = 0));
  await paste(page, {
    'text/html':
      '<h3 onclick="window.__pwned=1">Safe heading</h3><script>window.__pwned=2</script>' +
      '<p>Kept <strong>bold</strong> <a href="https://example.com" onmouseover="window.__pwned=3">link</a></p>' +
      '<img src="x" onerror="window.__pwned=4"><iframe src="https://example.com"></iframe>' +
      '<style>p{color:red}</style>',
    'text/plain': 'Safe heading Kept bold link',
  });
  await expect(page.getByRole('heading', { level: 3, name: 'Safe heading' })).toBeVisible();
  await expect(
    page.locator('.dc-prose [onclick], .dc-prose [onmouseover], .dc-prose [onerror]'),
  ).toHaveCount(0);
  await expect(page.locator('.dc-prose script, .dc-prose iframe, .dc-prose style')).toHaveCount(0);
  await page.locator('.dc-prose h3').click();
  await page.locator('.dc-prose a').hover();
  expect(await page.evaluate(() => (window as unknown as { __pwned: number }).__pwned)).toBe(0);
  await expectMarkdown(page, path, (md) => {
    expect(md).toContain('### Safe heading');
    expect(md).toContain('Kept **bold** [link](https://example.com)');
    expect(md).not.toMatch(/pwned|script|color:red/);
  });
});

test('a list copied from Word on a computer becomes a list, with its levels', async ({ page }) => {
  const path = await openDoc(page, 'Start.\n');
  await page.locator('.dc-prose').click();
  await page.keyboard.press(`${mod}+End`);
  await page.keyboard.press('Enter');
  const line = (level: number, marker: string, text: string) =>
    `<p class=MsoListParagraph style='mso-list:l0 level${level} lfo1'><![if !supportLists]>` +
    `<span style='mso-list:Ignore'>${marker}<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;` +
    `</span></span><![endif]>${text}</p>`;
  await paste(page, {
    'text/html':
      line(1, '·', 'Seeds') +
      line(2, 'o', 'Beans') +
      line(1, '·', 'Tools') +
      '<p class=MsoNormal>Then:</p>' +
      line(1, '1.', 'Dig') +
      line(1, '2.', 'Plant'),
  });
  await expectMarkdown(page, path, (md) => {
    expect(md).toMatch(/- Seeds\n+ {2}- Beans\n+- Tools\n\nThen:\n\n1\. Dig\n+2\. Plant/);
    expect(md).not.toMatch(/·|1\. 1\./);
  });
});

test('numbers from a spreadsheet stay on their side', async ({ page }) => {
  const path = await openDoc(page, 'Start.\n');
  await page.locator('.dc-prose').click();
  await page.keyboard.press(`${mod}+End`);
  await page.keyboard.press('Enter');
  await paste(page, {
    'text/html':
      '<table><tr><td>Month</td><td>Rides</td></tr><tr><td>May</td><td align=right>120</td></tr>' +
      '<tr><td>June</td><td align=right>148</td></tr></table>',
  });
  await expectMarkdown(page, path, (md) => expect(md).toMatch(/\| -+ \| -+: \|/));
});

test('merged cells of a pasted table come apart, so that each number keeps its column', async ({
  page,
}) => {
  const path = await openDoc(page, 'Start.\n');
  await page.locator('.dc-prose').click();
  await page.keyboard.press(`${mod}+End`);
  await page.keyboard.press('Enter');
  // The heading over two columns, a team over two rows, a total over two columns, and a column that no
  // cell starts in.
  await paste(page, {
    'text/html':
      '<table><tr><th>Team</th><th>Month</th><th>Plan</th><th colspan=2>Actual</th></tr>' +
      '<tr><td rowspan=2>North</td><td>May</td><td>10</td><td colspan=2>12</td></tr>' +
      '<tr><td>June</td><td>11</td><td colspan=2>13</td></tr>' +
      '<tr><td colspan=3>Total actual</td><td colspan=2>25</td></tr></table>',
  });
  await expectMarkdown(page, path, (md) =>
    expect(md.replace(/ +/g, ' ').split('\n').slice(2)).toEqual([
      '| Team | Month | Plan | Actual |',
      expect.stringMatching(/^\|( -+ \|){4}$/),
      '| North | May | 10 | 12 |',
      '| | June | 11 | 13 |',
      '| Total actual | | | 25 |',
      '',
    ]),
  );
  // The page shows what the file holds.
  await expect(page.locator('.dc-prose tr').last().locator('td')).toHaveCount(4);
  await expect(
    page.locator('.dc-prose :is([colspan="2"], [colspan="3"], [rowspan="2"])'),
  ).toHaveCount(0);
});
