import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { findAnchor, indexText, parseMarkdown, type CommentThread } from '@doc-canvas/core';
import { foldReview, parseReview, renderExport } from '../src/index.js';

const fixture = readFileSync(
  join(import.meta.dirname, '../../core/test/fixtures/basics.md'),
  'utf8',
);
const { doc, frontmatter } = parseMarkdown(fixture);
const existing: CommentThread = {
  id: 'c_0000000001abcdef',
  status: 'open',
  anchor: { quote: 'Callouts render in GitHub.', prefix: '', suffix: '' },
  comments: [
    {
      id: 'c_0000000001abcdef',
      threadId: 'c_0000000001abcdef',
      author: { kind: 'person', name: 'Ana' },
      body: 'Do they render in the canvas too?',
      createdAt: '2026-12-19T10:00:00.000Z',
      anchor: { quote: 'Callouts render in GitHub.', prefix: '', suffix: '' },
      status: 'open',
    },
  ],
};
const rendered = renderExport({
  doc,
  frontmatter,
  path: 'docs/expense.md',
  threads: [existing],
  exportId: 'e2e',
  exportedAt: '2026-12-20T00:00:00.000Z',
});
const dir = mkdtempSync(join(tmpdir(), 'dc-export-'));
const file = join(dir, 'expense.html');
writeFileSync(file, rendered.html);
const url = pathToFileURL(file).href;

const notes = parseMarkdown('Text with a note.[^1]\n\nThe last paragraph.\n\n[^1]: The note.\n');
const notesFile = join(dir, 'notes.html');
writeFileSync(
  notesFile,
  renderExport({
    doc: notes.doc,
    frontmatter: notes.frontmatter,
    path: 'docs/notes.md',
    threads: [],
    exportId: 'e2e-notes',
    exportedAt: '2026-12-20T00:00:00.000Z',
  }).html,
);
const notesUrl = pathToFileURL(notesFile).href;

const listNote = parseMarkdown('Text.[^1]\n\n[^1]: Intro\n\n    - item\n');
const listNoteFile = join(dir, 'list-note.html');
writeFileSync(
  listNoteFile,
  renderExport({
    doc: listNote.doc,
    frontmatter: listNote.frontmatter,
    path: 'docs/list-note.md',
    threads: [],
    exportId: 'e2e-list-note',
    exportedAt: '2026-12-20T00:00:00.000Z',
  }).html,
);
const listNoteUrl = pathToFileURL(listNoteFile).href;

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const imageDoc = parseMarkdown('The paragraph.\n\n![Plan](plan.png)\n\nAfter.\n');
const imageFile = join(dir, 'image-edge.html');
writeFileSync(
  imageFile,
  renderExport({
    doc: imageDoc.doc,
    frontmatter: imageDoc.frontmatter,
    path: 'docs/image.md',
    threads: [],
    readAsset: (p) => (p === 'docs/plan.png' ? PNG : null),
    exportId: 'e2e-image',
    exportedAt: '2026-12-20T00:00:00.000Z',
  }).html,
);
const imageUrl = pathToFileURL(imageFile).href;

// A suggested list item and a comment whose text was since removed.
const suggested = parseMarkdown('- one\n- two\n\nStill here.\n');
suggested.doc.content![0]!.content![1]!.attrs = {
  ...suggested.doc.content![0]!.content![1]!.attrs,
  suggestion: { id: 's_1', kind: 'insert', author: 'Claude' },
};
const goneThread: CommentThread = {
  ...existing,
  anchor: { quote: 'Old sentence.', prefix: '', suffix: '' },
  comments: [
    { ...existing.comments[0]!, anchor: { quote: 'Old sentence.', prefix: '', suffix: '' } },
  ],
};
const pointAnchor = { quote: '', prefix: 'Still ', suffix: 'here.' };
const pointThread: CommentThread = {
  ...existing,
  id: 't_point',
  anchor: pointAnchor,
  comments: [{ ...existing.comments[0]!, id: 'c_point', threadId: 't_point', anchor: pointAnchor }],
};
const suggestedFile = join(dir, 'suggested.html');
writeFileSync(
  suggestedFile,
  renderExport({
    doc: suggested.doc,
    frontmatter: suggested.frontmatter,
    path: 'docs/suggested.md',
    threads: [goneThread, pointThread],
    exportId: 'e2e-suggested',
    exportedAt: '2026-12-20T00:00:00.000Z',
  }).html,
);
const suggestedUrl = pathToFileURL(suggestedFile).href;

// A page embedded in the doc, which the copy shows as a notice.
const embedDoc = parseMarkdown('Before.\n\nAfter.\n');
embedDoc.doc.content!.splice(1, 0, {
  type: 'embed',
  attrs: { src: '', html: '<p>hi</p>', height: 200, title: 'Demo' },
});
const embedFile = join(dir, 'embed.html');
writeFileSync(
  embedFile,
  renderExport({
    doc: embedDoc.doc,
    frontmatter: embedDoc.frontmatter,
    path: 'docs/embed.md',
    threads: [],
    exportId: 'e2e-embed',
    exportedAt: '2026-12-20T00:00:00.000Z',
  }).html,
);
const embedUrl = pathToFileURL(embedFile).href;

async function open(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.goto(url);
  return errors;
}

/** Selects `phrase` inside the element matching `selector`, as a reader would with the mouse. */
async function select(page: Page, selector: string, phrase: string) {
  await page.evaluate(
    ([sel, text]) => {
      const root = document.querySelector(sel)!;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const nodes: Text[] = [];
      let all = '';
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        nodes.push(n as Text);
        all += (n as Text).data;
      }
      const start = all.indexOf(text);
      const end = start + text.length;
      const range = document.createRange();
      let pos = 0;
      for (const n of nodes) {
        const len = n.data.length;
        if (start >= pos && start <= pos + len) range.setStart(n, start - pos);
        if (end >= pos && end <= pos + len) {
          range.setEnd(n, end - pos);
          break;
        }
        pos += len;
      }
      // Selecting with the mouse takes the focus out of any field the reader was typing in.
      (document.activeElement as HTMLElement | null)?.blur();
      const sel_ = window.getSelection()!;
      sel_.removeAllRanges();
      sel_.addRange(range);
    },
    [selector, phrase] as const,
  );
}

test('every text block in the page maps onto the exported text', async ({ page }) => {
  const errors = await open(page);
  const mismatches = await page.evaluate(() => {
    const data = JSON.parse(document.getElementById('dc:data')!.textContent!);
    const bad: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>('.dc-doc [data-o]')) {
      if (el.hasAttribute('data-block-atom')) continue;
      let text = '';
      const visit = (node: Node) => {
        for (let c = node.firstChild; c; c = c.nextSibling) {
          if (c.nodeType === 3) text += (c as Text).data;
          else if (c instanceof HTMLElement) {
            if (c.hasAttribute('data-ui')) continue;
            if (c.hasAttribute('data-atom')) text += '\uFFFC';
            else visit(c);
          }
        }
      };
      visit(el);
      const o = Number(el.dataset.o);
      if (data.text.slice(o, o + text.length) !== text) bad.push(`${o}: ${text}`);
    }
    return bad;
  });
  expect(mismatches).toEqual([]);
  expect(errors).toEqual([]);
});

test('a reviewer comments, replies, resolves and downloads a review that folds back', async ({
  page,
}) => {
  const errors = await open(page);
  await expect(page.locator('.dc-thread')).toHaveCount(1);
  await expect(page.locator('mark.dc-comment')).toHaveText('Callouts render in GitHub.');

  await page.getByLabel('Your name').fill('Sam');
  await select(page, '.dc-doc', 'nested italic inside');
  await expect(page.getByRole('button', { name: 'Comment on selection' })).toBeEnabled();
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  await page.getByLabel('Your comment').fill('@Claude can this be shorter?');
  await page.keyboard.press('Control+Enter');
  await expect(page.getByRole('status')).toHaveText('Comment added.');
  await expect(page.locator('.dc-thread')).toHaveCount(2);
  await expect(page.locator('mark.dc-comment[data-thread^="c_"]').nth(0)).toBeVisible();

  // Reply to the existing thread with the keyboard only, then resolve it.
  const card = page.locator('.dc-thread', { hasText: 'Do they render' });
  await card.getByRole('textbox').fill('Yes, they do.');
  await card.getByRole('button', { name: 'Reply' }).click();
  await expect(page.locator('.dc-thread', { hasText: 'Yes, they do.' })).toHaveCount(1);
  await page
    .locator('.dc-thread', { hasText: 'Yes, they do.' })
    .getByRole('button', { name: 'Resolve' })
    .click();
  await expect(page.getByText('Resolved (1)')).toBeVisible();

  // A reload keeps the reviewer's work.
  await page.reload();
  await expect(page.locator('.dc-thread')).toHaveCount(2);
  await expect(page.getByLabel('Your name')).toHaveValue('Sam');

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download review' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('expense.review.json');
  const review = parseReview(readFileSync((await download.path())!, 'utf8'));
  expect(review.reviewer).toBe('Sam');
  expect(review.comments).toHaveLength(2);

  const folded = foldReview([existing], review, 'docs/expense.md');
  expect(folded.added).toHaveLength(2);
  expect(folded.statusChanged).toEqual([existing.id]);
  const fresh = folded.threads.find((t) => t.id !== existing.id)!;
  expect(fresh.anchor.quote).toBe('nested italic inside');
  expect(fresh.comments[0]!.toClaude).toBe(true);
  const { text } = indexText(doc);
  const at = findAnchor(text, fresh.anchor)!;
  expect(text.slice(at.from, at.to)).toBe('nested italic inside');
  expect(folded.threads.find((t) => t.id === existing.id)!.comments.map((c) => c.body)).toEqual([
    'Do they render in the canvas too?',
    'Yes, they do.',
  ]);
  expect(errors).toEqual([]);
});

test('a selection across blocks and inline atoms anchors on the exact text', async ({ page }) => {
  await open(page);
  await page.getByLabel('Your name').fill('Sam');
  await select(page, '.dc-doc', 'footnote.1 And inline');
  await page.keyboard.press('Control+Alt+M');
  await expect(page.locator('.dc-composer blockquote')).toHaveText('footnote. And inline');
  await page.getByLabel('Your comment').fill('Check the note.');
  await page.getByRole('button', { name: 'Save comment' }).click();
  const stored = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('doc-canvas-review:e2e')!),
  );
  expect(stored.comments[0].anchor.quote).toBe('footnote.\uFFFC And inline');
});

test('a selection from the text into the notes is refused calmly', async ({ page }) => {
  const errors = await open(page);
  await page.getByLabel('Your name').fill('Sam');
  await page.evaluate(() => {
    const find = (root: Element, text: string) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const at = (n as Text).data.indexOf(text);
        if (at >= 0) return [n, at] as const;
      }
      throw new Error(text);
    };
    const doc = document.querySelector('.dc-doc')!;
    const [a, ao] = find(doc, 'Text with a footnote');
    const [b, bo] = find(document.querySelector('.dc-footnotes')!, 'The note');
    const range = document.createRange();
    range.setStart(a, ao);
    range.setEnd(b, bo + 3);
    (document.activeElement as HTMLElement | null)?.blur();
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
  });
  await page.keyboard.press('Control+Alt+M');
  await expect(page.getByRole('status')).toHaveText(
    'Comment on the text, or on one note, at a time.',
  );
  await expect(page.locator('.dc-composer')).toHaveCount(0);
  // Within one note, a comment anchors on the note's own text.
  await select(page, '.dc-footnotes', 'The note.');
  await page.keyboard.press('Control+Alt+M');
  await expect(page.locator('.dc-composer blockquote')).toHaveText('The note.');
  expect(errors).toEqual([]);
});

test('a selection between two paragraphs that would take in a note is refused', async ({
  page,
}) => {
  const errors = await open(page);
  await page.getByLabel('Your name').fill('Sam');
  await page.evaluate(() => {
    const find = (text: string) => {
      const walker = document.createTreeWalker(
        document.querySelector('.dc-doc')!,
        NodeFilter.SHOW_TEXT,
      );
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if ((n as Element).parentElement?.closest('.dc-footnotes')) continue;
        const at = (n as Text).data.indexOf(text);
        if (at >= 0) return [n, at] as const;
      }
      throw new Error(text);
    };
    document.querySelector('details')!.open = true;
    // The note's definition sits between these two blocks in the source, so the range would hold it.
    const [a, ao] = find('And inline');
    const [b, bo] = find('Hidden');
    const range = document.createRange();
    range.setStart(a, ao);
    range.setEnd(b, bo + 6);
    (document.activeElement as HTMLElement | null)?.blur();
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
  });
  await page.keyboard.press('Control+Alt+M');
  await expect(page.getByRole('status')).toHaveText(
    'Comment on the text, or on one note, at a time.',
  );
  await expect(page.locator('.dc-composer')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('leaving with only an unsaved resolve asks first', async ({ page }) => {
  await open(page);
  await page.getByLabel('Your name').fill('Sam');
  await page
    .locator('.dc-thread', { hasText: 'Do they render' })
    .getByRole('button', { name: 'Resolve' })
    .click();
  await expect(page.getByText('Resolved (1)')).toBeVisible();
  // The page's own handler is asked directly: whether the browser then shows its dialog depends
  // on timing it keeps to itself, which made a real close flaky.
  const asks = await page.evaluate(() => {
    const ev = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(ev);
    return ev.defaultPrevented;
  });
  expect(asks).toBe(true);
});

test('half-written comments and replies survive the rail being redrawn', async ({ page }) => {
  const errors = await open(page);
  await page.getByLabel('Your name').fill('Sam');
  const card = page.locator('.dc-thread', { hasText: 'Do they render' });
  await card.getByRole('textbox').fill('Half a reply');
  await select(page, '.dc-doc', 'nested italic inside');
  await page.keyboard.press('Control+Alt+M');
  await expect(card.getByRole('textbox')).toHaveValue('Half a reply');
  await page.getByLabel('Your comment').fill('Half a comment');
  await card.getByRole('button', { name: 'Resolve' }).click();
  await expect(page.getByLabel('Your comment')).toHaveValue('Half a comment');
  await expect(page.getByText('Resolved (1)')).toBeVisible();
  await expect(
    page.locator('.dc-thread', { hasText: 'Do they render' }).getByRole('textbox'),
  ).toHaveValue('Half a reply');
  await page.getByRole('button', { name: 'Save comment' }).click();
  await expect(page.getByRole('status')).toHaveText('Comment added.');
  // A sent comment leaves no draft behind for the next one.
  await select(page, '.dc-doc', 'Text with a footnote');
  await page.keyboard.press('Control+Alt+M');
  await expect(page.getByLabel('Your comment')).toHaveValue('');
  expect(errors).toEqual([]);
});

test('printing hides the review tools and shows the whole doc', async ({ page }) => {
  await open(page);
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.dc-bar')).toBeHidden();
  await expect(page.locator('.dc-rail')).toBeHidden();
  await expect(page.locator('.dc-doc h1')).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  await expect(page.getByText('Hidden')).toBeVisible();
  // Comments can be printed on request.
  await page.emulateMedia({ media: 'screen' });
  await page.getByLabel('Print comments').check();
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.dc-rail')).toBeVisible();
  await expect(page.locator('.dc-rail textarea').first()).toBeHidden();
  const pdf = await page.pdf();
  expect(pdf.byteLength).toBeGreaterThan(10_000);
});

test('the page has no accessibility violations, light or dark', async ({ page }) => {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await open(page);
    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze();
    expect(
      results.violations.map(
        (v) =>
          `${colorScheme} ${v.id}: ${v.nodes.map((n) => n.target.join(' ') + ' ' + n.failureSummary).join(' | ')}`,
      ),
    ).toEqual([]);
  }
});

test('resolving or reopening a comment changes its highlight, also after a reload', async ({
  page,
}) => {
  const errors = await open(page);
  const mark = page.locator('mark.dc-comment', { hasText: 'Callouts render in GitHub.' });
  await expect(mark).not.toHaveClass(/dc-resolved/);
  await page.getByLabel('Your name').fill('Sam');
  await page
    .locator('.dc-thread', { hasText: 'Do they render' })
    .getByRole('button', { name: 'Resolve' })
    .click();
  await expect(mark).toHaveClass(/dc-resolved/);
  await page.reload();
  await expect(mark).toHaveClass(/dc-resolved/);
  await page.getByText('Resolved (1)').click();
  await page
    .locator('.dc-thread', { hasText: 'Do they render' })
    .getByRole('button', { name: 'Reopen' })
    .click();
  await expect(mark).not.toHaveClass(/dc-resolved/);
  expect(errors).toEqual([]);
});

test('a comment on an image highlights the image and follows its status', async ({ page }) => {
  const md = 'Before.\n\n![Plan](missing.png)\n\nAfter.\n';
  const parsed = parseMarkdown(md);
  const onImage: CommentThread = {
    ...existing,
    id: 'c_0000000002abcdef',
    anchor: { quote: '\uFFFC', prefix: '', suffix: '' },
    comments: [
      { ...existing.comments[0]!, id: 'c_0000000002abcdef', threadId: 'c_0000000002abcdef' },
    ],
  };
  const r = renderExport({
    doc: parsed.doc,
    frontmatter: parsed.frontmatter,
    path: 'docs/image.md',
    threads: [onImage],
    exportId: 'e2e-image',
    exportedAt: '2026-12-20T00:00:00.000Z',
  });
  const f = join(dir, 'image.html');
  writeFileSync(f, r.html);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(pathToFileURL(f).href);
  const figure = page.locator('figure.dc-figure');
  await expect(figure).toHaveClass(/dc-comment-block/);
  await expect(figure).toHaveAttribute('data-thread', onImage.id);
  const card = page.locator('.dc-thread');
  await card.hover();
  await expect(figure).toHaveClass(/dc-active/);
  await page.getByLabel('Your name').fill('Sam');
  await card.getByRole('button', { name: 'Resolve' }).click();
  await expect(figure).toHaveClass(/dc-resolved/);
  expect(errors).toEqual([]);
});

test('a triple-click on the last paragraph before the notes can be commented on', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(notesUrl);
  await page.getByLabel('Your name').fill('Sam');
  await page.locator('.dc-doc p', { hasText: 'The last paragraph.' }).click({ clickCount: 3 });
  // The browser ends this selection at the start of the notes, which takes in none of them.
  const ends = await page.evaluate(() => {
    const r = window.getSelection()!.getRangeAt(0);
    const e = r.endContainer;
    return (e.nodeType === 1 ? (e as Element) : e.parentElement!).closest('.dc-footnotes') !== null;
  });
  expect(ends).toBe(true);
  await page.keyboard.press('Control+Alt+M');
  await expect(page.locator('.dc-composer blockquote')).toHaveText('The last paragraph.');
  await page.getByLabel('Your comment').fill('Shorter.');
  await page.getByRole('button', { name: 'Save comment' }).click();
  const stored = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('doc-canvas-review:e2e-notes')!),
  );
  expect(stored.comments[0].anchor.quote).toBe('The last paragraph.');
  // A selection that goes on into a note's text is still refused.
  await page.evaluate(() => {
    const p = [...document.querySelectorAll('.dc-doc p')].find((e) =>
      e.textContent!.includes('The last paragraph.'),
    )!;
    const walker = document.createTreeWalker(
      document.querySelector('.dc-footnotes')!,
      NodeFilter.SHOW_TEXT,
    );
    let n = walker.nextNode();
    while (n && !(n as Text).data.includes('The note')) n = walker.nextNode();
    const range = document.createRange();
    range.setStart(p.firstChild!, 0);
    range.setEnd(n!, (n as Text).data.indexOf('The note') + 3);
    (document.activeElement as HTMLElement | null)?.blur();
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
  });
  await page.keyboard.press('Control+Alt+M');
  await expect(page.getByRole('status')).toHaveText(
    'Comment on the text, or on one note, at a time.',
  );
  expect(errors).toEqual([]);
});

test('Ctrl+Alt+M or AltGr typed in a field keeps its character', async ({ page }) => {
  const errors = await open(page);
  await page.getByLabel('Your name').fill('Sam');
  await select(page, '.dc-doc', 'nested italic inside');
  await page.keyboard.press('Control+Alt+M');
  const area = page.getByLabel('Your comment');
  await area.fill('Size in ');
  // AltGr+M types µ on many layouts, and some systems report AltGr as Ctrl+Alt.
  const kept = await area.evaluate((el) => {
    const ev = new KeyboardEvent('keydown', {
      key: 'µ',
      code: 'KeyM',
      ctrlKey: true,
      altKey: true,
      bubbles: true,
      cancelable: true,
    });
    el.dispatchEvent(ev);
    return !ev.defaultPrevented;
  });
  expect(kept).toBe(true);
  await area.press('Control+Alt+M');
  await expect(area).toBeFocused();
  await expect(area).toHaveValue('Size in ');
  await expect(page.locator('.dc-composer')).toHaveCount(1);
  // On the page itself, AltGr is not taken for the shortcut either.
  await select(page, '.dc-doc', 'Text with a footnote');
  const passed = await page.evaluate(() => {
    const ev = new KeyboardEvent('keydown', {
      key: 'µ',
      code: 'KeyM',
      ctrlKey: true,
      altKey: true,
      modifierAltGraph: true,
      bubbles: true,
      cancelable: true,
    } as KeyboardEventInit);
    document.body.dispatchEvent(ev);
    return !ev.defaultPrevented;
  });
  expect(passed).toBe(true);
  await expect(page.locator('.dc-composer blockquote')).toHaveText('nested italic inside');
  expect(errors).toEqual([]);
});

test('a selection inside one note may run into a list in that note', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(listNoteUrl);
  await expect(page.locator('.dc-footnotes li li')).toHaveText('item');
  await page.getByLabel('Your name').fill('Sam');
  await select(page, '.dc-footnotes', 'Intro\nitem');
  await page.keyboard.press('Control+Alt+M');
  await expect(page.locator('.dc-composer')).toHaveCount(1);
  await expect(page.locator('.dc-composer blockquote')).toContainText('Intro');
  await expect(page.locator('.dc-composer blockquote')).toContainText('item');
  expect(errors).toEqual([]);
});

test('a selection that only touches the edge of an image leaves the image out', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(imageUrl);
  await page.getByLabel('Your name').fill('Sam');
  await page.locator('.dc-doc p', { hasText: 'The paragraph.' }).click({ clickCount: 3 });
  await page.keyboard.press('Control+Alt+M');
  await expect(page.locator('.dc-composer blockquote')).toHaveText('The paragraph.');
  await page.keyboard.press('Escape');
  // The same selection, ending at the very start of the image as a triple-click can.
  await page.evaluate(() => {
    const p = [...document.querySelectorAll('.dc-doc p')].find((e) =>
      e.textContent!.includes('The paragraph.'),
    )!;
    const figure = document.querySelector('.dc-doc figure')!;
    const r = document.createRange();
    r.setStart(p.firstChild!, 0);
    r.setEnd(figure, 0);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
  });
  await page.keyboard.press('Control+Alt+M');
  await expect(page.locator('.dc-composer blockquote')).toHaveText('The paragraph.');
  await page.getByLabel('Your comment').fill('Fine.');
  await page.getByRole('button', { name: 'Save comment' }).click();
  const stored = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('doc-canvas-review:e2e-image')!),
  );
  expect(stored.comments[0].anchor.quote).toBe('The paragraph.');
  await expect(page.locator('.dc-doc figure')).not.toHaveClass(/dc-mark|dc-active/);
  // A selection that starts after the image takes in none of it either.
  await page.evaluate(() => {
    const figure = document.querySelector('.dc-doc figure')!;
    const after = [...document.querySelectorAll('.dc-doc p')].find((e) =>
      e.textContent!.includes('After.'),
    )!;
    const r = document.createRange();
    r.setStart(figure, figure.childNodes.length);
    r.setEnd(after.firstChild!, 6);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
  });
  await page.keyboard.press('Control+Alt+M');
  await expect(page.locator('.dc-composer blockquote')).toHaveText('After.');
  expect(errors).toEqual([]);
});

test('a suggested list item and a comment on removed text read correctly', async ({ page }) => {
  await page.goto(suggestedUrl);
  await expect(page.locator('.dc-doc ul > li')).toHaveCount(2);
  const card = page.locator('.dc-thread:not([data-thread="t_point"])');
  await expect(
    card.getByText('The text this was about is no longer in the document.'),
  ).toBeVisible();
  // A comment on a point in the text that is still there is not called lost.
  const point = page.locator('.dc-thread[data-thread="t_point"]');
  await expect(point.locator('.dc-point')).toHaveText('A point in the text');
  await expect(point.locator('.dc-gone')).toHaveCount(0);
  await expect(card.locator('del.dc-old-quote')).toHaveText('Old sentence.');
  await expect(card.locator('blockquote')).toHaveCount(0);
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
    .analyze();
  expect(results.violations.map((v) => v.id)).toEqual([]);
});

test('headings named like the page’s own parts leave comments working', async ({ page }) => {
  const named = parseMarkdown('## DC data\n\n## DC threads\n\n## DC new body\n\nSome text.\n');
  const thread: CommentThread = {
    ...existing,
    anchor: { quote: 'Some text.', prefix: '', suffix: '' },
    comments: [
      { ...existing.comments[0]!, anchor: { quote: 'Some text.', prefix: '', suffix: '' } },
    ],
  };
  const namedFile = join(dir, 'named-headings.html');
  writeFileSync(
    namedFile,
    renderExport({
      doc: named.doc,
      frontmatter: named.frontmatter,
      path: 'docs/named.md',
      threads: [thread],
      exportId: 'e2e-named',
      exportedAt: '2026-12-20T00:00:00.000Z',
    }).html,
  );
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(pathToFileURL(namedFile).href);
  await expect(page.locator('.dc-thread')).toHaveCount(1);
  await expect(page.locator('mark.dc-comment')).toHaveText('Some text.');
  // A heading named like the new comment box does not take its focus.
  await page.getByLabel('Your name').fill('Sam');
  await select(page, '.dc-doc', 'DC new body');
  await page.keyboard.press('Control+Alt+M');
  await expect(page.locator('textarea[aria-label="Your comment"]')).toBeFocused();
  expect(errors).toEqual([]);
});

test('acting on another comment leaves focus there while a new comment is open', async ({
  page,
}) => {
  const errors = await open(page);
  await page.getByLabel('Your name').fill('Sam');
  await select(page, '.dc-doc', 'nested italic inside');
  await page.keyboard.press('Control+Alt+M');
  await expect(page.getByLabel('Your comment')).toBeFocused();
  const card = page.locator('.dc-thread', { hasText: 'Do they render' });
  await card.getByRole('textbox').fill('A reply');
  await card.getByRole('button', { name: 'Reply' }).click();
  await expect(page.getByRole('status')).toHaveText('Reply added.');
  await page.waitForTimeout(50);
  await expect(page.locator('.dc-thread', { hasText: 'Do they render' })).toBeFocused();
  await page
    .locator('.dc-thread', { hasText: 'Do they render' })
    .getByRole('button', { name: 'Resolve' })
    .click();
  await expect(page.getByText('Resolved (1)')).toBeVisible();
  await page.waitForTimeout(50);
  await expect(page.getByLabel('Your comment')).not.toBeFocused();
  expect(errors).toEqual([]);
});

test('selecting the notice of an embedded page comments on the page', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(embedUrl);
  await select(page, '.dc-doc .dc-embed', 'An embedded page');
  await page.keyboard.press('Control+Alt+M');
  await expect(page.locator('.dc-composer')).toHaveCount(1);
  await page.getByLabel('Your name').fill('Sam');
  await page.getByLabel('Your comment').fill('About the demo.');
  await page.getByRole('button', { name: 'Save comment' }).click();
  const stored = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('doc-canvas-review:e2e-embed')!),
  );
  expect(stored.comments[0].anchor.quote).toBe('\uFFFC');
  await expect(page.locator('.dc-doc .dc-embed')).toHaveClass(/dc-comment-block|dc-mark/);
  expect(errors).toEqual([]);
});

// A page for print: marks, a suggestion and a table far wider than the page.
const printDoc = {
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: 'Marked', marks: [{ type: 'highlight' }] },
        { type: 'text', text: ' and ' },
        {
          type: 'text',
          text: 'added',
          marks: [{ type: 'suggestionInsert', attrs: { id: 's_p', author: 'Claude' } }],
        },
      ],
    },
    {
      type: 'table',
      content: [0, 1].map((r) => ({
        type: 'tableRow',
        content: Array.from({ length: 8 }, (_, c) => ({
          type: r === 0 ? 'tableHeader' : 'tableCell',
          content: [
            {
              type: 'paragraph',
              content: [{ type: 'text', text: `Column${c}`.repeat(6) }],
            },
          ],
        })),
      })),
    },
  ],
};
const printFile = join(dir, 'print.html');
writeFileSync(
  printFile,
  renderExport({
    doc: printDoc,
    path: 'docs/print.md',
    threads: [],
    exportId: 'e2e-print',
    exportedAt: '2026-12-20T00:00:00.000Z',
  }).html,
);
const printUrl = pathToFileURL(printFile).href;

test('a dark screen prints with the light colours', async ({ page }) => {
  await page.goto(printUrl);
  const colours = () =>
    page.evaluate(() => {
      const css = (sel: string) => getComputedStyle(document.querySelector(sel)!);
      return {
        mark: css('.dc-hl').backgroundColor,
        ins: css('.dc-ins').backgroundColor,
        insText: css('.dc-ins').color,
      };
    });
  await page.emulateMedia({ media: 'print', colorScheme: 'light' });
  const light = await colours();
  await page.emulateMedia({ media: 'screen', colorScheme: 'dark' });
  expect((await colours()).mark).not.toBe(light.mark);
  // A chart keeps the light page that it was drawn for.
  const paper = await page.evaluate(() => {
    const figure = document.querySelector('.dc-doc')!.appendChild(document.createElement('figure'));
    figure.className = 'dc-figure dc-chart';
    return getComputedStyle(figure.appendChild(new Image())).backgroundColor;
  });
  expect(paper).toBe('rgb(255, 255, 255)');
  await page.emulateMedia({ media: 'print', colorScheme: 'dark' });
  expect(await colours()).toEqual(light);
});

test('a wide table fits the printed page', async ({ page }) => {
  await page.setViewportSize({ width: 700, height: 900 });
  await page.goto(printUrl);
  await page.emulateMedia({ media: 'print' });
  const over = await page.evaluate(() => {
    const doc = document.querySelector('.dc-doc')!.getBoundingClientRect();
    return [...document.querySelectorAll('.dc-doc table, .dc-doc th, .dc-doc td')]
      .map((e) => e.getBoundingClientRect().right - doc.right)
      .filter((d) => d > 1).length;
  });
  expect(over).toBe(0);
});

test('a browser that keeps nothing says so after every change', async ({ page }) => {
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => {
      throw new Error('Storage is off.');
    };
  });
  await page.goto(url);
  await page.getByLabel('Your name').fill('Sam');
  await select(page, '.dc-doc', 'nested italic inside');
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  await page.getByLabel('Your comment').fill('A note.');
  await page.getByRole('button', { name: 'Save comment' }).click();
  await expect(page.getByRole('status')).toContainText('Comment added.');
  await expect(page.getByRole('status')).toContainText('not keeping your comments');
});

test('without scripts the review controls stay hidden', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto(url);
  await expect(page.getByRole('button', { name: 'Download review' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Comment on selection' })).toBeHidden();
  await context.close();
});

test('a comment on a diagram part names the part and marks the diagram', async ({ page }) => {
  const anchor = {
    quote: '',
    prefix: '',
    suffix: '',
    part: { diagram: 'flow', name: 'db', text: 'Database' },
  };
  const partThread: CommentThread = {
    ...existing,
    id: 'c_part',
    anchor,
    comments: [{ ...existing.comments[0]!, id: 'c_part', threadId: 'c_part', anchor }],
  };
  const partFile = join(dir, 'part.html');
  writeFileSync(
    partFile,
    renderExport({
      doc,
      frontmatter,
      path: 'docs/expense.md',
      threads: [partThread],
      exportId: 'e2e-part',
      exportedAt: '2026-12-20T00:00:00.000Z',
    }).html,
  );
  await page.goto(pathToFileURL(partFile).href);
  const card = page.locator('.dc-thread[data-thread="c_part"]');
  await expect(card.locator('.dc-part')).toHaveText('On the diagram: Database');
  await expect(card.locator('.dc-gone')).toHaveCount(0);
  const figure = page.locator('.dc-doc figure.dc-diagram');
  await expect(figure).toHaveClass(/dc-comment-block/);
  await card.hover();
  await expect(figure).toHaveClass(/dc-active/);
});

test('the page holds a reviewer to the limits the import reads', async ({ page }) => {
  const long = parseMarkdown(`${'word '.repeat(5000)}end.\n\nShort one.\n`);
  const file = join(dir, 'long.html');
  writeFileSync(
    file,
    renderExport({
      doc: long.doc,
      path: 'docs/long.md',
      exportId: 'e2e-long',
      exportedAt: '2026-12-20T00:00:00.000Z',
    }).html,
  );
  await page.goto(pathToFileURL(file).href);
  await page.getByLabel('Your name').fill('Sam');
  // A selection longer than the import takes is refused calmly.
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    const p = document.querySelector('.dc-doc p')!;
    const r = document.createRange();
    r.selectNodeContents(p);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(r);
  });
  await page.keyboard.press('Control+Alt+M');
  await expect(page.getByRole('status')).toContainText('too long to comment on');
  await expect(page.locator('.dc-composer')).toHaveCount(0);
  // A comment box takes no more than the import reads.
  await select(page, '.dc-doc', 'Short one.');
  await page.keyboard.press('Control+Alt+M');
  await expect(page.getByLabel('Your comment')).toHaveAttribute('maxlength', '20000');
});

test('a resolve undone in the same copy is sent as a reopen', async ({ page }) => {
  await open(page);
  await page.getByLabel('Your name').fill('Sam');
  await page
    .locator('.dc-thread', { hasText: 'Do they render' })
    .getByRole('button', { name: 'Resolve' })
    .click();
  // The resolved list opens on the thread just resolved.
  await expect(page.getByText('Resolved (1)')).toBeVisible();
  await page
    .locator('.dc-thread', { hasText: 'Do they render' })
    .getByRole('button', { name: 'Reopen' })
    .click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download review' }).click(),
  ]);
  const review = parseReview(readFileSync((await download.path())!, 'utf8'));
  expect(review.statusChanges).toMatchObject([{ threadId: existing.id, status: 'open' }]);
});

test('a reply that was typed and not added is not left out of the file', async ({ page }) => {
  await page.goto(url);
  const reply = page.getByRole('textbox', { name: /Reply/ }).first();
  await reply.fill('Yes, they do.');
  let downloads = 0;
  page.on('download', () => downloads++);
  await page.getByRole('button', { name: /Download/ }).click();
  await expect(page.getByText('This comment is not added yet.')).toBeVisible();
  await expect(reply).toBeFocused();
  await expect(reply).toHaveValue('Yes, they do.');
  expect(downloads).toBe(0);
});

test('a task’s own list stands below it', async ({ page }) => {
  const tasks = parseMarkdown('- [ ] Book the van\n  - [x] Pay the deposit\n');
  const tasksFile = join(dir, 'tasks.html');
  writeFileSync(
    tasksFile,
    renderExport({
      doc: tasks.doc,
      frontmatter: tasks.frontmatter,
      path: 'docs/tasks.md',
      threads: [],
      exportId: 'e2e-tasks',
      exportedAt: '2026-12-20T00:00:00.000Z',
    }).html,
  );
  await page.goto(pathToFileURL(tasksFile).href);
  const task = (await page.getByText('Book the van').boundingBox())!;
  const own = (await page.getByText('Pay the deposit').boundingBox())!;
  expect(own.y).toBeGreaterThanOrEqual(task.y + task.height - 1);
  expect(own.x).toBeGreaterThan(task.x + 10);
  expect(own.x).toBeLessThan(task.x + 60);
  // Each box is on the line of its words.
  for (const [i, words] of [task, own].entries()) {
    const box = (await page.locator('.dc-task > input').nth(i).boundingBox())!;
    expect(Math.abs(box.y + box.height / 2 - (words.y + 14))).toBeLessThan(5);
    expect(box.x + box.width).toBeLessThanOrEqual(words.x);
  }
});
