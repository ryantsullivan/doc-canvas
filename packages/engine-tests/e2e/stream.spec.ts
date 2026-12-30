import { expect, test } from './studio';

// L8: a section Claude drafts arrives block by block at reading pace, not all at once, and the
// person can keep reading what has arrived.
test('a drafted section streams into the page one block at a time', async ({ page, studio }) => {
  await studio.write('docs/stream.md', '# Stream\n\nAn opening line.\n');
  await studio.call('set_claude_mode', { path: 'docs/stream.md', mode: 'direct' });
  const { summary } = await studio.call('open_doc', { path: 'docs/stream.md' });
  await page.goto(String(summary.url));
  await expect(page.getByText('An opening line.')).toBeVisible();

  const paragraphs = Array.from({ length: 6 }, (_, i) => `Streamed paragraph number ${i + 1}.`);
  // Note when each block first shows in the page.
  await page.evaluate((texts) => {
    const seen: Record<string, number> = {};
    (window as unknown as { seen: typeof seen }).seen = seen;
    const prose = document.querySelector('.dc-prose')!;
    const check = () => {
      for (const t of texts)
        if (!(t in seen) && prose.textContent!.includes(t)) seen[t] = performance.now();
    };
    new MutationObserver(check).observe(prose, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }, paragraphs);

  await studio.call('write_section', {
    path: 'docs/stream.md',
    heading: 'Details',
    markdown: paragraphs.join('\n\n'),
  });
  await expect(page.getByText(paragraphs.at(-1)!)).toBeVisible();
  const seen = await page.evaluate(
    () => (window as unknown as { seen: Record<string, number> }).seen,
  );
  const times = paragraphs.map((p) => seen[p]!);
  expect(times.every((t) => typeof t === 'number')).toBe(true);
  // In order, and spread out: the first and last block are at least half a second apart, and no
  // two arrive in the same frame.
  for (let i = 1; i < times.length; i++) expect(times[i]!).toBeGreaterThan(times[i - 1]!);
  expect(times.at(-1)! - times[0]!).toBeGreaterThan(500);
  // The whole section still lands within a few seconds, and in the file.
  expect(times.at(-1)! - times[0]!).toBeLessThan(4000);
  await expect.poll(() => studio.file('docs/stream.md')).toContain(paragraphs.at(-1)!);
});

test('the person can type while a section streams in', async ({ page, studio }) => {
  await studio.write('docs/busy.md', '# Busy\n\nMy own line.\n');
  await studio.call('set_claude_mode', { path: 'docs/busy.md', mode: 'direct' });
  const { summary } = await studio.call('open_doc', { path: 'docs/busy.md' });
  await page.goto(String(summary.url));
  await page.getByText('My own line.').click();
  await page.keyboard.press('End');
  const writing = studio.call('write_section', {
    path: 'docs/busy.md',
    heading: 'Claude',
    markdown: Array.from({ length: 8 }, (_, i) => `Claude line ${i + 1}.`).join('\n\n'),
  });
  await expect(page.getByText('Claude line 1.')).toBeVisible();
  await page.keyboard.type(' Typed meanwhile.');
  await writing;
  await expect
    .poll(() => studio.file('docs/busy.md'))
    .toMatch(/My own line\. Typed meanwhile\.[\s\S]*## Claude[\s\S]*Claude line 8\./);
});

test('Claude changes its own draft in the open page until the person types', async ({
  page,
  studio,
}) => {
  await studio.write('docs/draft.md', '');
  const path = 'docs/draft.md';
  const { summary } = await studio.call('open_doc', { path });
  await page.goto(String(summary.url));
  await expect(page.locator('.dc-prose')).toBeVisible();
  const mode = async (find: string, replace: string) =>
    (await studio.call('propose_edit', { path, find, replace, reason: 'Clearer' })).summary.mode;

  await studio.call('write_section', { path, heading: 'Goals', markdown: 'Four days.' });
  await expect(page.getByText('Four days.')).toBeVisible();
  expect(await mode('Four', 'Three')).toBe('direct');
  await page.getByText('Three days.').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Or two.');
  await expect.poll(() => studio.file(path)).toContain('Or two.');
  expect(await mode('Three', 'Six')).toBe('suggest');
});
