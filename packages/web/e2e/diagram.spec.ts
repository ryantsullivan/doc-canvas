import type { Page } from '@playwright/test';
import { expect, openDoc, test } from './fixtures';

const MODULE = `import { Frame, Box, Arrow, route } from '@doc-canvas/diagram/kit';

export const width = 720;

const a = { x: 40, y: 40, w: 160, h: 64 };
const b = { x: 480, y: 40, w: 160, h: 64 };

export default function Flow() {
  return (
    <Frame height={150} title="Request flow">
      <Box id="tools" {...a} label="MCP tools" tone="accent" />
      <Box id="file" {...b} label="Markdown file" />
      <Arrow id="writes" points={route(a, b)} label="writes" />
    </Frame>
  );
}
`;

const DOC = [
  '# Plan',
  '',
  'Before the drawing.',
  '',
  ':::diagram{id=flow}',
  '![Request flow](plan.canvas/diagrams/flow.svg)',
  ':::',
  '',
  'After the drawing.',
  '',
].join('\n');

async function openWithDiagram(page: Page, source = MODULE) {
  const path = await openDoc(page, DOC);
  const res = await page.request.post('/__dev/diagram', {
    data: { doc: path, file: 'flow', source },
  });
  expect(res.ok()).toBeTruthy();
  const svg = page.locator('.dc-diagram svg.dc-diagram-svg');
  await expect(svg).toBeVisible();
  return { path, svg };
}

async function moduleOf(page: Page, path: string) {
  const res = await page.request.get(`/__dev/diagram?doc=${encodeURIComponent(path)}&file=flow`);
  return ((await res.json()) as { source: string }).source;
}

const ROWS = `import { Frame, Heading, Label, token } from '@doc-canvas/diagram/kit';

export const width = 720;

export const data = \`
Item,Amount
Sales,95
Wages,-64
\`;

export default function Bridge({ rows }) {
  return (
    <Frame height={200} title="Bridge">
      <Heading id="heading" label="What changed" />
      {rows.map((r, i) => (
        <g key={i} data-anchor={'bar-' + i}>
          <rect x={40 + i * 80} y={150 - Math.abs(r.Amount)} width={60} height={Math.abs(r.Amount)} fill={token('accent')} />
          <Label id={'v-' + i} x={40 + i * 80} y={170}>{r.Item + ' ' + r.Amount}</Label>
        </g>
      ))}
    </Frame>
  );
}
`;

test('the numbers of a drawing are changed as rows, and undone', async ({ page }) => {
  const { path, svg } = await openWithDiagram(page, ROWS);
  const dialog = page.getByRole('dialog', { name: 'Edit numbers' });
  // Words from the rows open them; the heading is written in the module and is changed in place.
  await svg.locator('text[data-label="v-0"]').click();
  await expect(dialog.getByRole('textbox', { name: 'Item, row 1' })).toHaveValue('Sales');
  await expect(dialog.getByRole('textbox', { name: 'Name of column 2' })).not.toBeEditable();
  await expect(dialog.getByRole('button', { name: 'Column' })).toHaveCount(0);

  // What would not draw says why, and nothing is saved.
  const amount = dialog.getByRole('textbox', { name: 'Amount, row 1' });
  await amount.fill('many');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByRole('alert')).toContainText('is not a number');
  expect(await moduleOf(page, path)).toContain('Sales,95');

  // Ctrl+Alt+Enter accepts a suggestion, and leaves words that are not finished alone.
  await amount.fill('70');
  await amount.press('Control+Alt+Enter');
  await amount.fill('80');
  await dialog.getByRole('button', { name: 'Row', exact: true }).click();
  await dialog.getByRole('textbox', { name: 'Item, row 3' }).fill('Rent');
  await dialog.getByRole('textbox', { name: 'Amount, row 3' }).fill('-40');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(svg.locator('text[data-label="v-2"]')).toHaveText('Rent -40');
  await expect(svg.locator('text[data-label="v-0"]')).toHaveText('Sales 80');
  expect(await moduleOf(page, path)).toBe(
    ROWS.replace('Sales,95\nWages,-64', 'Sales,80\nWages,-64\nRent,-40'),
  );
  // The keys are back in the page, so the change can be undone at once.
  await page.keyboard.press('ControlOrMeta+z');
  await expect(svg.locator('text[data-label="v-0"]')).toHaveText('Sales 95');

  // A table is put under the columns of its names, and numbers that Claude changed meanwhile are not lost.
  await svg.locator('text[data-label="v-0"]').click();
  await dialog.getByRole('textbox', { name: 'Item, row 1' }).evaluate((el) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', 'Amount\tItem\n12\tTips\n-3\tSoap');
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true }));
  });
  await expect(dialog.getByRole('textbox', { name: 'Amount, row 2' })).toHaveValue('-3');
  await page.request.post('/__dev/diagram', {
    data: { doc: path, file: 'flow', source: ROWS.replace('Sales,95', 'Sales,99') },
  });
  await expect(svg.locator('text[data-label="v-0"]')).toHaveText('Sales 99');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByRole('alert')).toContainText('in the meantime');
  await page.keyboard.press('Escape');
  await dialog.getByRole('button', { name: 'Discard' }).click();
  await expect(dialog).toHaveCount(0);

  // The block's toolbar has them too, and typed rows are not lost by Escape.
  await page.getByRole('button', { name: 'Edit numbers' }).click();
  await dialog.getByRole('textbox', { name: 'Amount, row 2' }).fill('-60');
  await page.keyboard.press('Escape');
  await dialog.getByRole('button', { name: 'Discard' }).click();
  await expect(svg.locator('text[data-label="v-1"]')).toHaveText('Wages -64');

  await svg.locator('text[data-label="heading"]').click();
  await expect(page.getByRole('textbox', { name: 'Label', exact: true })).toHaveValue(
    'What changed',
  );
});

test('the drawing is shown inline in the page colours, and follows a new revision', async ({
  page,
}) => {
  const { path, svg } = await openWithDiagram(page);
  await expect(svg.locator('text[data-label="tools"]')).toHaveText('MCP tools');
  // Colours are tokens the canvas defines, not fixed values.
  const fill = await svg
    .locator('[data-anchor="file"] > :first-child')
    .evaluate((el) => getComputedStyle(el).fill);
  expect(fill).not.toBe('none');
  expect(fill).not.toBe('rgb(0, 0, 0)');
  // Claude redraws the module: the page fetches the new drawing.
  await page.request.post('/__dev/diagram', {
    data: { doc: path, file: 'flow', source: MODULE.replace('"Markdown file"', '"Plain file"') },
  });
  await expect(svg.locator('text[data-label="file"]')).toHaveText('Plain file');
});

test('a label is changed in place and written back by its id (R3)', async ({ page }) => {
  const { path, svg } = await openWithDiagram(page);
  await svg.locator('text[data-label="file"]').click();
  const input = page.getByRole('textbox', { name: 'Label' });
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('Markdown file');
  await input.fill('Markdown on disk');
  await input.press('Enter');
  await expect(input).toBeHidden();
  await expect(svg.locator('text[data-label="file"]')).toHaveText('Markdown on disk');
  const source = await moduleOf(page, path);
  expect(source).toContain('label="Markdown on disk"');
  expect(source).toContain('label="MCP tools"');

  // Escape leaves the label as it was.
  await svg.locator('text[data-label="tools"]').click();
  await input.fill('Something else');
  await input.press('Escape');
  await expect(svg.locator('text[data-label="tools"]')).toHaveText('MCP tools');
  expect(await moduleOf(page, path)).toContain('label="MCP tools"');
});

test('a label the module cannot take is refused with the reason, and nothing is saved', async ({
  page,
}) => {
  // The studio answers 422 when the rewritten module no longer builds.
  const { path, svg } = await openWithDiagram(page);
  await page.route('**/api/doc/diagram/label', (route) =>
    route.fulfill({
      status: 422,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: false,
        issues: [{ code: 'run', message: 'A box needs a label.' }],
      }),
    }),
  );
  await svg.locator('text[data-label="file"]').click();
  const input = page.getByRole('textbox', { name: 'Label' });
  await input.fill('');
  await input.press('Enter');
  await expect(page.getByRole('alert')).toContainText('A box needs a label.');
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  await input.press('Escape');
  await expect(input).toBeHidden();
  expect(await moduleOf(page, path)).toContain('label="Markdown file"');
});

test('a comment attaches to a named part of the diagram (R8)', async ({ page }) => {
  const { path, svg } = await openWithDiagram(page);
  // Pick the box (not its label) to open the part's toolbar.
  const part = svg.locator('[data-anchor="file"]');
  const box = (await part.boundingBox())!;
  await page.mouse.click(box.x + 8, box.y + 8);
  await expect(part).toHaveAttribute('data-picked', '');
  const toolbar = page.getByRole('toolbar', { name: 'Diagram part' });
  await toolbar.getByRole('button', { name: 'Comment' }).click();
  const composer = page.getByRole('textbox', { name: 'Comment' });
  await expect(composer).toBeFocused();
  await composer.fill('Say which file.');
  await composer.press('Control+Enter');

  const card = page.locator('.dc-comments-rail [data-thread]');
  await expect(card).toHaveCount(1);
  await expect(card).toHaveAttribute('aria-label', /Markdown file/);
  await expect(part).toHaveAttribute('data-commented', '');
  // The card sits level with the part.
  const cardTop = (await card.boundingBox())!.y;
  expect(Math.abs(cardTop - box.y)).toBeLessThan(40);

  const res = await page.request.get(`/__dev/threads?doc=${encodeURIComponent(path)}`);
  const threads = Object.values(
    (
      (await res.json()) as {
        threads: Record<
          string,
          { anchor: { quote: string; part?: { diagram: string; name: string } } }
        >;
      }
    ).threads,
  );
  expect(threads).toHaveLength(1);
  expect(threads[0]!.anchor.part).toEqual({ diagram: 'flow', name: 'file', text: 'Markdown file' });
  expect(threads[0]!.anchor.quote).toBe('');

  // Picking the part again brings its thread forward.
  await page.locator('.dc-prose p').first().click();
  await page.mouse.click(box.x + 8, box.y + 8);
  await expect(card).toHaveAttribute('data-active', /.*/);
  await expect(part).toHaveAttribute('data-comment-active', '');
});

test('parts and labels work from the keyboard', async ({ page }) => {
  const { svg } = await openWithDiagram(page);
  // Select the diagram, then move into its parts.
  await page.locator('.dc-diagram').click({ position: { x: 4, y: 4 } });
  await page.keyboard.press('Tab');
  const tools = svg.locator('[data-anchor="tools"]');
  await expect(tools).toBeFocused();
  await expect(tools).toHaveAttribute('role', 'button');
  await page.keyboard.press('Enter');
  const toolbar = page.getByRole('toolbar', { name: 'Diagram part' });
  await expect(toolbar.getByRole('button', { name: 'Edit label' })).toBeFocused();
  await page.keyboard.press('Enter');
  const input = page.getByRole('textbox', { name: 'Label' });
  await expect(input).toHaveValue('MCP tools');
  await input.press('Escape');
  await expect(tools).toBeFocused();
});

test('a picture without a module is shown as an image', async ({ page }) => {
  // The picture file itself; without it the image fails to load and the card falls back to its
  // title, so the test serves it rather than racing that fallback.
  await page.route('**/plan.canvas/diagrams/flow.svg', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40"><rect width="120" height="40" fill="#eee"/></svg>',
    }),
  );
  await openDoc(page, DOC);
  const img = page.locator('.dc-diagram img');
  await expect(img).toHaveAttribute('alt', 'Request flow');
  await expect
    .poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth))
    .toBeGreaterThan(0);
  await expect(page.locator('.dc-diagram svg.dc-diagram-svg')).toHaveCount(0);
});

test('opening a second label saves the first, and each keeps its own words', async ({ page }) => {
  const { path, svg } = await openWithDiagram(page);
  const input = page.getByRole('textbox', { name: 'Label' });
  await svg.locator('text[data-label="file"]').click();
  await input.fill('Markdown on disk');
  await svg.locator('text[data-label="tools"]').click();
  await expect(input).toHaveValue('MCP tools');
  await input.press('Escape');
  await expect(svg.locator('text[data-label="file"]')).toHaveText('Markdown on disk');
  const source = await moduleOf(page, path);
  expect(source).toContain('label="Markdown on disk"');
  expect(source).toContain('label="MCP tools"');
});

test('a failed refetch keeps the drawing on screen', async ({ page }) => {
  const { path, svg } = await openWithDiagram(page);
  await page.route('**/api/doc/diagram?*', (route) =>
    route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"Down."}' }),
  );
  await page.request.post('/__dev/diagram', {
    data: { doc: path, file: 'flow', source: MODULE.replace('"Markdown file"', '"Plain file"') },
  });
  await page.waitForTimeout(500);
  await expect(svg).toBeVisible();
  await expect(page.locator('.dc-diagram img')).toHaveCount(0);
});

test('a diagram without an id takes label edits but no comments', async ({ page }) => {
  const path = await openDoc(page, DOC.replace(':::diagram{id=flow}', ':::diagram'));
  await page.request.post('/__dev/diagram', { data: { doc: path, file: 'flow', source: MODULE } });
  const part = page.locator('.dc-diagram svg.dc-diagram-svg [data-anchor="file"]');
  await expect(part).toBeVisible();
  const box = (await part.boundingBox())!;
  await page.mouse.click(box.x + 8, box.y + 8);
  const toolbar = page.getByRole('toolbar', { name: 'Diagram part' });
  await expect(toolbar.getByRole('button', { name: 'Edit label' })).toBeVisible();
  await expect(toolbar.getByRole('button', { name: 'Comment' })).toHaveCount(0);
});

test('on a narrow screen, a part comment card scrolls to its diagram', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 700 });
  const filler = Array.from({ length: 30 }, (_, i) => `Paragraph ${i + 1}.`).join('\n\n');
  const path = await openDoc(page, DOC.replace('After the drawing.', `After.\n\n${filler}`));
  await page.request.post('/__dev/diagram', { data: { doc: path, file: 'flow', source: MODULE } });
  const part = page.locator('.dc-diagram svg.dc-diagram-svg [data-anchor="file"]');
  const box = (await part.boundingBox())!;
  await page.mouse.click(box.x + 8, box.y + 8);
  await page
    .getByRole('toolbar', { name: 'Diagram part' })
    .getByRole('button', { name: 'Comment' })
    .click();
  await page.getByRole('textbox', { name: 'Comment' }).fill('Which file?');
  await page.keyboard.press('Control+Enter');
  await page.getByRole('button', { name: 'Close comments' }).click();
  await page.locator('.dc-prose p').last().scrollIntoViewIfNeeded();
  await expect(part).not.toBeInViewport();
  await page.getByRole('button', { name: /Comments/ }).click();
  await page.locator('.dc-comments-rail [data-thread]').click();
  await expect(part).toBeInViewport();
});

test('a right-click on a part edits its label or comments on that part', async ({ page }) => {
  const { svg } = await openWithDiagram(page);
  const part = svg.locator('[data-anchor="file"]');
  await part.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit label' }).click();
  const input = page.getByRole('textbox', { name: 'Label' });
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('Markdown file');
  await page.keyboard.press('Escape');

  await part.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Comment on this part' }).click();
  await expect(page.getByRole('textbox', { name: 'Comment' })).toBeFocused();
  await page.keyboard.type('Which file?');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(part).toHaveAttribute('data-commented', '');
});

test('a drawing made without the kit is shown, whatever its SVG leaves out', async ({ page }) => {
  const { svg } = await openWithDiagram(
    page,
    `export const width = 720;
export default function Plain() {
  return (
    <svg width={720} height={80} viewBox="0 0 720 80">
      <rect x={10} y={10} width={200} height={40} fill="none" stroke="currentColor" />
    </svg>
  );
}
`,
  );
  await expect(svg).toHaveAttribute('aria-label', 'Request flow');
  await expect(page.locator('.dc-prose')).toContainText('After the drawing.');
});

test('labels are edited from the keyboard, and undo puts the words back', async ({ page }) => {
  const { path, svg } = await openWithDiagram(page);
  await page.locator('.dc-prose p').last().click();
  await page.keyboard.press('Home');
  await page.keyboard.type('Typed. ');
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowUp');
  await expect(page.locator('.dc-diagram')).toHaveAttribute('data-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(svg.locator('[data-anchor="tools"]')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Edit label' })).toBeFocused();
  await page.keyboard.press('Enter');
  await page.getByRole('textbox', { name: 'Label' }).fill('Tools');
  await page.keyboard.press('Enter');
  const label = svg.locator('text[data-label="tools"]');
  await expect(label).toHaveText('Tools');
  await expect(page.getByRole('textbox', { name: 'Label' })).toHaveCount(0);

  await page.locator('.dc-prose p').last().click();
  await page.keyboard.press('Control+z');
  await expect(label).toHaveText('MCP tools');
  await expect(page.locator('.dc-prose p').last()).toHaveText('Typed. After the drawing.');
  await page.keyboard.press('Control+y');
  await expect(label).toHaveText('Tools');
  expect(await moduleOf(page, path)).toContain('label="Tools"');
  await page.keyboard.press('Control+z');
  await expect(label).toHaveText('MCP tools');
  await page.keyboard.press('Control+z');
  await expect(page.locator('.dc-prose p').last()).toHaveText('After the drawing.');
});

test('the comment and Ask Claude keys work on a part of a diagram', async ({ page }) => {
  const { svg } = await openWithDiagram(page);
  const part = svg.locator('[data-anchor="file"]');
  await part.click({ position: { x: 8, y: 8 } });
  await expect(part).toHaveAttribute('data-picked', '');
  await page.keyboard.press('Alt+m');
  const composer = page.getByRole('textbox', { name: 'Comment' });
  await expect(composer).toBeFocused();
  await composer.fill('Which file?');
  await composer.press('Control+Enter');
  await expect(page.locator('.dc-comments-rail [data-thread]')).toHaveAttribute(
    'aria-label',
    /Markdown file/,
  );
  await expect(svg).toBeVisible();
});

test('words that stand by themselves are changed from the keyboard, also when there are no parts', async ({
  page,
}) => {
  const free = (box: string) =>
    `import { Frame, Box, Label } from '@doc-canvas/diagram/kit';\nexport const width = 720;\n` +
    `export default function D() {\n  return (\n    <Frame height={120} title="Wait">\n      ${box}\n` +
    `      <Label id="note" x={420} y={50}>after six weeks</Label>\n    </Frame>\n  );\n}\n`;
  const input = page.getByRole('textbox', { name: 'Label' });
  for (const box of ['', '<Box id="a" x={60} y={40} w={140} h={44} label="Order docks" />']) {
    const { path, svg } = await openWithDiagram(page, free(box));
    await page.getByText('Before the drawing.').click();
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    if (box) await page.keyboard.press('Tab');
    await expect(svg.locator('text[data-label="note"]')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(input).toBeFocused();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('after a month');
    await page.keyboard.press('Enter');
    await expect(svg.locator('text[data-label="note"]')).toHaveText('after a month');
    await expect(svg.locator('text[data-label="note"]')).toBeFocused();
    await expect.poll(() => moduleOf(page, path)).toContain('after a month');
  }
  // After a click on a label with nothing selected, the keys stay with the diagram too.
  await page.getByText('Before the drawing.').click();
  await page.locator('text[data-label="note"]').click();
  await expect(input).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('text[data-label="note"]')).toBeFocused();
});
