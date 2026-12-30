import { expect, test } from './studio';

test('a title in the front matter is renamed in the file, and undone there', async ({
  page,
  studio,
}) => {
  await studio.write('docs/plan.md', '---\ntitle: Old name\nowner: Sam\n---\n\n# Old name\n');
  const { summary } = await studio.call('open_doc', { path: 'docs/plan.md' });
  await page.goto(String(summary.url));
  const title = page.getByRole('textbox', { name: 'Document title' });
  await expect(title).toHaveValue('Old name');
  await title.fill('Plan: "part" 2');
  await page.keyboard.press('Enter');
  await expect
    .poll(() => studio.file('docs/plan.md'))
    .toBe('---\ntitle: "Plan: \\"part\\" 2"\nowner: Sam\n---\n\n# Plan: "part" 2\n');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect
    .poll(() => studio.file('docs/plan.md'))
    .toBe('---\ntitle: Old name\nowner: Sam\n---\n\n# Old name\n');
});
