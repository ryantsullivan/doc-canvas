import { expect, openDoc, test } from './fixtures';
import { claudeInsert, claudePresence } from './claude-client';

const DOC = '# Plan\n\n## Goals\n\nShip the canvas.\n\n## Risks\n\nThe studio may stop.\n';

test('shows Claude’s labelled caret, working passage and status line', async ({ page }) => {
  const path = await openDoc(page, DOC);
  await claudePresence(page, path, {
    status: 'Drafting Risks',
    from: 'The studio',
    to: 'may stop.',
  });

  const caret = page.locator('.dc-caret[data-kind="claude"]');
  await expect(caret).toBeVisible();
  await expect(caret.locator('.dc-caret-label')).toHaveText('AI');

  const working = page.locator('.dc-claude-working');
  await expect(working).toHaveText('The studio may stop.');

  const status = page.locator('.dc-status-claude');
  await expect(status).toContainText('AI');
  await expect(status).toContainText('Drafting Risks');

  // The working passage follows the text when the person edits before it.
  await page.getByText('Ship the canvas.').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Soon.');
  await expect(working).toHaveText('The studio may stop.');

  // Claude moves on: the highlight goes, the status line changes.
  await claudePresence(page, path, { status: 'Reading Goals' });
  await expect(working).toHaveCount(0);
  await expect(status).toContainText('Reading Goals');

  await claudePresence(page, path, { clear: true });
  await expect(status).not.toContainText('AI');
  await expect(caret).toHaveCount(0);
});

test('Claude’s caret follows what Claude types, in Claude’s own client', async ({ page }) => {
  const path = await openDoc(page, DOC);
  await claudePresence(page, path, { status: 'Drafting Risks', from: 'may stop.' });
  await claudeInsert(page, path, {
    after: 'may stop.',
    text: ' The page keeps the text.',
    stream: true,
  });
  await expect(page.getByText('The studio may stop. The page keeps the text.')).toBeVisible();
  const caret = page.locator('.dc-caret[data-kind="claude"]');
  await expect(caret).toHaveCount(1);
  // The caret sits at the end of what Claude typed.
  expect(
    await caret.evaluate((el) => {
      const range = document.createRange();
      range.setStart(el.closest('p') ?? el, 0);
      range.setEndBefore(el);
      return range.toString().replace('AI', '');
    }),
  ).toBe('The studio may stop. The page keeps the text.');
});

test('the working passage stops pulsing under reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const path = await openDoc(page, DOC);
  await claudePresence(page, path, { status: 'Drafting Risks', from: 'The studio' });
  const working = page.locator('.dc-claude-working');
  await expect(working).toBeVisible();
  expect(await working.evaluate((el) => getComputedStyle(el).animationName)).toBe('none');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  expect(await working.evaluate((el) => getComputedStyle(el).animationName)).toBe(
    'dc-claude-pulse',
  );
});

test('Claude’s presence, the status bar and the offline banner pass axe', async ({ page }) => {
  const { default: AxeBuilder } = await import('@axe-core/playwright');
  const path = await openDoc(page, DOC);
  await claudePresence(page, path, { status: 'Drafting Risks', from: 'The studio' });
  await expect(page.locator('.dc-claude-working')).toBeVisible();
  await page.request.post(`/__dev/pause?doc=${encodeURIComponent(path)}&paused=1`);
  await expect(page.locator('.dc-connection-banner')).toBeVisible();
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    const result = await new AxeBuilder({ page })
      .include('.dc-statusbar')
      .include('.dc-connection-banner-slot')
      .include('.dc-prose')
      .analyze();
    expect(result.violations, scheme).toEqual([]);
  }
  await page.request.post(`/__dev/pause?doc=${encodeURIComponent(path)}&paused=0`);
});

test('the name on Claude’s caret stays off the words as they come in', async ({ page }) => {
  const path = await openDoc(page, '- One thing\n- Two\n\nLast.\n');
  await claudePresence(page, path, { status: 'Writing', from: 'Two' });
  await claudeInsert(page, path, { after: 'Two', text: ' things here', stream: true });
  const label = page.locator('.dc-caret-label');
  await expect(label).toBeVisible();
  const covers = () =>
    page.evaluate(() => {
      const box = document.querySelector('.dc-caret-label')!.getBoundingClientRect();
      return [...document.querySelectorAll('.dc-prose p')].some((p) => {
        const words = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
        while (words.nextNode()) {
          if (words.currentNode.parentElement!.closest('.dc-caret')) continue;
          const range = document.createRange();
          range.selectNodeContents(words.currentNode);
          for (const r of range.getClientRects())
            if (
              r.left < box.right - 1 &&
              box.left < r.right - 1 &&
              r.top < box.bottom - 3 &&
              box.top < r.bottom - 3
            )
              return true;
        }
        return false;
      });
    });
  await expect.poll(covers).toBe(false);
});

test('the page stays where it is while Claude writes, until the person goes on', async ({
  page,
}) => {
  const path = await openDoc(page, '# Plan\n\nBegin.\n\nMy notes.\n');
  await page.getByText('My notes.').click();
  await page.keyboard.press('End');
  // The cursor is only waiting: the last key was a while ago.
  await page.waitForTimeout(3200);
  for (let i = 0; i < 4; i++)
    await claudeInsert(page, path, {
      after: 'Begin.',
      text: ' Claude goes on writing.'.repeat(40),
    });
  await expect(page.getByText('My notes.')).not.toBeInViewport();
  expect(await page.evaluate(() => scrollY)).toBe(0);
  // Their own words are in view as soon as they go on.
  await page.keyboard.type(' More.');
  await expect(page.getByText('My notes. More.')).toBeInViewport();
});
