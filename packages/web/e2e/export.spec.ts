import { readFile } from 'node:fs/promises';
import { strFromU8, unzipSync } from 'fflate';
import { expect, openDoc, runCommand, test } from './fixtures';

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

test('copies the doc as Markdown', async ({ page }) => {
  await openDoc(page, '# Export\n\nA paragraph with *emphasis*.\n');
  await page.locator('.dc-prose').click();
  await runCommand(page, 'clipboard.copyMarkdown');
  await expect(page.locator('#dc-live').last()).toHaveText('Copied the document as Markdown.');
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe('# Export\n\nA paragraph with *emphasis*.\n');
});

test('downloads the doc as a Markdown file with its frontmatter', async ({ page }) => {
  const md = '---\nowner: docs\n---\n\n# Export\n\n- [x] Done\n- [ ] Next\n';
  await openDoc(page, md, `e2e/export-${Date.now()}.md`);
  const download = page.waitForEvent('download');
  await runCommand(page, 'export.downloadMarkdown');
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^export-\d+\.md$/);
  expect(await readFile((await file.path())!, 'utf8')).toBe(md);
});

test('the Export menu downloads Word and the review copy, with open comments', async ({ page }) => {
  const path = await openDoc(
    page,
    '# Launch plan\n\nShip on Friday.\n',
    `e2e/plan-${Date.now()}.md`,
  );
  const base = path.split('/').pop()!.replace(/\.md$/, '');
  // A comment made on the page travels with both files.
  await page
    .locator('.dc-prose p')
    .getByText('Ship on Friday.')
    .dblclick({ position: { x: 4, y: 4 } });
  await page.keyboard.press('Control+Alt+m');
  const field = page.getByRole('textbox', { name: 'Comment', exact: true });
  await expect(field).toBeFocused();
  await field.fill('Is Friday firm?');
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.dc-thread').filter({ hasText: 'Is Friday firm?' })).toBeVisible();

  const menu = page.getByRole('button', { name: 'Export', exact: true });
  await menu.click();
  let download = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'Download as Word' }).click();
  let file = await download;
  expect(file.suggestedFilename()).toBe(`${base}.docx`);
  const zip = unzipSync(new Uint8Array(await readFile((await file.path())!)));
  expect(strFromU8(zip['word/document.xml']!)).toContain('on Friday.');
  expect(strFromU8(zip['word/comments.xml']!)).toContain('Is Friday firm?');
  await expect(page.locator('#dc-live').last()).toHaveText(
    `Downloaded ${base}.docx. It is with your browser’s downloads.`,
  );
  await expect(page.locator('.dc-notice')).toContainText(`Downloaded ${base}.docx.`);
  await expect(page.locator('.dc-notice')).not.toContainText('Open suggestions');

  await menu.click();
  download = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'Download a review copy' }).click();
  file = await download;
  expect(file.suggestedFilename()).toBe(`${base}.html`);
  const html = await readFile((await file.path())!, 'utf8');
  expect(html).toContain('on Friday.');
  expect(html).toContain('Is Friday firm?');
  await expect(page.locator('#dc-live').last()).toHaveText(
    `Downloaded ${base}.html. It is with your browser’s downloads. Open it to comment, or print it to save a PDF.`,
  );
});

test('the Export menu copies the whole doc as Markdown, frontmatter included', async ({ page }) => {
  await openDoc(page, '---\nowner: docs\n---\n\n# Copy me\n\nPlain text.\n');
  // A selection on the page does not narrow what the menu copies: it is always the whole doc.
  await page.locator('.dc-prose p').dblclick();
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Copy the document as Markdown' }).click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe('---\nowner: docs\n---\n\n# Copy me\n\nPlain text.\n');
  await expect(page.locator('#dc-live').last()).toHaveText('Copied the document as Markdown.');
});

test('says why an export was refused', async ({ page }) => {
  const path = await openDoc(page, '# Plan\n\nShip.\n');
  await page.request.post('/__dev/conflict', {
    data: { path, text: '# Plan\n\n<<<<<<< HEAD\nA\n=======\nB\n>>>>>>> main\n' },
  });
  await runCommand(page, 'export.downloadWord');
  await expect(page.locator('#dc-live').last()).toHaveText(
    'This document has conflict markers. Resolve them before exporting.',
  );
  await expect(page.locator('.dc-notice')).toHaveText(
    'This document has conflict markers. Resolve them before exporting.',
  );
});

test('lists what the checks found and can download anyway', async ({ page }) => {
  await openDoc(
    page,
    '# Plan\n\nSee [my notes](/Users/someone/notes.md).\n',
    `e2e/c-${Date.now()}.md`,
  );
  await runCommand(page, 'export.downloadWord');
  const dialog = page.getByRole('dialog', { name: 'Fix these before sharing?' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('The checks found a problem in this document.');
  await expect(dialog.getByRole('listitem')).toContainText('a file on this computer');
  await dialog.getByRole('button', { name: 'Fix them first' }).click();
  await expect(dialog).toBeHidden();

  await runCommand(page, 'export.downloadWord');
  await expect(dialog).toBeVisible();
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download anyway' }).click();
  expect((await download).suggestedFilename()).toMatch(/^c-\d+\.docx$/);
  await expect(dialog).toBeHidden();
});

test('the notice of a Word file says that open suggestions are not in it', async ({ page }) => {
  await openDoc(page, 'Ship on Friday.\n');
  await page.getByText('Ship on Friday.').click();
  await runCommand(page, 'review.suggesting');
  await page.keyboard.press('End');
  await page.keyboard.type(' Or Monday.');
  const download = page.waitForEvent('download');
  await runCommand(page, 'export.downloadWord');
  await download;
  await expect(page.locator('.dc-notice')).toContainText('Open suggestions are not in it.');
});
