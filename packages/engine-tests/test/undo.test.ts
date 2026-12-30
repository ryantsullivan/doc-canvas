import { describe, expect, it } from 'vitest';
import type * as Y from 'yjs';
import { settleAll } from '@doc-canvas/core';
import { make, type App, type Doc } from './app.js';

// Undo Claude takes back what Claude did, and nothing that the person wrote since.

const direct = { reason: 'r', mode: 'direct' };

/** Lets Claude add `markdown`, the person put words after `at`, and takes Claude's change back. */
async function left(markdown: string, at: string, words: string): Promise<string> {
  const app = await make({ 'a.md': 'Mine.\n' });
  await app.tools.addBlock({ path: 'a.md', kind: 'markdown', markdown, ...direct });
  const doc = await app.open('a.md');
  doc.type(at, words);
  expect(await doc.undoClaude()).toMatchObject({ undone: true });
  await doc.flush();
  return app.read('a.md');
}

describe('what the person wrote in Claude’s words', () => {
  it('stays when those are taken back', async () => {
    const markdown = 'Claude one.\n\nClaude two.\n';
    expect(await left(markdown, 'Claude one.', 'My fix.')).toBe('Mine.\n\nMy fix.\n');
  });

  it('stays with the row, the item and the toggle that it is in', async () => {
    expect(await left('| A | B |\n| - | - |\n| 1 | 2 |\n', '2', 'mine')).toMatch(/\| mine \|/);
    expect(await left('- One\n- Two\n', 'Two', 'mine')).toBe('Mine.\n\n- mine\n');
    const toggle = '<details>\n<summary>More</summary>\n\nInside.\n\n</details>\n';
    expect(await left(toggle, 'Inside.', 'mine')).toMatch(
      /<details>\n<summary><\/summary>\n\nmine\n\n<\/details>/,
    );
  });
});

/** The text of the only paragraph, as a page changes it. */
const textOf = (doc: Doc) => (doc.fragment.get(0) as Y.XmlElement).get(0) as Y.XmlText;

/** A sentence in which Claude has made Monday a Tuesday. */
async function tuesday(): Promise<{ app: App; doc: Doc }> {
  const app = await make({ 'a.md': 'On Monday, they say\n' });
  const change = { path: 'a.md', find: 'Monday', replace: 'Tuesday' };
  await app.tools.proposeEdit({ ...change, ...direct });
  return { app, doc: await app.open('a.md') };
}

describe('a word that Claude changed', () => {
  it.each([
    ['Friday typed over it', 3, 7, 'Friday', 'On Friday, they say'],
    ['the old word typed back', 3, 7, 'Monday', 'On Monday, they say'],
    ['letters typed over', 4, 2, 'xx', 'On Txxsday, they say'],
    ['a letter put in', 5, 0, 'x', 'On Tuxesday, they say'],
    ['the word taken out', 3, 7, '', 'On , they say'],
    ['words put after it', 10, 0, ' at noon', 'On Monday at noon, they say'],
  ])('is undone only whole: %s', async (_what, at, length, words, result) => {
    const { doc } = await tuesday();
    const text = textOf(doc);
    doc.ydoc.transact(() => {
      text.delete(at, length);
      text.insert(at, words);
    });
    const before = doc.markdown();
    const answer = await doc.undoClaude();
    expect(doc.markdown()).toBe(`${result}\n`);
    expect(answer).toMatchObject({ undone: before !== `${result}\n`, remaining: 0 });
  });

  it('stays when the person made it bold, and goes when they commented on it', async () => {
    const bold = await tuesday();
    textOf(bold.doc).format(3, 7, { bold: {} });
    await bold.doc.undoClaude();
    expect(bold.doc.markdown()).toBe('On **Tuesday**, they say\n');
    const noted = await tuesday();
    await noted.app.tools.comment({ path: 'a.md', find: 'Tuesday', body: 'Sure?' });
    await noted.doc.undoClaude();
    expect(noted.doc.markdown()).toBe('On Monday, they say\n');
  });
});

describe('a suggestion', () => {
  it('is taken back with what was typed into it', async () => {
    const app = await make({ 'a.md': 'We need forty cakes.\n' });
    const change = { path: 'a.md', find: 'forty', replace: 'fifty', reason: 'r', mode: 'suggest' };
    await app.tools.proposeEdit(change);
    const doc = await app.open('a.md');
    doc.edit((tr) => {
      const at = doc.find('fifty')[1];
      tr.insert(at, tr.doc.type.schema.text('-five', tr.doc.nodeAt(at - 1)!.marks));
    });
    expect(doc.markdown('accepted')).toBe('We need fifty-five cakes.\n');
    await doc.undoClaude();
    expect(doc.markdown('accepted')).toBe('We need forty cakes.\n');
  });

  it.each([
    ['accept', 'The bridge is old. Repair it.\n'],
    ['reject', 'The bridge is old and bad.\n'],
  ] as const)('is not Claude’s to take back after an %s', async (how, result) => {
    const app = await make({ 'a.md': 'The bridge is old and bad.\n' });
    const change = { path: 'a.md', find: 'old and bad', replace: 'old. Repair it' };
    await app.tools.proposeEdit({ ...change, reason: 'Shorter', mode: 'suggest' });
    const doc = await app.open('a.md');
    expect(doc.meta.get('claudeUndo')).toBe(1);
    doc.edit((tr) => settleAll(tr, how));
    await expect.poll(() => doc.meta.get('claudeUndo')).toBe(0);
    expect((await doc.undoClaude())?.undone).toBeFalsy();
    await doc.flush();
    expect(await app.read('a.md')).toBe(result);
  });
});

it('undoes one call at a time, the last one first', async () => {
  const app = await make({ 'a.md': 'One.\n' });
  for (const markdown of ['Two.', 'Three.'])
    await app.tools.addBlock({ path: 'a.md', kind: 'markdown', markdown, ...direct });
  const doc = await app.open('a.md');
  expect(await doc.undoClaude()).toMatchObject({ undone: true, remaining: 1 });
  expect(doc.markdown()).toBe('One.\n\nTwo.\n');
  expect(await doc.undoClaude()).toMatchObject({ undone: true, remaining: 0 });
  expect(doc.markdown()).toBe('One.\n');
});
