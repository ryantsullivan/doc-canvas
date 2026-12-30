import type { CommentThread } from '@doc-canvas/core';
import { expect, openDoc, runCommand, test } from './fixtures';
import type { Page } from '@playwright/test';

/** Selects the first occurrence of `text` in the page, the way a person would by dragging. */
async function select(page: Page, text: string): Promise<void> {
  await page.locator('.dc-prose').click();
  await page.evaluate((t) => {
    const root = document.querySelector('.dc-prose')!;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.textContent!.indexOf(t);
      if (i < 0) continue;
      const range = document.createRange();
      range.setStart(n, i);
      range.setEnd(n, i + t.length);
      const sel = getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      return;
    }
    throw new Error(`No text "${t}"`);
  }, text);
  // Let ProseMirror read the DOM selection.
  await page.waitForTimeout(50);
}

async function threads(page: Page, doc: string): Promise<CommentThread[]> {
  const res = await page.request.get(`/__dev/threads?doc=${encodeURIComponent(doc)}`);
  return Object.values(((await res.json()) as { threads: Record<string, CommentThread> }).threads);
}

async function expectThreads(page: Page, doc: string, check: (t: CommentThread[]) => void) {
  await expect(async () => check(await threads(page, doc))).toPass({ timeout: 5000 });
}

async function addComment(page: Page, text: string, body: string, shows = body): Promise<void> {
  await select(page, text);
  await page.keyboard.press('Control+Alt+m');
  const field = page.getByRole('textbox', { name: 'Comment', exact: true });
  await expect(field).toBeFocused();
  await field.fill(body);
  await page.keyboard.press('Control+Enter');
  await expect(
    page.locator('.dc-thread').filter({ hasText: shows.replace(/\*/g, '') }),
  ).toBeVisible();
}

const rail = (page: Page) => page.locator('[data-rail="comments"]');

test('adds a comment on a selection', async ({ page }) => {
  const doc = await openDoc(page, 'Alpha beta gamma.\n');
  await addComment(page, 'beta', 'Looks **good**');
  await expect(rail(page).locator('.dc-thread strong')).toHaveText('good');
  await expect(page.locator('.dc-prose span[data-comment]')).toHaveText('beta');
  await expect(page.locator('.dc-prose .dc-comment')).toHaveText('beta');
  await expectThreads(page, doc, (t) => {
    expect(t).toHaveLength(1);
    expect(t[0]!.status).toBe('open');
    expect(t[0]!.anchor).toEqual({ quote: 'beta', prefix: 'Alpha ', suffix: ' gamma.' });
    expect(t[0]!.comments[0]!.body).toBe('Looks **good**');
    expect(t[0]!.comments[0]!.author).toEqual({ kind: 'person', name: 'Robin Vale' });
  });
});

test('Escape cancels a new comment and removes its highlight', async ({ page }) => {
  const doc = await openDoc(page, 'Alpha beta gamma.\n');
  await select(page, 'beta');
  await page.keyboard.press('Control+Alt+m');
  await expect(page.getByRole('textbox', { name: 'Comment', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('.dc-thread')).toHaveCount(0);
  await expect(page.locator('.dc-prose span[data-comment]')).toHaveCount(0);
  await expectThreads(page, doc, (t) => expect(t).toHaveLength(0));
});

test('words of a new comment stay when another one is asked for', async ({ page }) => {
  await openDoc(page, 'Alpha beta gamma delta.\n');
  await select(page, 'beta');
  await page.keyboard.press('Control+Alt+m');
  const field = page.getByRole('textbox', { name: 'Comment', exact: true });
  await field.fill('Half a thou');
  await select(page, 'delta');
  await page.keyboard.press('Control+Alt+m');
  await expect(page.getByText('Post or cancel this comment before you start')).toBeVisible();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Half a thou');
  // Escape leaves it as well, and the key of a question to Claude finds it again.
  await page.keyboard.press('Escape');
  await select(page, 'gamma');
  await page.keyboard.press('Control+Alt+k');
  await expect(field).toBeFocused();
  await page.keyboard.type('ght');
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.dc-thread')).toHaveText(/Half a thought/);
  // Once it is posted, the next one starts.
  await select(page, 'delta');
  await page.keyboard.press('Control+Alt+m');
  await expect(field).toHaveValue('');
});

test('words of a new comment stay when the text it is on is deleted', async ({ page }) => {
  await openDoc(page, 'Alpha beta gamma.\n');
  await select(page, 'beta');
  await page.keyboard.press('Control+Alt+m');
  const field = page.getByRole('textbox', { name: 'Comment', exact: true });
  await field.fill('Half a thought');
  await select(page, 'beta');
  await page.keyboard.press('Delete');
  await expect(rail(page).getByText('Detached')).toBeVisible();
  await expect(field).toHaveValue('Half a thought');
});

test('a reply that is not sent stays while its card is left, and an edit too', async ({ page }) => {
  await openDoc(page, 'Alpha beta gamma.\n\nAnother one.\n');
  await addComment(page, 'beta', 'First');
  const card = page.locator('.dc-thread');
  await card.click();
  const reply = page.getByRole('textbox', { name: 'Reply' });
  await reply.fill('Half a reply');
  await page.locator('.dc-prose p').last().click();
  await expect(reply).toHaveValue('Half a reply');
  await card.getByText('First').click();
  await expect(reply).toHaveValue('Half a reply');
  await reply.press('Control+Enter');
  await expect(card).toHaveText(/Half a reply/);
  await page.locator('.dc-prose p').last().click();
  await expect(reply).toHaveCount(0);

  // In a narrow window the card leaves the panel for the foot of the page.
  await page.setViewportSize({ width: 900, height: 800 });
  await card.getByRole('button', { name: 'More actions' }).first().click();
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  const edit = page.getByRole('textbox', { name: 'Edit comment' });
  await edit.fill('First, changed');
  await page.getByRole('button', { name: 'Close comments' }).click();
  await expect(page.locator('.dc-suggestion-dock').locator(edit)).toHaveValue('First, changed');
  await page.getByRole('button', { name: /^Comments/ }).click();
  await expect(rail(page).locator(edit)).toHaveValue('First, changed');
});

test('a draft left unposted when the page closes leaves no thread or highlight', async ({
  page,
}) => {
  const doc = await openDoc(page, 'Alpha beta gamma.\n');
  await select(page, 'beta');
  await page.keyboard.press('Control+Alt+m');
  await expect(page.getByRole('textbox', { name: 'Comment', exact: true })).toBeFocused();
  await expectThreads(page, doc, (t) => expect(t).toHaveLength(1));
  await page.reload();
  await expectThreads(page, doc, (t) => expect(t).toHaveLength(0));
  await expect(page.locator('.dc-prose span[data-comment]')).toHaveCount(0);
});

test('an empty thread from elsewhere is not highlighted', async ({ page }) => {
  const doc = await openDoc(page, 'Alpha beta gamma.\n');
  await select(page, 'beta');
  await page.keyboard.press('Control+Alt+m');
  await expect(page.getByRole('textbox', { name: 'Comment', exact: true })).toBeFocused();
  // A second tab sees the first tab's unposted draft: no card and no highlight.
  const other = await page.context().newPage();
  await other.goto(`/?doc=${encodeURIComponent(doc)}`);
  await expect(other.locator('.dc-prose span[data-comment]')).toHaveCount(1);
  await expect(other.locator('.dc-prose .dc-comment')).toHaveCount(0);
  await expect(other.locator('.dc-thread')).toHaveCount(0);
  await other.close();
});

test('replies to a thread and edits and deletes a reply', async ({ page }) => {
  const doc = await openDoc(page, 'Alpha beta gamma.\n');
  await addComment(page, 'beta', 'First');
  const card = rail(page).locator('.dc-thread');
  await card.click();
  await page.getByRole('textbox', { name: 'Reply' }).fill('Second');
  await page.keyboard.press('Control+Enter');
  await expect(card.locator('.dc-comment')).toHaveCount(2);
  await expectThreads(page, doc, (t) =>
    expect(t[0]!.comments.map((c) => c.body)).toEqual(['First', 'Second']),
  );

  await card.locator('.dc-comment').nth(1).getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  const edit = page.getByRole('textbox', { name: 'Edit comment' });
  await expect(edit).toBeFocused();
  await edit.fill('Second, edited');
  await page.keyboard.press('Control+Enter');
  await expect(card).toContainText('Second, edited');
  await expect(card).toContainText('edited');
  await expectThreads(page, doc, (t) => {
    expect(t[0]!.comments[1]!.body).toBe('Second, edited');
    expect(t[0]!.comments[1]!.editedAt).toBeTruthy();
  });

  await card.locator('.dc-comment').nth(1).getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Delete reply' }).click();
  await expect(card.locator('.dc-comment')).toHaveCount(1);
  await expectThreads(page, doc, (t) => expect(t[0]!.comments).toHaveLength(1));
});

test('resolves and reopens a thread', async ({ page }) => {
  const doc = await openDoc(page, 'Alpha beta gamma.\n');
  await addComment(page, 'beta', 'Fix this');
  await rail(page).getByRole('button', { name: 'Resolve' }).click();
  await expect(rail(page).locator('.dc-thread')).toHaveCount(0);
  await expect(page.locator('.dc-prose .dc-comment')).toHaveCount(0);
  await expect(page.locator('.dc-prose span[data-comment]')).toHaveCount(1);
  await expectThreads(page, doc, (t) => expect(t[0]!.status).toBe('resolved'));

  await page.getByRole('button', { name: 'Show resolved (1)' }).click();
  const card = rail(page).locator('.dc-thread[data-status="resolved"]');
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute('data-collapsed');
  await card.getByRole('button', { name: 'Reopen' }).click();
  await expect(rail(page).locator('.dc-thread[data-status="open"]')).toBeVisible();
  await expect(page.locator('.dc-prose .dc-comment')).toHaveText('beta');
  await expectThreads(page, doc, (t) => expect(t[0]!.status).toBe('open'));
});

test('deletes a comment with its highlight', async ({ page }) => {
  const doc = await openDoc(page, 'Alpha beta gamma.\n');
  await addComment(page, 'beta', 'Remove me');
  await rail(page).getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Delete comment' }).click();
  await expect(rail(page).locator('.dc-thread')).toHaveCount(0);
  await expect(page.locator('.dc-prose span[data-comment]')).toHaveCount(0);
  await expectThreads(page, doc, (t) => expect(t).toHaveLength(0));
});

test('a deleted comment comes back with Undo, and with the undo keys', async ({ page }) => {
  const doc = await openDoc(page, 'Alpha beta gamma.\n');
  await addComment(page, 'beta', 'Keep me');
  const mark = page.locator('.dc-prose .dc-comment');
  const remove = async () => {
    await rail(page).getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Delete comment' }).click();
    await expect(rail(page).locator('.dc-thread')).toHaveCount(0);
  };
  await remove();
  await page.locator('.dc-notice').getByRole('button', { name: 'Undo' }).click();
  await expect(rail(page).getByText('Keep me')).toBeVisible();
  await expect(mark).toHaveText('beta');

  await remove();
  await page.keyboard.press('Control+z');
  await expect(rail(page).getByText('Keep me')).toBeVisible();
  await expect(mark).toHaveText('beta');

  // What was typed since stays when only the comment is brought back.
  await remove();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' More.');
  await page.locator('.dc-notice').getByRole('button', { name: 'Undo' }).click();
  await expect(rail(page).getByText('Keep me')).toBeVisible();
  await expect(mark).toHaveText('beta');
  await expect(page.locator('.dc-prose p')).toHaveText('Alpha beta gamma. More.');
  await expectThreads(page, doc, (t) => expect(t).toHaveLength(1));
});

test('undo goes past a new comment to what was typed', async ({ page }) => {
  await openDoc(page, 'Alpha beta gamma.\n');
  await page.locator('.dc-prose p').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Typed.');
  await addComment(page, 'beta', 'A note');
  await page.keyboard.press('Control+z');
  await expect(page.locator('.dc-prose p')).toHaveText('Alpha beta gamma.');
  await expect(page.locator('.dc-prose .dc-comment')).toHaveText('beta');
});

test('@Claude marks the comment for Claude, and Claude’s reply appears', async ({ page }) => {
  const doc = await openDoc(page, 'Alpha beta gamma.\n');
  await addComment(page, 'gamma', '@Claude is this right?');
  const card = rail(page).locator('.dc-thread');
  await expect(card.getByText('Waiting for the AI.')).toBeVisible();
  let id = '';
  await expectThreads(page, doc, (t) => {
    expect(t[0]!.comments[0]!.toClaude).toBe(true);
    id = t[0]!.id;
  });

  const res = await page.request.post('/__dev/claude/reply', {
    data: { doc, threadId: id, body: 'Yes, it is *right*.' },
  });
  expect(res.ok()).toBeTruthy();
  const reply = card.locator('.dc-comment[data-kind="claude"]');
  await expect(reply).toContainText('AI');
  await expect(reply.locator('em')).toHaveText('right');
});

test('Ask Claude on a selection opens a thread addressed to Claude', async ({ page }) => {
  const doc = await openDoc(page, 'Alpha beta gamma.\n');
  await select(page, 'Alpha');
  await page.keyboard.press('Control+Alt+k');
  const field = page.getByRole('textbox', { name: 'Question for the AI' });
  await expect(field).toBeFocused();
  await expect(rail(page).getByText('Ask AI about this')).toBeVisible();
  await field.fill('Can this be shorter?');
  await page.getByRole('button', { name: 'Ask AI' }).click();
  await expect(rail(page).getByText('Waiting for the AI.')).toBeVisible();
  await expectThreads(page, doc, (t) => {
    expect(t[0]!.anchor.quote).toBe('Alpha');
    expect(t[0]!.comments[0]!.toClaude).toBe(true);
  });
});

test('comment bodies never render raw HTML or script links', async ({ page }) => {
  await openDoc(page, 'Alpha beta gamma.\n');
  await addComment(
    page,
    'beta',
    '<b>bold</b> [x](javascript:alert(1)) [ok](https://example.test)',
    '<b>bold</b>',
  );
  const body = rail(page).locator('.dc-comment-body');
  await expect(body).toContainText('<b>bold</b>');
  await expect(body.locator('b')).toHaveCount(0);
  await expect(body.locator('a')).toHaveCount(1);
  await expect(body.locator('a')).toHaveAttribute('href', 'https://example.test');
});

test('rail: a card sits level with its text, and cards never overlap', async ({ page }) => {
  const paras = Array.from({ length: 8 }, (_, i) => `Paragraph ${i + 1} has some words in it.`);
  await openDoc(page, `# Rail\n\n${paras.join('\n\n')}\n`);
  await addComment(page, 'Paragraph 6', 'On six');
  const card = rail(page).locator('.dc-thread').filter({ hasText: 'On six' });
  const mark = page.locator('.dc-prose span[data-comment]').filter({ hasText: 'Paragraph 6' });
  await expect(async () => {
    const [c, m] = [await card.boundingBox(), await mark.boundingBox()];
    expect(Math.abs(c!.y - m!.y)).toBeLessThan(4);
  }).toPass({ timeout: 3000 });

  // A second comment on the same line is pushed below the first.
  await addComment(page, 'some words', 'Same line');
  const second = rail(page).locator('.dc-thread').filter({ hasText: 'Same line' });
  await expect(async () => {
    const [a, b] = [await card.boundingBox(), await second.boundingBox()];
    const [top, bottom] = a!.y < b!.y ? [a!, b!] : [b!, a!];
    expect(bottom.y).toBeGreaterThanOrEqual(top.y + top.height);
  }).toPass({ timeout: 3000 });

  // The active thread (cursor in its text) is highlighted and moves level with its text.
  await page.getByText('Paragraph 6 has').click({ position: { x: 5, y: 5 } });
  await expect(card).toHaveAttribute('data-active');
  await expect(page.locator('.dc-prose .dc-comment-active')).toContainText('Paragraph 6');
  await expect(async () => {
    const [c, m] = [await card.boundingBox(), await mark.boundingBox()];
    expect(Math.abs(c!.y - m!.y)).toBeLessThan(4);
  }).toPass({ timeout: 3000 });
});

test('rail: a thread whose text is gone is listed as detached', async ({ page }) => {
  await openDoc(page, 'Keep this.\n\nDelete me please.\n');
  await addComment(page, 'me please', 'Orphan');
  await page.getByText('Delete me').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+Home');
  await page.keyboard.press('Backspace');
  const section = rail(page).getByRole('region', { name: 'Detached' });
  await expect(section).toBeVisible();
  await expect(section.locator('.dc-thread-quote')).toHaveText('me please');
  await expect(section).toContainText('Orphan');
});

test('rail: a suggestion’s card leaves the detached comments free', async ({ page }) => {
  const doc = await openDoc(page, 'Alpha beta gamma.\n\nDelete me please.\n');
  await page.request.post('/__dev/claude/suggest', {
    data: { doc, find: 'beta', replace: 'delta', reason: 'Clearer' },
  });
  await addComment(page, 'me please', 'Orphan');
  await page.getByText('Delete me').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+Home');
  await page.keyboard.press('Backspace');
  const section = rail(page).getByRole('region', { name: 'Detached' });
  const suggestion = page.locator('[data-suggestion-card]');
  const isClear = async () => {
    const [a, b] = [(await section.boundingBox())!, (await suggestion.boundingBox())!];
    expect(a.y + a.height).toBeLessThanOrEqual(b.y);
  };
  await expect(isClear).toPass({ timeout: 3000 });
  // Also when one of the two is the one in use.
  await suggestion.click();
  await expect(isClear).toPass({ timeout: 3000 });
  await section.getByText('Orphan').click();
  await expect(isClear).toPass({ timeout: 3000 });
  await section.getByRole('button', { name: /^Resolve/ }).click();
  await expect(section).toBeHidden();
});

test('undo from the keyboard takes away the notice of a deleted comment', async ({ page }) => {
  await openDoc(page, 'Alpha beta gamma.\n');
  await addComment(page, 'beta', 'Orphan');
  const thread = page.locator('.dc-thread');
  await thread.click();
  await thread.getByRole('button', { name: /^More/ }).click();
  await page.getByRole('menuitem', { name: /^Delete comment/ }).click();
  await expect(page.locator('.dc-notice')).toContainText('Comment deleted.');
  await page.getByText('Alpha').click();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(thread).toBeVisible();
  await expect(page.locator('.dc-notice')).toBeHidden();
});

test('rail: on a narrow screen comments open as a side panel', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 800 });
  await openDoc(page, 'Alpha beta gamma.\n');
  const toggle = page.getByRole('button', { name: /^Comments/ });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(rail(page)).toBeHidden();
  await toggle.click();
  await expect(rail(page)).toBeVisible();
  await expect(rail(page)).toContainText('No comments yet');
  await page.getByRole('button', { name: 'Close comments' }).click();
  await expect(rail(page)).toBeHidden();
  await addComment(page, 'beta', 'Narrow');
  await expect(rail(page)).toBeVisible();
  await expect(rail(page).locator('.dc-thread-quote')).toHaveText('beta');
});

test('rail: comment and suggestion cards on the same line never overlap', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const doc = await openDoc(page, 'Alpha beta gamma delta.\n');
  await addComment(page, 'beta', 'A comment on beta');
  const res = await page.request.post('/__dev/claude/suggest', {
    data: { doc, find: 'delta', replace: 'epsilon', reason: 'Clearer' },
  });
  expect(res.ok()).toBeTruthy();
  const comment = rail(page).locator('.dc-thread').first();
  const suggestion = page.locator('[data-rail="suggestions"] [data-suggestion-card]').first();
  await expect(suggestion).toBeVisible();
  await expect(async () => {
    const a = (await comment.boundingBox())!;
    const b = (await suggestion.boundingBox())!;
    const [upper, lower] = a.y <= b.y ? [a, b] : [b, a];
    expect(upper.y + upper.height).toBeLessThanOrEqual(lower.y);
  }).toPass({ timeout: 5000 });
});

test('rail: hovering a suggestion leaves the open comment pinned beside its text', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const doc = await openDoc(page, 'Alpha beta gamma delta.\n');
  await addComment(page, 'beta', 'A comment on beta');
  const res = await page.request.post('/__dev/claude/suggest', {
    data: { doc, find: 'gamma', replace: 'epsilon', reason: 'Clearer' },
  });
  expect(res.ok()).toBeTruthy();
  const comment = rail(page).locator('.dc-thread').first();
  const suggestion = page.locator('[data-rail="suggestions"] [data-suggestion-card]').first();
  await expect(suggestion).toBeVisible();
  const level = async () => {
    const c = (await comment.boundingBox())!;
    const t = (await mark.boundingBox())!;
    expect(Math.abs(c.y - t.y)).toBeLessThan(4);
  };
  // The cursor in the comment's text makes it the active card, level with its text.
  const mark = page.locator('.dc-prose span[data-comment]');
  await mark.click();
  await expect(comment).toHaveAttribute('data-active');
  await expect(level).toPass({ timeout: 5000 });
  await suggestion.hover();
  await expect(suggestion).toHaveAttribute('data-active', '');
  await page.waitForTimeout(300);
  await level();
});

test('rail: a long thread at the end of a short page shows its whole reply box', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1360, height: 620 });
  await openDoc(page, 'Alpha beta gamma.\n');
  await addComment(page, 'Alpha', 'Settled.');
  await page.getByRole('button', { name: 'Resolve', exact: true }).click();
  await addComment(page, 'beta', 'First point.\n\nSecond.\n\nThird.\n\nFourth.', 'Fourth.');
  const reply = page.getByRole('textbox', { name: 'Reply' });
  for (const text of ['One more.\n\nAnd more.', 'And another.\n\nAnd so on.']) {
    await reply.fill(text);
    await page.keyboard.press('Control+Enter');
    await expect(reply).toHaveValue('');
  }
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await page.evaluate(() => scrollTo(0, 0));
  await reply.evaluate((el) => (el as HTMLElement).focus({ preventScroll: true }));
  const send = page.locator('.dc-composer-actions').getByRole('button').last();
  const clear = async () => {
    const box = (await send.boundingBox())!;
    const bar = (await page.locator('.dc-statusbar').boundingBox())!;
    expect(box.y + box.height).toBeLessThan(bar.y);
  };
  await expect(clear).toPass({ timeout: 3000 });
  // Still so as the text grows.
  await reply.fill('A\nB\nC\nD\nE\nF\nG\nH');
  await expect(clear).toPass({ timeout: 3000 });
  // And after posting, when the new comment pushes the box down.
  await reply.fill('ok');
  await page.keyboard.press('Control+Enter');
  await expect(reply).toHaveValue('');
  await expect(clear).toPass({ timeout: 3000 });
  // Someone who scrolls away to read stays there when they come back from another window.
  const scrolled = () => page.evaluate(() => scrollY);
  await page.evaluate(
    () => (document.querySelector<HTMLElement>('.dc-main')!.style.height = '3000px'),
  );
  await page.evaluate(() => scrollTo(0, 1800));
  await page.waitForTimeout(200);
  await reply.evaluate((el) => {
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    el.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
  });
  await page.waitForTimeout(200);
  expect(await scrolled()).toBe(1800);
  // Until they type again.
  await page.keyboard.type('k');
  await expect(clear).toPass({ timeout: 3000 });
  await expect(send).toBeInViewport();
});

test('a comment to Claude says whether it waits, was seen or is kept', async ({ page }) => {
  const doc = await openDoc(page, 'Alpha beta gamma.\n');
  const link = (data: object) =>
    page.request.post(`/__dev/claude-link?doc=${encodeURIComponent(doc)}`, { data });
  await link({ listening: false });
  await addComment(page, 'beta', '@Claude shorten this');
  await expect(rail(page).getByText('Waiting for the AI.')).toBeVisible();

  await page.getByRole('button', { name: /^AI/ }).click();
  await expect(page.getByText('The AI is not listening right now')).toBeVisible();
  await page.keyboard.press('Escape');

  await link({ listening: true });
  await expect(rail(page).getByText('Waiting for the AI.')).toBeVisible();
  const [thread] = await threads(page, doc);
  await link({ listening: false, seen: [thread!.id] });
  await expect(rail(page).getByText('The AI has seen this.')).toBeVisible();
  await expect(page.getByText('Has seen your question')).toBeVisible();

  await link({ listening: true, seen: [] });
  await expect(rail(page).getByText('Waiting for the AI.')).toBeVisible();
  await expect(page.getByText('Has seen your question')).toHaveCount(0);
  // A session no comment can wake says so, and what to do.
  await link({ listening: false, deaf: 'once' });
  await expect(rail(page).getByText('The AI is not listening now.')).toBeVisible();
  const claude = page.getByRole('button', { name: /^AI/ });
  await expect(page.locator('.dc-statusbar')).toContainText('Not listening');
  await expect(claude).toHaveAccessibleName(/not listening/);
  await claude.click();
  await expect(page.getByText('The AI reads comments with your next message')).toBeVisible();
  await page.keyboard.press('Escape');
  await link({ listening: true, deaf: null });
  await expect(rail(page).getByText('Waiting for the AI.')).toBeVisible();
  await expect(page.locator('.dc-statusbar')).not.toContainText('Not listening');
  // Cut off from the studio, whatever it last said.
  await page.context().setOffline(true);
  await page.request.post(`/__dev/drop?doc=${encodeURIComponent(doc)}`).catch(() => {});
  await expect(rail(page).getByText('Waiting for the AI.')).toBeVisible();
});

test('Send to Claude hands over a plain comment, and a plain reply to Claude counts too', async ({
  page,
}) => {
  const doc = await openDoc(page, 'Alpha beta gamma.\n');
  await addComment(page, 'beta', 'Is this right?');
  const card = rail(page).locator('.dc-thread');
  await expect(card.getByText('Waiting for the AI.')).toHaveCount(0);
  await card.getByText('Is this right?').click();
  await card.getByRole('button', { name: 'Send to the AI' }).click();
  await expect(card.getByText('Waiting for the AI.')).toBeVisible();
  await expect(card.getByRole('button', { name: 'Send to the AI' })).toHaveCount(0);
  await expectThreads(page, doc, (t) => expect(t[0]!.comments[0]!.toClaude).toBe(true));

  const [thread] = await threads(page, doc);
  await page.request.post(`/__dev/claude/reply`, {
    data: { doc, threadId: thread!.id, body: 'Yes.' },
  });
  await expect(card.getByText('Yes.')).toBeVisible();
  await card.getByText('Yes.').click();
  await card.getByRole('textbox', { name: 'Reply' }).fill('Are you sure');
  await page.keyboard.press('Control+Enter');
  // The reply says how far it has got. The first comment no longer does: Claude's answer is below it.
  await expect(card.getByText('Are you sure')).toBeVisible();
  await expect(card.getByText('Waiting for the AI.')).toHaveCount(1);
});

test('the comment key with nothing selected comments on the paragraph', async ({ page }) => {
  await openDoc(page, 'Alpha beta.\n\nGamma.\n');
  await page.getByText('Alpha beta.').click();
  await page.keyboard.press('Alt+m');
  await page.keyboard.type('All of it.');
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.dc-prose .dc-comment, .dc-prose [data-comment]').first()).toHaveText(
    'Alpha beta.',
  );
});

test('on a narrow screen, pressing commented words opens the comment at the foot of the page', async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 800 });
  const doc = await openDoc(page, 'Alpha beta gamma.\n\nDelta.\n');
  await addComment(page, 'beta', 'Is this right?');
  await page.getByRole('button', { name: 'Close comments' }).click();
  const dock = page.getByRole('region', { name: 'Comment', exact: true });
  await page.getByText('Delta.').click();
  await expect(dock).toBeHidden();
  await page.locator('.dc-comment', { hasText: 'beta' }).click();
  await expect(dock).toContainText('Is this right?');
  // The page keeps the keys.
  await page.keyboard.type('x');
  await expect(dock).toContainText('Is this right?');
  await dock.getByRole('button', { name: 'Resolve' }).click();
  await expect(dock).toBeHidden();
  await expectThreads(page, doc, (t) => expect(t[0]!.status).toBe('resolved'));
});

test('the status bar says how many comments there are and goes from one to the next', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 800 });
  const filler = Array.from({ length: 60 }, (_, i) => `Line ${i}.`).join('\n\n');
  await openDoc(page, `Alpha one.\n\n${filler}\n\nOmega two.\n`);
  await addComment(page, 'Omega', 'At the end');
  await addComment(page, 'Alpha', 'At the start');
  const bar = page.getByRole('group', { name: 'Comments' });
  await expect(bar).toContainText('1 of 2 comments');
  const card = (text: string) => rail(page).locator('.dc-thread').filter({ hasText: text });
  await expect(card('At the end')).not.toBeInViewport();
  await bar.getByRole('button', { name: 'Next comment' }).click();
  await expect(card('At the end')).toBeInViewport();
  await expect(bar).toContainText('2 of 2 comments');
  await bar.getByRole('button', { name: 'Next comment' }).click();
  await expect(card('At the start')).toBeInViewport();

  // A resolved one that is far away comes into view as it is shown.
  await bar.getByRole('button', { name: 'Previous comment' }).click();
  await card('At the end').getByRole('button', { name: 'Resolve' }).click();
  await runCommand(page, 'comments.next');
  await expect(card('At the start')).toBeInViewport();
  await bar.getByRole('button', { name: 'Show resolved (1)' }).click();
  await expect(rail(page).locator('.dc-thread[data-status="resolved"]')).toBeInViewport();
});

test('Tab goes from an empty reply to its buttons and on', async ({ page }) => {
  await openDoc(page, 'Alpha beta gamma.\n');
  await select(page, 'beta');
  await page.keyboard.press('Control+Alt+m');
  await page.keyboard.type('Why?');
  await page.keyboard.press('Control+Enter');
  await page.locator('.dc-thread').click();
  const reply = page.getByRole('textbox', { name: 'Reply' });
  await reply.focus();
  await page.keyboard.press('Tab');
  await expect(page.locator('.dc-thread').getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(reply).not.toBeFocused();
  await expect(page.locator('.dc-thread').getByRole('button', { name: 'Cancel' })).toBeHidden();
});

for (const [what, open] of [
  ['comment', 'Is this right?'],
  ['suggestion', 'Shorter.'],
] as const)
  test(`in a narrow window the card of a ${what} does not cover its words`, async ({ page }) => {
    await page.setViewportSize({ width: 720, height: 600 });
    const text = Array.from({ length: 30 }, (_, i) => `Paragraph w${i}x here.`).join('\n\n');
    const path = await openDoc(page, text);
    const words = page.getByText('w9x').first();
    if (what === 'comment') {
      await select(page, 'w9x');
      await page.keyboard.press('Control+Alt+m');
      await page.keyboard.type(open);
      await page.keyboard.press('Control+Enter');
      const panel = page.getByRole('button', { name: 'Close comments' });
      if (await panel.isVisible()) await panel.click();
    } else {
      await page.request.post('/__dev/claude/suggest', {
        data: { doc: path, find: 'w9x', replace: 'w9', reason: open },
      });
    }
    await page.getByText('w0x').click();
    const dock = page.locator('.dc-suggestion-dock');
    for (const y of [560, 420, 300, 180, 90]) {
      await page.locator('.dc-prose').focus();
      await page.keyboard.press('Control+Home');
      await expect(dock).toBeHidden();
      await words.evaluate((el, at) => {
        scrollBy({ top: el.getBoundingClientRect().top - at, behavior: 'instant' });
      }, y);
      await words.click({ position: { x: 4, y: 4 } });
      await expect(dock).toContainText(open);
      const apart = async () => {
        await page.waitForTimeout(150);
        const [card, at] = [(await dock.boundingBox())!, (await words.boundingBox())!];
        expect(at.y + at.height <= card.y || at.y >= card.y + card.height, `at ${y}`).toBe(true);
        expect(at.y, `at ${y}`).toBeGreaterThan(48);
        expect(at.y + at.height, `at ${y}`).toBeLessThan(600);
      };
      await apart();
      if (what === 'suggestion') continue;
      await dock.getByRole('textbox', { name: 'Reply' }).click();
      await apart();
    }
    // It goes with Escape in the page, and with its own button.
    await words.click({ position: { x: 4, y: 4 } });
    await expect(dock).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dock).toBeHidden();
    await page.getByText('w0x').click();
    await words.click({ position: { x: 4, y: 4 } });
    await dock.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dock).toBeHidden();
    await expect(page.locator('.dc-prose')).toBeFocused();
  });

test('the toolbar does not come back over the page once a comment is written, and none of it prints', async ({
  page,
}) => {
  await openDoc(page, '# Title\n\nWords to talk about.\n');
  const toolbar = page.getByRole('toolbar', { name: 'Format selection' });
  await select(page, 'Words');
  await expect(toolbar).toBeVisible();
  await addComment(page, 'Words', 'Shorter?');
  await expect(page.locator('.dc-prose')).toBeFocused();
  await page.waitForTimeout(300);
  await expect(toolbar).toBeHidden();
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.dc-comment').first()).toHaveCSS(
    'background-color',
    'rgba(0, 0, 0, 0)',
  );
  await page.emulateMedia({ media: null });
  // Other words, or the same ones again, have it.
  await select(page, 'talk');
  await expect(toolbar).toBeVisible();
});
