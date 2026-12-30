import { expect, openDoc, test } from './fixtures';

test('inline HTML runs in a sandboxed frame on the second origin (R7)', async ({ page }) => {
  const html = [
    '<p id="hello">Hello from the frame</p>',
    '<script>document.getElementById("hello").dataset.origin = String(self.origin);',
    'try { document.getElementById("hello").dataset.parent = String(parent.document.title); }',
    'catch { document.getElementById("hello").dataset.parent = "blocked"; }</script>',
  ].join('\n');
  await openDoc(
    page,
    `# Embeds\n\n:::embed{title="Greeting" height="160"}\n\`\`\`html\n${html}\n\`\`\`\n:::\n`,
  );
  const iframe = page.locator('.dc-embed iframe');
  await expect(iframe).toHaveAttribute('sandbox', 'allow-scripts');
  await expect(iframe).toHaveAttribute('title', 'Greeting');
  await expect(iframe).toHaveAttribute('src', /^http:\/\/localhost:\d+\/__frame\/block\?/);
  const box = (await iframe.boundingBox())!;
  expect(box.height).toBeCloseTo(160, -1);
  // The frame fills the card.
  const card = (await page.locator('.dc-embed').boundingBox())!;
  expect(box.width).toBeGreaterThan(card.width - 40);
  const hello = page.frameLocator('.dc-embed iframe').locator('#hello');
  await expect(hello).toHaveText('Hello from the frame');
  // Scripts run, but in an opaque origin that cannot reach the canvas.
  await expect(hello).toHaveAttribute('data-origin', 'null');
  await expect(hello).toHaveAttribute('data-parent', 'blocked');
});

test('a repo page is framed; a web address is a link, never a frame', async ({ page }) => {
  const dir = `e2e-${Math.random().toString(36).slice(2)}`;
  await page.request.post('/__dev/file', {
    data: { path: `${dir}/pages/my chart.html`, content: '<h1 id="t">Chart page</h1>' },
  });
  await openDoc(
    page,
    [
      '# Embeds',
      '',
      ':::embed{src="pages/my%20chart.html" title="Chart page"}',
      ':::',
      '',
      ':::embed{src="https://example.com/app" title="Example app"}',
      ':::',
      '',
    ].join('\n'),
    `${dir}/doc.md`,
  );
  await expect(page.locator('.dc-embed iframe')).toHaveCount(1);
  await expect(page.frameLocator('.dc-embed iframe').locator('#t')).toHaveText('Chart page');
  const link = page.getByRole('link', { name: /Open example\.com/ });
  await expect(link).toHaveAttribute('href', 'https://example.com/app');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
});

test('an edit to inline HTML shows in the frame', async ({ page }) => {
  const path = await openDoc(
    page,
    ':::embed{title="Live"}\n```html\n<p id="v">one</p>\n```\n:::\n',
  );
  const v = page.frameLocator('.dc-embed iframe').locator('#v');
  await expect(v).toHaveText('one');
  // Someone changes the HTML (here through the dev server, as Claude or a file edit would).
  await page.request.post('/__dev/seed', {
    data: { path, markdown: ':::embed{title="Live"}\n```html\n<p id="v">two</p>\n```\n:::\n' },
  });
  await expect(v).toHaveText('two');
});
