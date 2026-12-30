import type { Page } from '@playwright/test';
import type { Editor } from '@tiptap/core';
import { expect, expectMarkdown, openDoc, test } from './fixtures';

/** A Mermaid code block shows its drawing as the person types, and becomes a diagram (R6). */

const CHART = ['graph LR', '  A[Draft] --> B[Review]'].join('\n');

const DOC = ['# Flow', '', '```mermaid', CHART, '```', '', 'After the chart.', ''].join('\n');

async function openChart(page: Page, markdown = DOC) {
  const path = await openDoc(page, markdown);
  const pane = page.locator('.dc-code .dc-mermaid');
  const svg = pane.locator('svg.dc-diagram-svg');
  return { path, pane, svg };
}

/** Puts the caret at the end of the code block's last line and types there. */
async function typeInChart(page: Page, text: string) {
  await page.locator('.dc-code code').click();
  await page.evaluate(() => {
    const code = document.querySelector('.dc-code code')!;
    const range = document.createRange();
    range.selectNodeContents(code);
    range.collapse(false);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
  });
  await page.keyboard.type(text);
}

test('a Mermaid block is drawn under its code in the page colours', async ({ page }) => {
  const { pane, svg } = await openChart(page);
  await expect(svg).toBeVisible();
  await expect(svg.locator('text', { hasText: 'Draft' })).toBeVisible();
  await expect(svg.locator('text', { hasText: 'Review' })).toBeVisible();
  // The picker names the language, and there is no highlighting grammar to fight with.
  await expect(page.getByRole('button', { name: 'Code language: Mermaid' })).toBeVisible();
  // Drawn with the canvas's tokens, not fixed colours.
  const ink = await svg
    .locator('text', { hasText: 'Draft' })
    .evaluate((el) => getComputedStyle(el).fill);
  expect(ink).not.toBe('rgb(0, 0, 0)');
  await expect(pane.getByRole('button', { name: 'Convert to diagram' })).toBeEnabled();
});

test('the drawing follows the text as the person types', async ({ page }) => {
  const { svg } = await openChart(page);
  await expect(svg.locator('text', { hasText: 'Review' })).toBeVisible();
  await typeInChart(page, '\n  B --> C[Ship]');
  await expect(svg.locator('text', { hasText: 'Ship' })).toBeVisible();
});

test('a slow drawing is replaced only by the newest text, never by an older answer', async ({
  page,
}) => {
  const { svg } = await openChart(page);
  await expect(svg.locator('text', { hasText: 'Review' })).toBeVisible();
  await page.request.post('/__dev/mermaid-delay', { data: { match: 'SlowOne', ms: 1200 } });
  await typeInChart(page, '\n  B --> C[SlowOne]');
  // Wait past the settle time so the first answer is on its way, then change the text again.
  await page.waitForTimeout(600);
  await typeInChart(page, '\n  C --> D[Two]');
  // The last drawing stays while the new one is made.
  await expect(svg.locator('text', { hasText: 'Review' })).toBeVisible();
  await expect(svg.locator('text', { hasText: 'Two' })).toBeVisible({ timeout: 8000 });
  await expect(page.locator('.dc-mermaid .dc-diagram-issues')).toHaveCount(0);
});

/** The block id of the doc's only code block. */
async function codeBid(page: Page): Promise<string> {
  return page.evaluate(() => {
    const ed = (document.querySelector('.ProseMirror') as unknown as { editor: Editor }).editor;
    let bid = '';
    ed.state.doc.descendants((n) => {
      if (n.type.name === 'codeBlock') bid = String(n.attrs.bid);
    });
    return bid;
  });
}

test('an answer overtaken by another window is asked for again', async ({ page }) => {
  const { svg } = await openChart(page);
  await expect(svg.locator('text', { hasText: 'Review' })).toBeVisible();
  await page.request.post('/__dev/mermaid-delay', { data: { match: 'Retried', ms: 1000 } });
  await typeInChart(page, '\n  B --> C[Retried]');
  await page.waitForTimeout(600);
  // Another window on the doc asks for this block meanwhile, so this window's answer is stale.
  await page.request.post('/api/doc/mermaid', {
    data: { text: 'graph LR\n  X[Elsewhere]', block: await codeBid(page) },
  });
  await expect(svg.locator('text', { hasText: 'Retried' })).toBeVisible({ timeout: 8000 });
});

test('a fence written in capitals is still a Mermaid chart', async ({ page }) => {
  const { svg } = await openChart(page, DOC.replace('```mermaid', '```Mermaid'));
  await expect(svg.locator('text', { hasText: 'Review' })).toBeVisible();
});

test('a line typed while converting is never lost', async ({ page }) => {
  const { pane, svg } = await openChart(page, DOC.replace('B[Review]', 'B[SlowConvert]'));
  await expect(svg.locator('text', { hasText: 'SlowConvert' })).toBeVisible();
  await page.request.post('/__dev/mermaid-delay', { data: { match: 'SlowConvert', ms: 1200 } });
  await pane.getByRole('button', { name: 'Convert to diagram' }).click();
  await typeInChart(page, '\n  B --> C[Late]');
  await expect(
    page.locator('[role="status"]', { hasText: 'changed while it was converted' }).first(),
  ).toBeAttached({ timeout: 8000 });
  await expect(page.locator('.dc-code code')).toContainText('C[Late]');
  await expect(page.locator('.dc-diagram')).toHaveCount(0);
});

test('a chart that does not parse says why, and cannot be converted', async ({ page }) => {
  const { pane } = await openChart(
    page,
    ['# Flow', '', '```mermaid', 'pie title Pets', '  "Dogs" : 3', '```', ''].join('\n'),
  );
  const issues = pane.locator('.dc-diagram-issues');
  await expect(issues).toBeVisible();
  await expect(issues).not.toBeEmpty();
  await expect(pane.locator('svg.dc-diagram-svg')).toHaveCount(0);
  await expect(issues).toContainText('Only Mermaid flowcharts');
  await expect(pane.getByRole('button', { name: 'Convert to diagram' })).toBeDisabled();
});

test('a half-written line is noted, and finishing it draws it', async ({ page }) => {
  const { pane, svg } = await openChart(
    page,
    ['# Flow', '', '```mermaid', 'graph LR', '  A[Draft] -->', '```', ''].join('\n'),
  );
  // The part that reads is drawn, with a note on the line that does not.
  await expect(svg.locator('text', { hasText: 'Draft' })).toBeVisible();
  await expect(pane.locator('.dc-mermaid-warnings')).toContainText('Line 2');
  await typeInChart(page, ' B[Review]');
  await expect(svg.locator('text', { hasText: 'Review' })).toBeVisible();
  await expect(pane.locator('.dc-mermaid-warnings')).toHaveCount(0);
});

test('converting makes an editable diagram, and undo brings the code back', async ({ page }) => {
  const { path, pane, svg } = await openChart(page);
  await expect(svg).toBeVisible();
  await pane.getByRole('button', { name: 'Convert to diagram' }).click();
  const diagram = page.locator('.dc-diagram svg.dc-diagram-svg');
  await expect(diagram).toBeVisible();
  await expect(page.locator('.dc-code')).toHaveCount(0);
  await expect(diagram.locator('text[data-label]', { hasText: 'Review' })).toBeVisible();
  await expectMarkdown(page, path, (md) => {
    expect(md).toMatch(/:::diagram\{id=[a-z0-9-]+\}/);
    expect(md).not.toContain('```mermaid');
    expect(md).toContain('After the chart.');
  });
  // Its parts can be picked like any diagram's.
  const part = diagram.locator('[data-anchor]').first();
  const box = (await part.boundingBox())!;
  await page.mouse.click(box.x + 4, box.y + 4);
  await expect(page.getByRole('toolbar', { name: 'Diagram part' })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.locator('.dc-prose').getByText('After the chart.').click();
  await page.keyboard.press('Control+z');
  await expect(page.locator('.dc-code .dc-mermaid')).toBeVisible();
  await expect(page.locator('.dc-diagram')).toHaveCount(0);
  await expectMarkdown(page, path, (md) => expect(md).toContain('```mermaid\ngraph LR'));
});

test('a chart over the size limit is not sent for drawing', async ({ page }) => {
  const lines = ['graph LR'];
  for (let i = 0; lines.join('\n').length < 66 * 1024; i++)
    lines.push(`  N${i}[Step ${i}] --> N${i + 1}`);
  const { pane } = await openChart(page, ['```mermaid', ...lines, '```', ''].join('\n'));
  await expect(pane.locator('.dc-diagram-issues')).toContainText('over 64 KB');
  await expect(pane.locator('svg.dc-diagram-svg')).toHaveCount(0);
  await expect(pane.getByRole('button', { name: 'Convert to diagram' })).toBeDisabled();
});

test('the preview meets WCAG 2.2 AA in both themes', async ({ page }) => {
  const { default: AxeBuilder } = await import('@axe-core/playwright');
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: theme as 'light' | 'dark' });
    const { svg } = await openChart(page);
    await expect(svg).toBeVisible();
    await page.mouse.move(4, 4);
    await page.waitForTimeout(400);
    const results = await new AxeBuilder({ page })
      .include('.dc-code')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(results.violations.map((v) => `${theme}: ${v.id} ${v.help}`)).toEqual([]);
  }
});
