import { expect, test } from './studio';

test('several Claudes write at once, and the page shows where each one is', async ({
  page,
  studio,
}) => {
  const path = 'docs/several.md';
  await studio.write(path, '# Ferry\n\n## Costs\n\n## Risks\n\n## Dates\n\nIn May.\n');
  const { summary } = await studio.call('open_doc', { path });
  await page.goto(String(summary.url));
  await expect(page.getByText('In May.')).toBeVisible();
  const words = (what: string) => Array.from({ length: 8 }, (_, n) => `${what} ${n}.`).join('\n\n');
  const write = (id: string, heading: string) =>
    studio.call('write_section', { path, heading, markdown: words(heading), _writer: id });
  const both = Promise.all([write('one', 'Costs'), write('two', 'Risks')]);

  await expect(page.locator('.dc-status-claude')).toContainText('and 1 more at work');
  await expect(page.locator('.dc-claude-working')).toHaveCount(2);
  await both;
  // They think about what comes next: each stays at its own place, and nothing moves.
  await expect(page.locator('.dc-claude-working')).toHaveCount(0);
  const names = page.locator('.dc-caret[data-kind="claude"] .dc-caret-label');
  await expect.poll(async () => (await names.allTextContents()).sort()).toEqual(['AI 2', 'AI 3']);
  await expect(page.locator('p', { hasText: 'Costs 7.' }).locator('.dc-caret')).toHaveCount(1);
  await expect(page.locator('p', { hasText: 'Risks 7.' }).locator('.dc-caret')).toHaveCount(1);
  await expect(page.locator('.dc-remote-selection')).toHaveCount(0);

  // One press takes back the whole draft of the last one.
  await page.locator('.dc-prose h1').click();
  await page.keyboard.press('Alt+z');
  await expect(page.getByText('In May.')).toBeVisible();
  const lines = ['Costs 0.', 'Costs 7.', 'Risks 0.', 'Risks 7.'];
  await expect
    .poll(async () => {
      const text = await studio.file(path);
      return lines.filter((line) => text.includes(line)).length;
    })
    .toBe(2);
});
