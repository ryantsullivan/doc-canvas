import type { Page } from '@playwright/test';
import { expect, test } from './studio';

/** "Undo Claude's last change", in the Claude menu. */
function claudeUndo(page: Page) {
  const menu = page.getByRole('button', { name: /^AI/ });
  const item = page.getByRole('menuitem', { name: 'Undo the AI’s last change' });
  return {
    async click() {
      await menu.click();
      await item.click();
    },
    /** Whether there is a change of Claude's to undo. */
    async expectOn(on: boolean) {
      await menu.click();
      const it = expect(item);
      await (on ? it.not : it).toHaveAttribute('aria-disabled', 'true');
      await page.keyboard.press('Escape');
      await expect(item).toHaveCount(0);
    },
  };
}

test('opens from the link Claude gives, then drops the token from the address', async ({
  page,
  studio,
}) => {
  await studio.write('docs/plan.md', '# Plan\n\nShip in March.\n');
  const { summary } = await studio.call('open_doc', { path: 'docs/plan.md' });
  await page.goto(String(summary.url));
  await expect(page.getByRole('heading', { level: 1, name: 'Plan' })).toBeVisible();
  expect(page.url()).not.toContain('token=');
  await expect(page.locator('.dc-connection')).toHaveAttribute('data-status', 'connected');
});

test('Claude drafts a section and the person sees it arrive', async ({ page, studio }) => {
  const { summary } = await studio.call('open_doc', { path: 'docs/new' });
  await page.goto(String(summary.url));
  await expect(page.locator('.dc-prose')).toBeVisible();
  await studio.call('write_section', {
    path: 'docs/new.md',
    heading: 'Problem',
    markdown: 'Approvals take four days.\n\nEvery claim is checked by hand.',
  });
  await expect(page.getByRole('heading', { name: 'Problem' })).toBeVisible();
  await expect(page.getByText('Every claim is checked by hand.')).toBeVisible();
  await expect.poll(() => studio.file('docs/new.md')).toContain('Every claim is checked by hand.');
});

test('the person types, the file is saved and Claude reads it', async ({ page, studio }) => {
  await studio.write('docs/notes.md', '# Notes\n\nFirst line.\n');
  const { summary } = await studio.call('open_doc', { path: 'docs/notes.md' });
  await page.goto(String(summary.url));
  await page.getByText('First line.').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Typed in the canvas.');
  await expect
    .poll(() => studio.file('docs/notes.md'))
    .toBe('# Notes\n\nFirst line. Typed in the canvas.\n');
  const read = await studio.call('read_doc', { path: 'docs/notes.md', range: 'all' });
  expect(read.text).toContain('First line. Typed in the canvas.');
});

test('the page says Saved only when the file has the words', async ({ page, studio }) => {
  await studio.write('docs/saved.md', '# Saved\n\nFirst line.\n');
  const { summary } = await studio.call('open_doc', { path: 'docs/saved.md' });
  await page.goto(String(summary.url));
  const said = page.locator('.dc-connection');
  await expect(said).toHaveText('Saved');
  await page.getByText('First line.').click();
  await page.keyboard.press('End');
  for (const words of [' One.', ' Two.']) {
    await page.keyboard.type(words);
    expect(await said.textContent()).toBe('Saving');
    await expect(said).toHaveText('Saved');
    expect(await studio.file('docs/saved.md')).toContain(words);
  }
  // Also for what Claude writes.
  await studio.call('write_section', {
    path: 'docs/saved.md',
    heading: 'Next',
    markdown: 'From Claude.',
  });
  await expect(page.getByText('From Claude.')).toBeVisible();
  await expect.poll(() => studio.file('docs/saved.md')).toContain('From Claude.');
  await expect(said).toHaveText('Saved');
});

test('an edit to the file on disk shows up in the open page', async ({ page, studio }) => {
  await studio.write('docs/disk.md', '# Disk\n\nBefore.\n');
  const { summary } = await studio.call('open_doc', { path: 'docs/disk.md' });
  await page.goto(String(summary.url));
  await expect(page.getByText('Before.')).toBeVisible();
  await studio.write('docs/disk.md', '# Disk\n\nAfter a git pull.\n');
  await expect(page.getByText('After a git pull.')).toBeVisible();
});

test("Claude's direct edit lands in the page and can be undone from the canvas", async ({
  page,
  studio,
}) => {
  await studio.write('docs/undo.md', '# Undo\n\nOld words.\n');
  await studio.call('set_claude_mode', { path: 'docs/undo.md', mode: 'direct' });
  const { summary } = await studio.call('open_doc', { path: 'docs/undo.md' });
  await page.goto(String(summary.url));
  await studio.call('propose_edit', {
    path: 'docs/undo.md',
    find: 'Old',
    replace: 'New',
    reason: '',
  });
  await expect(page.getByText('New words.')).toBeVisible();
  // As the canvas does it: from the page, with its session cookie.
  const undo = await page.evaluate(async () => {
    const res = await fetch('/api/doc/claude/undo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: 'docs/undo.md' }),
    });
    return res.json();
  });
  expect(undo).toEqual({ undone: true, remaining: 0 });
  await expect(page.getByText('Old words.')).toBeVisible();
});

test('undoing Claude after its suggestion was accepted leaves the text whole', async ({
  page,
  studio,
}) => {
  await studio.write('docs/decided.md', '# Bridge\n\nThe bridge is old and bad.\n');
  const { summary } = await studio.call('open_doc', { path: 'docs/decided.md' });
  await page.goto(String(summary.url));
  await expect(page.getByText('The bridge is old and bad.')).toBeVisible();
  await studio.call('propose_edit', {
    path: 'docs/decided.md',
    find: 'old and bad',
    replace: 'old. Repair it',
    reason: 'Shorter',
  });
  const undo = claudeUndo(page);
  await undo.expectOn(true);
  await page.getByRole('button', { name: /^Accept: / }).click();
  await expect(page.locator('.dc-prose ins, .dc-prose del')).toHaveCount(0);
  // Once the person has gone on, there is nothing of Claude's left to take back.
  await page.locator('.dc-prose p').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Soon.');
  await undo.expectOn(false);
  await page.keyboard.press('Alt+z');
  await expect(page.locator('.dc-prose p')).toHaveText('The bridge is old. Repair it. Soon.');
  await expect
    .poll(() => studio.file('docs/decided.md'))
    .toContain('The bridge is old. Repair it. Soon.');
});

test('words typed under Claude’s draft stay apart from it', async ({ page, studio }) => {
  await studio.write('docs/both.md', '# Plan\n');
  const { summary } = await studio.call('open_doc', { path: 'docs/both.md' });
  await page.goto(String(summary.url));
  await page.locator('.dc-prose h1').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  const write = studio.call('write_section', {
    path: 'docs/both.md',
    heading: 'From Claude',
    markdown: 'One.\n\nTwo.',
  });
  // The draft goes after what is there when it starts, so the words come once it has.
  await expect(page.locator('.dc-prose h2')).toBeVisible();
  await page.keyboard.type('My own words.', { delay: 60 });
  await write;
  const both = '# Plan\n\n## From Claude\n\nOne.\n\nTwo.\n\nMy own words.\n';
  await expect.poll(() => studio.file('docs/both.md')).toBe(both);

  // One press takes the draft away, and undo brings it back.
  await page.keyboard.press('Alt+z');
  await expect.poll(() => studio.file('docs/both.md')).toBe('# Plan\n\nMy own words.\n');
  await expect(page.locator('.dc-notice')).toContainText('Undid the last AI change.');
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => studio.file('docs/both.md')).toBe(both);
  await expect(page.locator('.dc-notice')).toContainText('Brought back the AI change.');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(() => studio.file('docs/both.md')).toBe('# Plan\n\nMy own words.\n');
});

test('a suggestion of Claude’s that was undone comes back with its reason', async ({
  page,
  studio,
}) => {
  await studio.write('docs/again.md', '# Bridge\n\nThe bridge is old and bad.\n');
  const { summary } = await studio.call('open_doc', { path: 'docs/again.md' });
  await page.goto(String(summary.url));
  await expect(page.getByText('The bridge is old and bad.')).toBeVisible();
  await studio.call('propose_edit', {
    path: 'docs/again.md',
    find: 'old and bad',
    replace: 'weak',
    reason: 'One word is enough',
    mode: 'suggest',
  });
  await expect(page.getByText('One word is enough').first()).toBeVisible();
  await claudeUndo(page).click();
  await expect(page.locator('.dc-prose ins, .dc-prose del')).toHaveCount(0);
  await expect(page.getByText('One word is enough')).toHaveCount(0);
  // Long enough that what belongs to no suggestion any more is cleared away.
  await page.waitForTimeout(1500);
  await page.getByRole('button', { name: 'Bring it back' }).click();
  await expect(page.locator('.dc-prose ins')).toHaveText('weak');
  await expect(page.getByText('One word is enough').first()).toBeVisible();
  await claudeUndo(page).expectOn(true);
});

test('Undo Claude starts with what was just accepted', async ({ page, studio }) => {
  await studio.write('docs/undo-accepted.md', '# Fair\n\nIn May.\n');
  const { summary } = await studio.call('open_doc', { path: 'docs/undo-accepted.md' });
  await page.goto(String(summary.url));
  await expect(page.locator('.dc-prose h1')).toBeVisible();
  await studio.call('write_section', {
    path: 'docs/undo-accepted.md',
    heading: 'Costs',
    markdown: '- One tent\n- Two helpers',
    mode: 'direct',
  });
  await expect(page.getByText('Two helpers')).toBeVisible();
  await studio.call('propose_edit', {
    path: 'docs/undo-accepted.md',
    find: 'Two helpers',
    replace: 'Two helpers from the school',
    reason: 'Says who they are',
    mode: 'suggest',
  });
  const accept = page.getByRole('button', { name: /^Accept/ }).first();
  await accept.click();
  await expect(page.locator('.dc-prose ins')).toHaveCount(0);
  const undo = claudeUndo(page);
  await page.waitForTimeout(1500);
  // First the decision, then the suggestion, and only then what Claude wrote before it.
  await undo.click();
  await expect(page.locator('.dc-prose ins')).toContainText('from the school');
  await undo.click();
  await expect(page.locator('.dc-prose ins')).toHaveCount(0);
  await expect(page.getByText('Two helpers', { exact: true })).toBeVisible();
  await undo.click();
  await expect(page.getByText('Two helpers')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Costs' })).toHaveCount(0);
});

for (const [decide, back] of [
  ['Accept', 'ControlOrMeta+z'],
  ['Accept', 'Alt+z'],
  ['Reject', 'ControlOrMeta+z'],
] as const)
  test(`Undo Claude withdraws a replacement whole after ${decide} was taken back with ${back}`, async ({
    page,
    studio,
  }) => {
    const path = `docs/withdraw-${decide}-${back.length}.md`;
    const before = '# Fair\n\nWe expect thirty guests and forty cakes.\n';
    await studio.write(path, before);
    const { summary } = await studio.call('open_doc', { path });
    await page.goto(String(summary.url));
    for (const [find, replace] of [
      ['thirty', 'sixty'],
      ['forty', 'fifty'],
    ])
      await studio.call('propose_edit', { path, find, replace, reason: 'More', mode: 'suggest' });
    const words = page.locator('.dc-prose p');
    await expect(words).toHaveText('We expect thirtysixty guests and fortyfifty cakes.');
    await page.getByRole('button', { name: `${decide} all` }).click();
    await expect(page.locator('.dc-prose :is(ins, del)')).toHaveCount(0);
    const undo = claudeUndo(page);
    // Twice over: then there are copies of copies.
    for (let i = 0; i < 2; i++) {
      await page.keyboard.press(back);
      await expect(words).toHaveText('We expect thirtysixty guests and fortyfifty cakes.');
      if (i === 1 || back === 'Alt+z') break;
      await page.keyboard.press('ControlOrMeta+Shift+z');
      await expect(page.locator('.dc-prose :is(ins, del)')).toHaveCount(0);
    }
    await undo.click();
    await expect(words).toHaveText('We expect thirtysixty guests and forty cakes.');
    await undo.click();
    await expect(words).toHaveText('We expect thirty guests and forty cakes.');
    await expect(page.locator('.dc-prose :is(ins, del)')).toHaveCount(0);
    await expect.poll(() => studio.file(path)).toBe(before);
  });

test('undoing what Claude wrote takes what was accepted in it along, and leaves no part of a word', async ({
  page,
  studio,
}) => {
  const undo = claudeUndo(page);
  const words = page.locator('.dc-prose');
  const none = page.locator('.dc-prose :is(ins, del)');
  const start = async (path: string) => {
    await studio.write(path, '# Fair\n\nThe fair is on Monday.\n');
    const { summary } = await studio.call('open_doc', { path });
    await page.goto(String(summary.url));
    await expect(words).toContainText('The fair is on Monday.');
  };
  const suggest = async (path: string, find: string, replace: string) => {
    await studio.call('propose_edit', { path, find, replace, reason: 'Better', mode: 'suggest' });
    await expect(words).toContainText(replace);
  };
  const section = (path: string) =>
    studio.call('write_section', {
      path,
      heading: 'Meeting',
      markdown: 'We meet on Tuesday with forty people.',
      mode: 'direct',
    });
  const type = async () => {
    await page.getByText('The fair is on').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Mine.');
  };

  // The person wrote on after accepting it.
  await start('docs/part-1.md');
  await section('docs/part-1.md');
  await suggest('docs/part-1.md', 'Tuesday', 'Thursday');
  await page.getByRole('button', { name: /^Accept: / }).click();
  await type();
  await undo.click();
  await expect(page.locator('.dc-notice')).toContainText('and what you accepted in it');
  await expect
    .poll(() => studio.file('docs/part-1.md'))
    .toBe('# Fair\n\nThe fair is on Monday. Mine.\n');
  await page.getByRole('button', { name: 'Bring it back' }).click();
  await expect(words).toContainText('We meet on Thursday with forty people.');

  // One accepted, the other rejected.
  await start('docs/part-2.md');
  await section('docs/part-2.md');
  await suggest('docs/part-2.md', 'Tuesday', 'Thursday');
  await suggest('docs/part-2.md', 'forty', 'fifty');
  await page
    .getByRole('button', { name: /^Accept: / })
    .first()
    .click();
  await page
    .getByRole('button', { name: /^Reject: / })
    .first()
    .click();
  await expect(none).toHaveCount(0);
  await undo.click();
  await expect.poll(() => studio.file('docs/part-2.md')).toBe('# Fair\n\nThe fair is on Monday.\n');

  // In a sentence of the person's, where Claude's first change was direct.
  await start('docs/part-3.md');
  await studio.call('propose_edit', {
    path: 'docs/part-3.md',
    find: 'Monday',
    replace: 'Tuesday',
    reason: 'Moved',
    mode: 'direct',
  });
  await suggest('docs/part-3.md', 'Tuesday', 'Thursday');
  await page.getByRole('button', { name: /^Accept: / }).click();
  await expect(words).toContainText('The fair is on Thursday.');
  await type();
  await undo.expectOn(true);
  await undo.click();
  // The word that was accepted takes the place of both that went before it, and stays whole.
  await expect(page.locator('.dc-notice')).toContainText('it stays as you left it');
  await undo.expectOn(false);
  await expect
    .poll(() => studio.file('docs/part-3.md'))
    .toBe('# Fair\n\nThe fair is on Thursday. Mine.\n');
});

test('Undo Claude leaves a sentence as the person left it where they changed Claude’s word', async ({
  page,
  studio,
}) => {
  const undo = claudeUndo(page);
  const sentence = page.locator('.dc-prose p').first();
  const start = async (path: string) => {
    await studio.write(path, 'We start on Monday in the hall.\n');
    const { summary } = await studio.call('open_doc', { path });
    await page.goto(String(summary.url));
    await expect(sentence).toHaveText('We start on Monday in the hall.');
    await studio.call('propose_edit', {
      path,
      find: 'Monday',
      replace: 'Tuesday',
      reason: 'Moved',
      mode: 'direct',
    });
    await expect(sentence).toHaveText('We start on Tuesday in the hall.');
  };
  const stays = async (path: string, text: string) => {
    await expect(sentence).toHaveText(text);
    await undo.click();
    await expect(page.locator('.dc-notice')).toContainText('it stays as you left it');
    await undo.expectOn(false);
    await expect.poll(() => studio.file(path)).toBe(`${text}\n`);
  };
  const word = async (path: string) => {
    await start(path);
    // The middle of the word, which gets picked whole.
    const box = await sentence.evaluate((p) => {
      const range = document.createRange();
      const at = p.firstChild!.textContent!.indexOf('Tuesday');
      range.setStart(p.firstChild!, at);
      range.setEnd(p.firstChild!, at + 7);
      const { x, y, width, height } = range.getBoundingClientRect();
      return { x: x + width / 2, y: y + height / 2 };
    });
    await page.mouse.dblclick(box.x, box.y);
  };

  await word('docs/over-1.md');
  await page.keyboard.type('Friday');
  await stays('docs/over-1.md', 'We start on Friday in the hall.');

  await word('docs/over-2.md');
  await page.keyboard.type('Monday');
  await stays('docs/over-2.md', 'We start on Monday in the hall.');

  // Only a part of it: the letters before "day".
  await word('docs/over-3.md');
  await page.keyboard.press('ArrowRight');
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowLeft');
  for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.type('hurs');
  await stays('docs/over-3.md', 'We start on Thursday in the hall.');

  // Put back on disk, as git does.
  await start('docs/over-4.md');
  await expect.poll(() => studio.file('docs/over-4.md')).toContain('Tuesday');
  await studio.write('docs/over-4.md', 'We start on Monday in the hall.\n');
  await stays('docs/over-4.md', 'We start on Monday in the hall.');
});

test('Undo Claude leaves a word that the person proposes to change', async ({ page, studio }) => {
  const undo = claudeUndo(page);
  const sentence = page.locator('.dc-prose p').first();
  for (const [i, [old, now, typed, decide, left]] of (
    [
      ['Monday', 'Tuesday', 'Friday', 'Accept', 'Friday'],
      ['Monday', 'Tuesday', 'Friday', 'Reject', 'Tuesday'],
      ['Monday', 'Tuesday', '', 'Accept', ''],
      ['red', 'blue', 'green', 'Accept', 'green'],
      ['red', 'blue', 'green', 'Reject', 'blue'],
    ] as const
  ).entries()) {
    const path = `docs/proposed-${i}.md`;
    await studio.write(path, `It leaves on ${old} at noon.\n`);
    const { summary } = await studio.call('open_doc', { path });
    await page.goto(String(summary.url));
    await studio.call('propose_edit', {
      path,
      find: old,
      replace: now,
      reason: 'So',
      mode: 'direct',
    });
    await expect(sentence).toHaveText(`It leaves on ${now} at noon.`);
    await page.getByRole('radio', { name: 'Suggesting' }).click();
    await sentence.click();
    await page.keyboard.press('End');
    for (let n = 0; n < ' at noon.'.length; n++) await page.keyboard.press('ArrowLeft');
    for (let n = 0; n < now.length; n++) await page.keyboard.press('Shift+ArrowLeft');
    if (typed) await page.keyboard.type(typed);
    else await page.keyboard.press('Backspace');
    await expect(sentence).toHaveText(`It leaves on ${now}${typed} at noon.`);
    await undo.click();
    await expect(page.locator('.dc-notice')).toContainText('it stays as you left it');
    await expect(sentence).toHaveText(`It leaves on ${now}${typed} at noon.`);
    await page
      .getByRole('button', { name: new RegExp(`^${decide}: `) })
      .first()
      .click();
    await expect(page.locator('.dc-prose :is(ins, del)')).toHaveCount(0);
    await expect
      .poll(async () => (await studio.file(path)).replace(/ +/g, ' '))
      .toBe(`It leaves on ${left} at noon.\n`.replace(/ +/g, ' '));
  }
});

test('undo and redo past Undo Claude leave words whole', async ({ page, studio }) => {
  const sentence = page.locator('.dc-prose p').first();
  for (const [i, [old, now, typed]] of [
    ['Monday', 'Tuesday', 'Friday'],
    ['red', 'blue', 'green'],
    ['Monday', 'Tuesday', ''],
  ].entries()) {
    const path = `docs/past-${i}.md`;
    const said = (word: string) => `We say ${word} in the hall.`;
    await studio.write(path, `${said(old!)}\n`);
    const { summary } = await studio.call('open_doc', { path });
    await page.goto(String(summary.url));
    await studio.call('propose_edit', {
      path,
      find: old!,
      replace: now!,
      reason: 'So',
      mode: 'direct',
    });
    await expect(sentence).toHaveText(said(now!));
    await claudeUndo(page).click();
    await expect(sentence).toHaveText(said(old!));
    await sentence.click();
    await page.keyboard.press('End');
    for (let n = 0; n < ' in the hall.'.length; n++) await page.keyboard.press('ArrowLeft');
    for (let n = 0; n < old!.length; n++) await page.keyboard.press('Shift+ArrowLeft');
    if (typed) await page.keyboard.type(typed);
    else await page.keyboard.press('Backspace');
    await expect(sentence).toHaveText(said(typed!));
    const whole = [old, now, typed].map((word) => said(word!));
    for (const key of ['z', 'z', 'Shift+z', 'Shift+z']) {
      await page.keyboard.press(`ControlOrMeta+${key}`);
      // Long enough for Claude's change to come or go.
      await page.waitForTimeout(400);
      expect(whole).toContain(await sentence.innerText());
    }
    await expect(sentence).toHaveText(said(typed!));
  }
});

test('what the person proposes stays when the same paragraph changes on disk', async ({
  page,
  studio,
}) => {
  await studio.write('docs/costs.md', '# Costs\n\nWe spend 40 euros a month.\n');
  const { summary } = await studio.call('open_doc', { path: 'docs/costs.md' });
  await page.goto(String(summary.url));
  await page.getByRole('radio', { name: 'Suggesting' }).click();
  await page.getByText('We spend').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' The club pays.');
  await expect(page.locator('.dc-prose ins')).toHaveText(' The club pays.');
  await page.waitForTimeout(1000);
  await studio.write('docs/costs.md', '# Costs\n\nWe spend 50 euros a month.\n');
  await expect(page.getByText('We spend 50 euros')).toBeVisible();
  await expect(page.locator('.dc-prose ins')).toHaveText(' The club pays.');
  await page.getByRole('button', { name: 'Accept all' }).click();
  await expect
    .poll(() => studio.file('docs/costs.md'))
    .toBe('# Costs\n\nWe spend 50 euros a month. The club pays.\n');
});

test('a sentence that is being written when the file changes stays whole, or goes whole', async ({
  page,
  studio,
}) => {
  const path = 'docs/both.md';
  await studio.write(path, '# Costs\n\nWe spend 40 euros.\n');
  const { summary } = await studio.call('open_doc', { path });
  await page.goto(String(summary.url));
  await page.getByText('We spend').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' The club');
  await studio.write(path, '# Costs\n\nWe spend 50 euros.\n');
  await expect(page.locator('.dc-prose ins')).toHaveText('We spend 50 euros.');
  await page.keyboard.type(' pays for it.');
  await expect(page.locator('.dc-prose del')).toHaveText(
    'We spend 40 euros. The club pays for it.',
  );
  await page.getByRole('button', { name: 'Accept all' }).click();
  await expect.poll(() => studio.file(path)).toBe('# Costs\n\nWe spend 50 euros.\n');
  await page.keyboard.press('ControlOrMeta+z');
  await page.getByRole('button', { name: 'Reject all' }).click();
  await expect
    .poll(() => studio.file(path))
    .toBe('# Costs\n\nWe spend 40 euros. The club pays for it.\n');
});

test('undo after a restored version brings back the text, the suggestions and what came before', async ({
  page,
  studio,
}) => {
  const path = 'docs/versions.md';
  await studio.write(path, '# Hours\n\nWe close at six.\n');
  const { summary } = await studio.call('open_doc', { path });
  await page.goto(String(summary.url));
  const text = page.locator('.dc-page:not(.dc-history-page) .dc-prose');
  await text.getByText('We close').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' That is early.');
  await page.keyboard.press('Enter');
  await page.keyboard.type('We could stay.');
  await expect.poll(() => studio.file(path)).toContain('We could stay.');
  await studio.call('propose_edit', {
    path,
    find: 'close at six',
    replace: 'close at nine',
    reason: 'Later hours',
    mode: 'suggest',
  });
  await expect(text.locator('ins')).toHaveText('nine');
  await page.waitForTimeout(1000);

  const restore = async (name: RegExp) => {
    if (!(await page.locator('.dc-history').isVisible())) {
      await page.getByRole('button', { name: 'View', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Version history' }).click();
    }
    const list = page.getByRole('region', { name: 'Version history' });
    await list.getByRole('button', { name }).first().click();
    await page.getByRole('button', { name: 'Restore this version' }).click();
    await expect(page.getByRole('button', { name: 'Restore this version' })).toBeHidden();
  };
  await restore(/When the document was opened/);
  await expect(text).not.toContainText('That is early.');
  await expect(text.locator('ins, del')).toHaveCount(0);
  await expect.poll(() => studio.file(path)).toBe('# Hours\n\nWe close at six.\n');

  // Undo from the keyboard: all of it is back, the notice goes, and undo goes on with what came before.
  await text.click();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(text.locator('ins')).toHaveText('nine');
  await expect(text).toContainText('We could stay.');
  await expect(page.getByText('Later hours').first()).toBeAttached();
  await expect(page.locator('.dc-notice')).toBeHidden();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(text).not.toContainText('We could stay.');
  await expect(text).toContainText('That is early.');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(text).toContainText('We could stay.');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(text.locator('ins')).toHaveCount(0);
  await expect.poll(() => studio.file(path)).toBe('# Hours\n\nWe close at six.\n');

  // The version kept before the restore has its suggestions too.
  await restore(/Before restoring a version/);
  await expect(text.locator('ins')).toHaveText('nine');
  await expect(page.getByText('Later hours').first()).toBeAttached();
  await expect.poll(() => studio.file(path)).toContain('We could stay.');
});
