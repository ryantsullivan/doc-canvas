import type { Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { expect, expectMarkdown, openDoc, test } from './fixtures';
import { claudeMenu } from './menus-helpers';

async function claudeSuggests(
  page: Page,
  doc: string,
  find: string,
  replace: string,
  reason: string,
): Promise<void> {
  const res = await page.request.post('/__dev/claude/suggest', {
    data: { doc, find, replace, reason },
  });
  expect(res.ok()).toBeTruthy();
}

const cards = (page: Page) => page.locator('[data-rail="suggestions"] [data-suggestion-card]');
const card = (page: Page, text: string) => cards(page).filter({ hasText: text });

test('in Suggesting mode the person’s typing and deleting become suggestions (S1)', async ({
  page,
}) => {
  const path = await openDoc(page, 'Alpha beta gamma.\n');
  await page.getByRole('radio', { name: 'Suggesting' }).click();
  await expect(page.getByRole('radio', { name: 'Suggesting' })).toHaveAttribute(
    'aria-checked',
    'true',
  );

  await page.getByText('Alpha beta gamma.').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' delta');
  const ins = page.locator('.dc-prose ins[data-suggestion]');
  await expect(ins).toHaveText(' delta');
  // Deleting your own pending insertion just removes it.
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await expect(ins).toHaveText(' del');

  // Deleting existing text marks it deleted and moves past it; typing next to it joins the change.
  // A click, not Home: the editor reads a Home key's selection change asynchronously.
  await page.getByText('Alpha beta gamma.').click({ position: { x: 1, y: 8 } });
  for (let i = 0; i < 5; i++) await page.keyboard.press('Delete');
  await expect(page.locator('.dc-prose del[data-suggestion]')).toHaveText('Alpha');
  await page.keyboard.type('Omega');
  await expect(page.locator('.dc-prose')).toHaveText('AlphaOmega beta gamma. del');

  await expect(cards(page)).toHaveCount(2);
  await expect(card(page, 'Omega')).toContainText('You');
  await expect(page.locator('.dc-review-count')).toHaveText('1 of 2 suggestions');
  // Each suggestion has its metadata in the live doc: the person as author, no reason.
  await expect(async () => {
    const res = await page.request.get(`/__dev/suggestions?doc=${encodeURIComponent(path)}`);
    const metas = Object.values((await res.json()) as Record<string, Record<string, unknown>>);
    expect(metas).toHaveLength(2);
    for (const m of metas) {
      expect(m).toMatchObject({ author: { kind: 'person', name: 'Robin Vale' }, reason: '' });
      expect(Date.parse(String(m.createdAt))).not.toBeNaN();
    }
  }).toPass({ timeout: 5000 });
  // The file keeps the original text while suggestions are open.
  await expectMarkdown(page, path, (md) => expect(md).toBe('Alpha beta gamma.\n'));

  await card(page, 'Omega')
    .getByRole('button', { name: /^Accept/ })
    .click();
  await expectMarkdown(page, path, (md) => expect(md).toBe('Omega beta gamma.\n'));
  await expect(cards(page)).toHaveCount(1);

  // Back in Editing mode, typing applies directly.
  await page.keyboard.press('Control+Alt+Shift+S');
  await expect(page.getByRole('radio', { name: 'Editing' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await page.getByText('Omega beta').click({ position: { x: 1, y: 8 } });
  await page.keyboard.type('Now ');
  await expectMarkdown(page, path, (md) => expect(md).toBe('Now Omega beta gamma.\n'));
});

test('reviewing Claude’s suggestions: accept, reject, by author, undo (S3)', async ({ page }) => {
  const path = await openDoc(page, 'The plan is good.\n\nWe ship in May.\n\nCosts are low.\n');
  await claudeSuggests(page, path, 'good', 'sound', 'More precise');
  await claudeSuggests(page, path, 'May', 'June', 'Matches the roadmap');
  await claudeSuggests(page, path, 'low', 'modest', 'Avoids overstating');
  await expect(cards(page)).toHaveCount(3);

  // The person adds one of their own.
  await page.getByRole('radio', { name: 'Suggesting' }).click();
  await page.getByText('Costs are').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' For now.');
  await expect(cards(page)).toHaveCount(4);
  await expect(page.locator('.dc-review-count')).toHaveText('4 of 4 suggestions');

  // Cards show the author and the one-line reason, beside their text.
  const precise = card(page, 'More precise');
  await expect(precise.locator('.dc-suggestion-author')).toHaveText('AI');
  // Hovering a card links it with its text; focusing it makes it active, and it lines up with it.
  await precise.hover();
  await expect(precise).toHaveAttribute('data-active', '');
  await expect(page.locator('.dc-prose .dc-suggestion-active').first()).toBeVisible();
  await precise.focus();
  await expect(async () => {
    const cardBox = (await precise.boundingBox())!;
    const textBox = (await page.locator('.dc-prose ins', { hasText: 'sound' }).boundingBox())!;
    expect(Math.abs(cardBox.y - textBox.y)).toBeLessThan(8);
    // Cards never overlap.
    const boxes = await cards(page).evaluateAll((els) =>
      els.map((e) => e.getBoundingClientRect()).map((r) => [r.top, r.bottom]),
    );
    boxes.sort((a, b) => a[0]! - b[0]!);
    for (let i = 1; i < boxes.length; i++) {
      expect(boxes[i]![0]).toBeGreaterThanOrEqual(boxes[i - 1]![1]!);
    }
  }).toPass({ timeout: 5000 });

  // The review UI passes axe (WCAG 2.2 AA), once the chrome is back from its typing fade.
  await expect(async () => {
    await page.mouse.move(10 + Math.random() * 20, 10);
    expect(
      await page
        .locator('.dc-topbar > *')
        .first()
        .evaluate((e) => getComputedStyle(e).opacity),
    ).toBe('1');
  }).toPass({ timeout: 5000 });
  const axe = await new AxeBuilder({ page })
    .include('.dc-topbar')
    .include('.dc-rail-right')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`)).toEqual(
    [],
  );

  // Accept one.
  await precise.getByRole('button', { name: /^Accept/ }).click();
  await expectMarkdown(page, path, (md) => expect(md).toContain('The plan is sound.'));
  await expect(page.locator('#dc-live')).toContainText('Suggestion accepted.');

  // Reject one.
  await card(page, 'Matches the roadmap')
    .getByRole('button', { name: /^Reject/ })
    .click();
  await expect(cards(page)).toHaveCount(2);
  await expect(page.locator('.dc-prose')).not.toContainText('June');

  // Accept all of Claude's, leaving the person's.
  await page.getByRole('button', { name: 'Accept all' }).click();
  await page.getByRole('menuitem', { name: 'AI only (1)' }).click();
  await expectMarkdown(page, path, (md) => expect(md).toContain('Costs are modest.'));
  await expect(cards(page)).toHaveCount(1);
  await expect(cards(page).first()).toContainText('You');

  // Undo brings Claude's suggestion back in one step.
  await page.getByText('We ship in').click();
  await page.keyboard.press('Control+z');
  await expect(cards(page)).toHaveCount(2);
  await expect(card(page, 'Avoids overstating')).toBeVisible();
  await expectMarkdown(page, path, (md) => expect(md).toContain('Costs are low.'));

  // Next and previous move between suggestions.
  await page.getByRole('button', { name: 'Next suggestion' }).click();
  await expect(card(page, 'Avoids overstating')).toHaveAttribute('data-active', '');

  // Reject everything that is left: the file has no open suggestions.
  await page.getByRole('button', { name: 'Reject all' }).click();
  await page.getByRole('menuitem', { name: 'All suggestions (2)' }).click();
  await expect(cards(page)).toHaveCount(0);
  await expect(page.locator('.dc-review-bar')).toHaveCount(0);
  await expect(page.locator('.dc-prose ins, .dc-prose del')).toHaveCount(0);
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('The plan is sound.\n\nWe ship in May.\n\nCosts are low.\n'),
  );
});

test('Next goes to each suggestion in turn, in view, and undo works from a card', async ({
  page,
}) => {
  const filler = Array.from({ length: 40 }, (_, i) => `Paragraph ${i} of the plan.`).join('\n\n');
  const path = await openDoc(page, `First word.\n\n${filler}\n\nLast word.\n`);
  await claudeSuggests(page, path, 'First', 'Opening', 'Clearer');
  await claudeSuggests(page, path, 'Last', 'Closing', 'Clearer');
  const count = page.locator('.dc-review-count');
  await expect(count).toHaveText('2 suggestions');
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight / 2));
  const next = page.getByRole('button', { name: 'Next suggestion' });
  for (const [text, at] of [
    ['Opening', 1],
    ['Closing', 2],
    ['Opening', 1],
  ] as const) {
    await next.click();
    await expect(count).toHaveText(`${at} of 2 suggestions`);
    // Clear of the bars at the top and at the foot, and nothing lies over it.
    await expect(async () => {
      const box = (await page.locator('.dc-prose ins', { hasText: text }).boundingBox())!;
      expect(box.y).toBeGreaterThan(100);
      expect(box.y).toBeLessThan(page.viewportSize()!.height - 100);
    }).toPass({ timeout: 5000 });
    await expect(page.getByRole('toolbar', { name: 'Format selection' })).toHaveCount(0);
  }

  // With one author there is nothing to choose, so the button acts at once.
  await card(page, 'Opening')
    .getByRole('button', { name: /^Accept/ })
    .click();
  await expect(card(page, 'Closing')).toBeFocused();
  await page.keyboard.press('Control+z');
  await expect(cards(page)).toHaveCount(2);
  await page.keyboard.press('Control+y');
  await expect(cards(page)).toHaveCount(1);
  await page.keyboard.press('Control+z');
  await page.getByRole('button', { name: 'Accept all' }).click();
  await expect(cards(page)).toHaveCount(0);
  await expectMarkdown(page, path, (md) => {
    expect(md).toContain('Opening word.');
    expect(md).toContain('Closing word.');
  });
  // The button is gone, and the page has the keys.
  await expect(page.locator('.dc-prose')).toBeFocused();
  await page.waitForTimeout(200);
  await expect(page.locator('.dc-prose')).toBeFocused();
});

test('Claude’s mode and the review state are written to the doc', async ({ page, browser }) => {
  const path = await openDoc(page, 'Mode test.\n');
  await claudeMenu(page).click();
  await page.getByRole('menuitemradio', { name: /^Always suggest/ }).click();
  await page.getByRole('button', { name: 'More for the review' }).click();
  await page.getByRole('menuitemradio', { name: 'In review' }).click();

  const other = await browser.newPage();
  await other.goto(`/?doc=${encodeURIComponent(path)}`);
  await expect(other.locator('.dc-bar-state')).toHaveText('In review');
  await claudeMenu(other).click();
  await expect(other.getByRole('menuitemradio', { name: /^Always suggest/ })).toBeChecked();
  await other.close();
});

test('on a narrow screen the active suggestion is docked above the review bar', async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 800 });
  const path = await openDoc(page, 'Alpha beta gamma.\n\nDelta epsilon.\n');
  await claudeSuggests(page, path, 'beta', 'bravo', 'Spelled out');
  await claudeSuggests(page, path, 'epsilon', 'echo', 'Matches');
  await expect(page.locator('.dc-review-count')).toHaveText('2 suggestions');
  // No cards squeezed into the narrow rail.
  await expect(cards(page)).toHaveCount(0);
  const dock = page.getByRole('region', { name: 'Suggestion' });
  await expect(dock).toBeHidden();

  await page.getByRole('button', { name: /Next suggestion/ }).click();
  await expect(dock).toContainText('Spelled out');
  // The card clears the review bar.
  const [d, bar] = [await dock.boundingBox(), await page.locator('.dc-review-bar').boundingBox()];
  expect(d!.y + d!.height).toBeLessThanOrEqual(bar!.y);

  await dock.getByRole('button', { name: /Accept/ }).click();
  await expectMarkdown(page, path, (md) => expect(md).toContain('Alpha bravo gamma.'));
  // The next suggestion takes its place, focused.
  await expect(dock).toContainText('Matches');
  await expect(dock.locator('[data-suggestion-card]')).toBeFocused();
  // Escape closes it; so does moving the cursor out of the suggestion.
  await page.keyboard.press('Escape');
  await expect(dock).toBeHidden();
  await page.getByText('epsilon').click();
  await expect(dock).toContainText('Matches');
  await page.getByText('Alpha bravo').click();
  await expect(dock).toBeHidden();
});

test('in Suggesting mode, formatting, headings and deleted pictures are proposed', async ({
  page,
}) => {
  const path = await openDoc(page, 'Alpha beta gamma.\n\nPlan\n\n![A cat](cat.png)\n\nEnd.\n');
  await page.getByRole('radio', { name: 'Suggesting' }).click();
  await page.getByText('Alpha beta').click({ position: { x: 1, y: 8 } });
  await page.keyboard.press('Control+Shift+ArrowRight');
  await page.keyboard.press('Control+b');
  await expect(card(page, 'Make it bold')).toBeVisible();
  await expect(page.locator('.dc-prose strong', { has: page.locator('ins') })).toContainText(
    'Alpha',
  );
  await page.getByText('Plan', { exact: true }).click();
  await page.keyboard.press('Control+Alt+2');
  await expect(card(page, 'Make it a heading 2')).toContainText('Plan');
  await page.locator('.dc-image').click();
  await page.keyboard.press('Delete');
  await expect(page.locator('.dc-prose [data-suggestion-kind="delete"]')).toHaveCount(1);
  await expect(cards(page)).toHaveCount(3);
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('Alpha beta gamma.\n\nPlan\n\n![A cat](cat.png)\n\nEnd.\n'),
  );
  // Words proposed for deletion are not counted.
  await expect(page.locator('[data-count="words"]')).toHaveText('5 words');
  for (let i = 3; i > 0; i--) {
    await cards(page)
      .first()
      .getByRole('button', { name: /^Accept/ })
      .click();
    await expect(cards(page)).toHaveCount(i - 1);
  }
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('**Alpha** beta gamma.\n\n## Plan\n\nEnd.\n'),
  );
});

test('zoomed in to 400%, nothing floats over the words or scrolls sideways', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 225 });
  const path = await openDoc(page, `# Plan\n\n${'Many words. '.repeat(80)}\n`);
  await claudeSuggests(page, path, 'Many', 'Few', 'Clearer');
  const bar = page.locator('.dc-review-bar');
  await expect(bar).toBeVisible();
  const text = (await page.locator('.dc-prose').boundingBox())!;
  for (const el of [bar, page.locator('.dc-panel-toggle')])
    expect((await el.boundingBox())!.y).toBeGreaterThanOrEqual(text.y + text.height);
  const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(await sideways()).toBe(0);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'New document' })).toBeVisible();
  expect(await sideways()).toBe(0);
});

test('while suggesting, the slash menu works after words typed at the end of the document', async ({
  page,
}) => {
  for (const [word, made] of [
    ['footnote', 'sup[data-footnote-ref]'],
    ['bullet', 'li'],
    ['table', 'table'],
    ['formula', '.dc-math-block'],
    ['note', '[role="note"]'],
  ] as const) {
    await openDoc(page, 'Second.\n');
    await page.getByRole('radio', { name: 'Suggesting' }).click();
    await page.getByText('Second.').click();
    await page.keyboard.press('End');
    await page.keyboard.type(` Fourth /${word}`);
    await expect(page.locator('.dc-slash')).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page.locator(`.dc-prose ${made}`).first(), word).toBeVisible();
    await expect(page.locator('.dc-prose')).not.toContainText(`/${word}`);
  }
});

test('while suggesting, Enter after an address goes to the new line', async ({ page }) => {
  await openDoc(page, 'Alpha.\n');
  await page.getByRole('radio', { name: 'Suggesting' }).click();
  await page.getByText('Alpha.').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' See https://plan.example/a');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Next line');
  const blocks = page.locator('.dc-prose > p');
  await expect(blocks).toHaveCount(2);
  await expect(blocks.nth(0)).toHaveText('Alpha. See https://plan.example/a');
  await expect(blocks.nth(1)).toHaveText('Next line');
  await expect(blocks.nth(0).locator('a')).toHaveText('https://plan.example/a');
});

test('while suggesting, a block that is moved is a suggestion, and rejecting it leaves one', async ({
  page,
}) => {
  const before = 'First.\n\nSecond.\n\nThird.\n';
  const path = await openDoc(page, before);
  await page.getByRole('radio', { name: 'Suggesting' }).click();
  for (const [text, key] of [
    ['First.', 'ArrowDown'],
    ['Third.', 'ArrowUp'],
  ] as const) {
    await page.getByText(text).click();
    await page.keyboard.press(`Control+Shift+${key}`);
    await expect(page.locator('.dc-prose ins')).toHaveText(text);
    await expect(page.locator('.dc-prose del')).toHaveText(text);
    await expect(cards(page)).toHaveCount(1);
    await expect(cards(page)).toContainText('Move it');
    await expectMarkdown(page, path, (md) => expect(md).toBe(before));
    await page.getByRole('button', { name: 'Reject all' }).click();
    await expect(page.locator('.dc-prose > p')).toHaveText(['First.', 'Second.', 'Third.']);
  }
  await page.getByText('First.').click();
  await page.keyboard.press('Control+Shift+ArrowDown');
  await page.getByRole('button', { name: 'Accept all' }).click();
  await expectMarkdown(page, path, (md) => expect(md).toBe('Second.\n\nFirst.\n\nThird.\n'));
});

const MOVED = 'The room holds forty people.\n\nLast words.\n';
const fifty = async (page: Page, path: string) => {
  await claudeSuggests(page, path, 'forty', 'fifty', 'The new room is larger.');
  await expect(cards(page)).toHaveCount(1);
};
const selectFirst = async (page: Page) => {
  await page.getByText('The room holds').click({ position: { x: 1, y: 8 } });
  await page.keyboard.press('Shift+End');
};

test.describe('the clipboard', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

  test('words that are cut and pasted keep their suggestion', async ({ page }) => {
    const path = await openDoc(page, MOVED);
    await fifty(page, path);
    await selectFirst(page);
    await page.keyboard.press('Control+x');
    await expect(cards(page)).toHaveCount(0);
    await page.getByText('Last words.').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' ');
    await page.keyboard.press('Control+v');
    await expect(page.locator('.dc-prose del')).toHaveText('forty');
    await expect(page.locator('.dc-prose ins')).toHaveText('fifty');
    await expect(cards(page)).toContainText('The new room is larger.');
    await expectMarkdown(page, path, (md) =>
      expect(md).toContain('Last words. The room holds forty people.'),
    );
    // Once more: the suggestion is there already, and stays one.
    await page.keyboard.press('Enter');
    await page.keyboard.press('Control+v');
    await expect(page.locator('.dc-prose > p').last()).toHaveText('The room holds forty people.');
    await expect(page.locator('.dc-prose ins')).toHaveCount(1);
  });

  test('other documents and programs get the words without suggestions', async ({ page }) => {
    const path = await openDoc(page, MOVED);
    await fifty(page, path);
    await page.getByText('Last words.').click();
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Control+c');
    const read = (type: string) =>
      page.evaluate(async (t) => {
        const [item] = await navigator.clipboard.read();
        return (await item!.getType(t)).text();
      }, type);
    expect(await read('text/plain')).toBe(MOVED.trimEnd());
    expect(await read('text/html')).not.toMatch(/fifty|<del|<ins|larger/);
    const other = await openDoc(page, '');
    await page.locator('.dc-prose').click();
    await page.keyboard.press('Control+v');
    await expectMarkdown(page, other, (md) => expect(md.trim()).toBe(MOVED.trim()));
  });

  test('words that are only proposed can be copied', async ({ page }) => {
    const path = await openDoc(page, MOVED);
    await fifty(page, path);
    await page.locator('.dc-prose ins').dblclick();
    await page.keyboard.press('Control+c');
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toMatch(/^(forty|fifty|The new)/);
  });
});

for (const mode of ['Editing', 'Suggesting'])
  test(`${mode}: clearing the format or making code settles no suggestion`, async ({ page }) => {
    const path = await openDoc(page, MOVED.replace('people', '**people**'));
    await page.getByRole('radio', { name: mode }).click();
    await fifty(page, path);
    await selectFirst(page);
    await page.keyboard.press('Control+\\');
    await expect(page.locator('.dc-prose del').first()).toHaveText('forty');
    await expect(page.locator('.dc-prose ins').first()).toHaveText('fifty');
    if (mode === 'Editing') {
      await expect(page.locator('.dc-prose strong')).toHaveCount(0);
      await expectMarkdown(page, path, (md) => expect(md).toBe(MOVED));
    }
    await page.keyboard.press('Control+Alt+c');
    await expect(page.getByText('This text has open suggestions.')).toBeVisible();
    await expect(page.locator('.dc-prose pre')).toHaveCount(0);
    await expect(page.locator('.dc-prose del').first()).toHaveText('forty');
    // Nothing is in the way once it is decided.
    await page.getByRole('button', { name: 'Accept all' }).click();
    if (mode === 'Suggesting')
      await page.getByRole('menuitem', { name: /^All suggestions/ }).click();
    await page.getByText('Last words.').click();
    await page.getByText('The room holds').click();
    await page.keyboard.press('Control+Alt+c');
    await expect(page.locator('.dc-prose pre')).toContainText('The room holds fifty people.');
  });

test('while suggesting, a heading made of words with a suggestion is one too', async ({ page }) => {
  const path = await openDoc(page, MOVED);
  await page.getByRole('radio', { name: 'Suggesting' }).click();
  await page.getByText('The room holds').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Or more.');
  await page.keyboard.press('Control+Alt+2');
  await expect(page.locator('.dc-prose h2')).toHaveText('The room holds forty people. Or more.');
  await expect(cards(page)).toHaveCount(1);
  await expectMarkdown(page, path, (md) => expect(md).toBe(MOVED));
  await page.getByRole('button', { name: 'Reject all' }).click();
  await expect(page.locator('.dc-prose h2')).toHaveCount(0);
  await expect(page.locator('.dc-prose > p')).toHaveText([
    'The room holds forty people.',
    'Last words.',
  ]);

  // Claude's has to be decided first: one suggestion cannot stand on another.
  await fifty(page, path);
  await page.getByText('The room holds').click();
  await page.keyboard.press('Control+Alt+2');
  await expect(page.getByText('This text has open suggestions.')).toBeVisible();
  await expect(page.locator('.dc-prose h2')).toHaveCount(0);
});

test('while suggesting, Markdown signs work as they are typed', async ({ page }) => {
  const path = await openDoc(page, MOVED);
  await page.getByRole('radio', { name: 'Suggesting' }).click();
  await page.getByText('Last words.').click({ position: { x: 1, y: 8 } });
  await page.keyboard.type('### ');
  await expect(page.locator('.dc-prose h3')).toHaveText('Last words.');
  await expect(page.locator('.dc-prose')).not.toContainText('#');
  await expectMarkdown(page, path, (md) => expect(md).toBe(MOVED));
  await page.getByText('The room holds').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' A **bold** one.');
  await expect(page.locator('.dc-prose strong')).toHaveText('bold');
  await page.getByRole('button', { name: 'Accept all' }).click();
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('The room holds forty people. A **bold** one.\n\n### Last words.\n'),
  );
});

test('typing over a selection across blocks is one suggestion, and rejecting it gives all back', async ({
  page,
}) => {
  const text = 'Before the list.\n\n- one\n- two\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\nAfter it.\n';
  const path = await openDoc(page, text);
  await page.getByRole('radio', { name: 'Suggesting' }).click();
  await page.getByText('Before the list.').click({ position: { x: 1, y: 8 } });
  await page.getByText('two').click({ modifiers: ['Shift'] });
  await page.keyboard.type('New words');
  await expect(cards(page)).toHaveCount(1);
  await expectMarkdown(page, path, (md) => expect(md).toBe(text));
  await card(page, 'New words').getByRole('button', { name: 'Reject' }).click();
  await expect(cards(page)).toHaveCount(0);
  await expectMarkdown(page, path, (md) => expect(md).toBe(text));
});

test('a change in code is suggested as the whole block', async ({ page }) => {
  const text = 'Rides:\n\n```js\nlet a = 18;\n```\n';
  const path = await openDoc(page, text);
  await page.getByRole('radio', { name: 'Suggesting' }).click();
  await page.locator('.dc-prose pre').first().click();
  await page.keyboard.press('End');
  await page.keyboard.type(' // days');
  await expect(cards(page)).toHaveCount(1);
  await expectMarkdown(page, path, (md) => expect(md).toBe(text));
  await cards(page).getByRole('button', { name: 'Accept' }).click();
  await expectMarkdown(page, path, (md) => expect(md).toBe(text.replace(';', '; // days')));
});

test('deciding by key goes on to the next suggestion', async ({ page }) => {
  const path = await openDoc(page, 'One here.\n\nTwo here.\n\nThree here.\n');
  for (const word of ['One', 'Two', 'Three'])
    await claudeSuggests(page, path, word, `${word}s`, 'Clearer');
  const count = page.locator('.dc-review-count');
  await expect(count).toHaveText('3 suggestions');
  await page.getByText('Two').first().click();
  await page.keyboard.press('Control+Alt+Enter');
  await expect(count).toHaveText('2 of 2 suggestions');
  await page.keyboard.press('Control+Alt+Backspace');
  await expect(count).toHaveText('1 suggestion');
  await page.keyboard.press('Control+Alt+Enter');
  await expect(count).toHaveCount(0);
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('Ones here.\n\nTwos here.\n\nThree here.\n'),
  );
});

test('the toolbar of a picture stays clear of the review bar', async ({ page }) => {
  const filler = Array.from({ length: 30 }, (_, i) => `Paragraph ${i}.`).join('\n\n');
  const path = await openDoc(page, `First.\n\n${filler}\n\n![A cat](cat.png)\n\n${filler}\n`);
  await claudeSuggests(page, path, 'First', 'Opening', 'Clearer');
  const bar = page.locator('.dc-review-bar');
  await expect(bar).toBeVisible();
  const image = page.locator('.dc-image');
  // The foot of the picture right above the bar, where a toolbar below it would go under the bar.
  await image.evaluate((el) => {
    const top = document.querySelector('.dc-review-bar')!.getBoundingClientRect().top;
    scrollBy(0, el.getBoundingClientRect().bottom - top + 10);
  });
  await image.click();
  const tools = page.locator('.dc-block-bar').last();
  await expect(tools).toBeVisible();
  await expect
    .poll(async () => {
      const [a, b] = [(await tools.boundingBox())!, (await bar.boundingBox())!];
      return a.y + a.height <= b.y;
    })
    .toBe(true);
});

test('what is selected is not on paper, a callout keeps its word, and open suggestions are named', async ({
  page,
}) => {
  const path = await openDoc(
    page,
    '> [!WARNING]\n> Hot.\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n![A cat](cat.png)\n\nEnd words.\n',
  );
  await page.locator('.dc-image').click();
  await expect(page.locator('.dc-image[data-selected]')).toBeVisible();
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.dc-callout-kind')).toBeVisible();
  await expect(page.locator('.dc-callout-chevron')).toBeHidden();
  await expect(page.locator('.dc-image-missing')).toHaveCSS('outline-style', 'none');
  await expect(page.locator('.dc-prose tr').first()).toHaveCSS('display', 'table-header-group');
  await page.emulateMedia({ media: null });

  const notice = page.getByText('Open suggestions are not printed.');
  await page.evaluate(() => dispatchEvent(new Event('afterprint')));
  await expect(notice).toHaveCount(0);
  await claudeSuggests(page, path, 'End', 'Last', 'Clearer');
  await expect(page.locator('.dc-prose ins')).toBeVisible();
  await page.evaluate(() => dispatchEvent(new Event('afterprint')));
  await expect(notice).toBeVisible();
  // The one that is looked at is only marked on the screen.
  await page.locator('.dc-prose del').click();
  const word = page.locator('.dc-prose .dc-suggestion-active', { hasText: 'End' }).first();
  await expect(word).not.toHaveCSS('box-shadow', 'none');
  await page.emulateMedia({ media: 'print' });
  await expect(word).toHaveCSS('box-shadow', 'none');
  await expect(page.locator('.dc-prose del')).toHaveCSS('box-shadow', 'none');
});

test('while suggesting, a new paragraph, a list and a checked box are suggestions', async ({
  page,
}) => {
  const text =
    'Alpha beta.\n\nPlain words.\n\n- [ ] Ask\n- [ ] Tell\n\n| A | B |\n| - | - |\n| 1 | 2 |\n';
  const path = await openDoc(page, text);
  await page.getByRole('radio', { name: 'Suggesting' }).click();

  await page.getByText('Alpha beta.').click();
  await page.keyboard.press('End');
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Enter');
  await expect(card(page, 'Start a new paragraph here')).toBeVisible();
  await page.keyboard.type('new ');
  await expect(page.locator('.dc-prose > p').nth(1)).toHaveText('new beta.');
  await expect(cards(page)).toHaveCount(1);

  await page.getByText('Plain words.').click();
  await page.keyboard.press('ControlOrMeta+Shift+8');
  await expect(card(page, 'Make it a bulleted list')).toBeVisible();
  await page.keyboard.type('!');
  await expect(cards(page)).toHaveCount(2);

  await page.getByRole('checkbox').first().click();
  await expect(card(page, 'Check it off')).toBeVisible();
  // The box as it was cannot be checked again: what stands beside it can.
  await expect(cards(page)).toHaveCount(3);

  await expectMarkdown(page, path, (md) => expect(md).toBe(text));

  // The mode stays after a reload, and so do the suggestions.
  await page.reload();
  await expect(page.getByRole('radio', { name: 'Suggesting' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await expect(cards(page)).toHaveCount(3);
  await card(page, 'Check it off').getByRole('button', { name: 'Accept' }).click();
  await expect(cards(page)).toHaveCount(2);
  await expectMarkdown(page, path, (md) => expect(md).toBe(text.replace('[ ] Ask', '[x] Ask')));
  await page.keyboard.press('ControlOrMeta+z');
  await expect(cards(page)).toHaveCount(3);
});

test('Suggesting goes along to the next document, and stays there after a reload', async ({
  page,
}) => {
  const next = await openDoc(page, '# Next\n\nWords.\n');
  await openDoc(page, `# First\n\n[On](/${next}).\n`);
  await page.getByRole('radio', { name: 'Suggesting' }).click();
  await page.getByRole('link', { name: 'On' }).click({ modifiers: ['ControlOrMeta'] });
  await expect(page.getByRole('heading', { name: 'Next' })).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Suggesting' })).toBeChecked();
  await page.reload();
  await expect(page.getByRole('radio', { name: 'Suggesting' })).toBeChecked();
});
