import { expect, test } from './studio';

test('all files finds words in documents, makes one and is ready to write in it', async ({
  page,
  studio,
}) => {
  await studio.write('docs/move.md', '# Office move\n\n## Plan\n\nThe van comes at nine.\n');
  await studio.write('docs/other.md', '# Other\n\nNothing here.\n');
  const { summary } = await studio.call('open_doc', { path: 'docs/move.md' });
  await page.goto(String(summary.url));
  await expect(page.locator('.dc-prose h1')).toBeVisible();

  // The command menu finds files too, and what is written in them.
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('other');
  await expect(page.getByRole('option', { name: /Other/ }).first()).toBeVisible();
  await page.keyboard.press('Escape');

  const home = page.getByRole('link', { name: 'All files' });
  await expect(home).toHaveAttribute('href', /\/k\/home\//);
  await home.click();
  await expect(page.getByRole('heading', { name: 'All files' })).toBeVisible();
  await page.getByPlaceholder('Search files').fill('van');
  await page.getByText('The van comes at nine.').click();
  await expect(page.getByRole('heading', { name: 'Plan' })).toBeInViewport();

  await home.click();
  await page.getByRole('textbox', { name: 'Title of a new document' }).fill('Budget');
  await page.keyboard.press('Enter');
  await expect(page.locator('.dc-prose h1')).toHaveText('Budget');
  await expect(page.locator('.dc-prose')).toBeFocused();
  await page.keyboard.type('Rent goes up.');
  await expect.poll(() => studio.file('budget.md')).toBe('# Budget\n\nRent goes up.\n');
});

test('while the canvas is stopped the list of documents stands in for all files', async ({
  page,
  studio,
}) => {
  await studio.write('docs/a.md', '# A\n\nOne two.\n');
  const { summary } = await studio.call('open_doc', { path: 'docs/a.md' });
  await page.goto(String(summary.url));
  await expect(page.getByText('One two.')).toBeVisible();
  await studio.end();
  await expect(page.locator('.dc-connection')).toHaveAttribute('data-status', 'offline');
  await page.getByRole('link', { name: 'All files' }).click();
  await expect(page.getByRole('alert')).toContainText('The canvas has stopped.');
  const next = await studio.another();
  await next.call('open_doc', { path: 'docs/a.md' });
  await expect(page.getByRole('heading', { name: 'All files' })).toBeVisible({ timeout: 15_000 });
});

test('what a person asks on all files reaches a Claude that watches', async ({ page, studio }) => {
  await studio.write('docs/a.md', '# A\n\nOne two.\n');
  const { summary } = await studio.call('open_doc', { path: 'docs/a.md' });
  await page.goto(String(summary.url));
  await page.getByRole('link', { name: 'All files' }).click();
  await expect(page.getByRole('heading', { name: 'All files' })).toBeVisible();
  const waits = studio.call('await_requests', { timeoutSec: 20 });
  await page.evaluate(() =>
    fetch('/api/home/ask', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'Which of these is newest?' }),
    }),
  );
  expect((await waits).text).toContain('Which of these is newest?');
  // Only once.
  expect((await studio.call('get_feedback', {})).text).toBe('Nothing is waiting on you.');
});

test('a new document is drafted by a Claude that watches, right in the page', async ({
  page,
  studio,
}) => {
  await studio.write('docs/a.md', '# A\n\nOne two.\n');
  const { summary } = await studio.call('open_doc', { path: 'docs/a.md' });
  await page.goto(String(summary.url));
  await expect(page.locator('.dc-prose h1')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Alt+n');
  const dialog = page.getByRole('dialog', { name: 'New document' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Late trains');
  await dialog.getByRole('textbox', { name: 'What should it say?' }).fill('Why March was bad.');
  await dialog.getByRole('radio', { name: /Memo/ }).check();
  const waits = studio.call('await_requests', { timeoutSec: 20 });
  await dialog.getByRole('button', { name: 'Create and draft' }).click();
  await expect(page.locator('.dc-prose h1')).toHaveText('Late trains');
  await expect(page.getByRole('region', { name: 'First version by the AI' })).toBeVisible();
  const { text } = await waits;
  expect(text).toContain('Why March was bad.');
  expect(text).toContain('docs/late-trains.md');
  const path = 'docs/late-trains.md';
  const wrote = await studio.call('write_section', {
    path,
    heading: 'Why now',
    markdown: 'Snow.',
  });
  expect(wrote.summary.mode).toBe('direct');
  await expect(page.locator('.dc-prose')).toContainText('Snow.');
  await expect(page.locator('.dc-prose [data-suggestion]')).toHaveCount(0);
});
