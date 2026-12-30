import { describe, expect, it } from 'vitest';
import { docSchema, suggestReplace } from '@doc-canvas/core';
import { App, make } from './app.js';

// Formulas, footnote markers, line breaks and raw parts are in a text, but are no text themselves. A
// suggestion, a comment, a link and bold are on them as on the words around them.

const TEXT = 'The area is known.\n\nLast.\n';
const NEW = 'The area is $a^2$, or ![a square](a.svg) as drawn.';

async function start(text = TEXT) {
  const app = await make({ 'a.md': text });
  const doc = await app.open('a.md');
  const marked = (name: string) => {
    const found: string[] = [];
    doc.pm().descendants((node) => {
      if (!node.isInline || !node.marks.some((mark) => mark.type.name === name)) return;
      found.push(node.isText ? node.text! : node.type.name);
    });
    return found;
  };
  return { app, doc, marked };
}

describe('a suggestion with a formula and a picture in a sentence', () => {
  const propose = { path: 'a.md', find: 'The area is known.', replace: NEW, reason: 'Say it' };

  it.each<[action: 'accept' | 'reject', after: string]>([
    ['accept', `${NEW}\n\nLast.\n`],
    ['reject', TEXT],
  ])('is not in the file until it is decided: %s', async (action, after) => {
    const { app, doc, marked } = await start();
    await app.tools.proposeEdit(propose);
    await doc.flush();
    expect(marked('suggestionInsert')).toEqual(expect.arrayContaining(['inlineMath', 'rawInline']));
    expect(await app.read('a.md')).toBe(TEXT);
    expect(doc.markdown('accepted')).toBe(`${NEW}\n\nLast.\n`);
    await app.tools.settle({ path: 'a.md', action });
    await doc.flush();
    expect(await app.read('a.md')).toBe(after);
  });

  it('is there again in the next session', async () => {
    const { app } = await start();
    await app.tools.proposeEdit(propose);
    await app.sync();
    await app.stop();
    const next = await App.start(app.root);
    const doc = await next.open('a.md');
    expect(await next.read('a.md')).toBe(TEXT);
    expect(doc.markdown()).toBe(TEXT);
    expect(doc.markdown('accepted')).toBe(`${NEW}\n\nLast.\n`);
  });

  it('can take a formula away', async () => {
    const text = 'So $x$ holds.\n';
    const { app, doc, marked } = await start(text);
    await app.tools.proposeEdit({
      path: 'a.md',
      blockId: doc.block('paragraph'),
      replace: 'So holds.',
      reason: 'Less',
    });
    await doc.flush();
    expect(marked('suggestionDelete')).toContain('inlineMath');
    expect(await app.read('a.md')).toBe(text);
    await app.tools.settle({ path: 'a.md', action: 'accept' });
    expect(await app.markdown('a.md')).toBe('So holds.\n');
  });

  it('can come from a page', async () => {
    const { app, doc } = await start();
    const [, at] = doc.find('Last.');
    const { nodes } = docSchema();
    const by = {
      id: 's_1',
      author: { kind: 'person' as const, name: 'Dana' },
      reason: '',
      createdAt: '2026-12-28T10:00:00Z',
    };
    doc.edit((tr) => suggestReplace(tr, at, at, [nodes.inlineMath!.create({ latex: 'y' })], by));
    await doc.flush();
    expect(await app.read('a.md')).toBe(TEXT);
    await app.tools.settle({ path: 'a.md', action: 'accept' });
    expect(await app.markdown('a.md')).toBe('The area is known.\n\nLast.$y$\n');
  });
});

describe('a formula, a picture and a line break', () => {
  it('keep their links and bold when something else changes', async () => {
    const text =
      '**So $x$ holds**, see [the ![sketch](a.svg) here](https://site.example).\n\nLast.\n';
    const { app, doc } = await start(text);
    doc.type('Last', ' one');
    await doc.flush();
    expect(await app.read('a.md')).toBe(text.replace('Last', 'Last one'));
    await app.tools.proposeEdit({ path: 'a.md', find: 'holds', replace: 'is true', reason: 'r' });
    await app.tools.settle({ path: 'a.md', action: 'accept' });
    expect(await app.markdown('a.md')).toBe(
      text.replace('Last', 'Last one').replace('holds', 'is true'),
    );
  });

  it('are found in a quote, and have the comment on the words around them', async () => {
    const { app, marked } = await start('We say $x$ holds, for $5 or ![a](a.svg) more[^1].\n');
    const wrong = app.tools.comment({ path: 'a.md', find: 'say $y$ holds', body: 'Why?' });
    await expect(wrong).rejects.toThrow('is not in the doc');
    await app.tools.comment({ path: 'a.md', find: 'say $x$ holds', body: 'Why?' });
    await app.sync();
    expect(marked('comment')).toEqual(['say ', 'inlineMath', ' holds']);
    const edit = { find: 'or ![a](a.svg) more', replace: 'or ![a](a.svg) less', reason: 'r' };
    await app.tools.proposeEdit({ path: 'a.md', ...edit });
    expect(marked('suggestionInsert')).toEqual(['less']);
  });
});

describe('plain words for words with a format', () => {
  it.each([
    ['in bold', 'A **very big** cat.\n', 'very big', 'rather big', 'A **rather big** cat.\n'],
    [
      'with a link',
      'See [the plan](p.md).\n',
      'See the plan',
      'Read the new plan',
      'Read [the new plan](p.md).\n',
    ],
    ['in code', 'Run `make all` now.\n', 'make all', 'make most', 'Run `make most` now.\n'],
    ['after bold', 'A **big** cat.\n', 'big cat', 'big old cat', 'A **big** old cat.\n'],
    ['that Claude quotes as bold', 'A **big** cat.\n', '**big** cat', 'big cat', 'A big cat.\n'],
    ['that Claude writes in bold', 'A *big* cat.\n', 'big', '**big**', 'A **big** cat.\n'],
  ])('%s', async (_what, before, find, replace, after) => {
    const { app } = await start(before);
    await app.tools.proposeEdit({ path: 'a.md', find, replace, reason: 'r', mode: 'suggest' });
    expect(await app.markdown('a.md')).toBe(before);
    expect(await app.markdown('a.md', 'accepted')).toBe(after);
  });
});
