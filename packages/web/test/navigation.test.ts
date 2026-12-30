import { describe, expect, it } from 'vitest';
import { getSchema } from '@tiptap/core';
import { coreExtensions, parseMarkdown } from '@doc-canvas/core';
import { findMatches, matchIndexFrom } from '../src/features/navigation/find/match';
import { headingsOf, indentLevels } from '../src/features/navigation/outline/headings';
import { placeOfHeading, placeOfPart } from '../src/app/useAskedHeading';
import { looksLikeMarkdown } from '../src/features/navigation/clipboard/markdown';
import { relativeDocPath, resolveDocLink } from '../src/features/navigation/paths';
import { fuzzyFilter, fuzzyMatch } from '../src/features/workspace/fuzzy';

const schema = getSchema(coreExtensions());
const doc = (md: string) => schema.nodeFromJSON(parseMarkdown(md).doc);

describe('findMatches', () => {
  const d = doc('# Cat\n\nThe cat, a Cat, concatenate.\n\n```\ncat()\n```\n');
  const texts = (q: string, o = { caseSensitive: false, wholeWord: false }) =>
    findMatches(d, q, o).map((m) => d.textBetween(m.from, m.to));

  it('finds matches in every text block, code included', () => {
    expect(texts('cat')).toHaveLength(5);
  });
  it('respects case and whole-word options', () => {
    expect(texts('cat', { caseSensitive: true, wholeWord: false })).toEqual(['cat', 'cat', 'cat']);
    expect(texts('cat', { caseSensitive: false, wholeWord: true })).toEqual([
      'Cat',
      'cat',
      'Cat',
      'cat',
    ]);
  });
  it('treats the query literally', () => {
    expect(texts('cat()')).toEqual(['cat()']);
    expect(texts('.')).toHaveLength(1);
    expect(texts('')).toEqual([]);
  });
  it('picks the first match at or after a position, wrapping', () => {
    const ms = findMatches(d, 'cat', { caseSensitive: false, wholeWord: false });
    expect(matchIndexFrom(ms, 0)).toBe(0);
    expect(matchIndexFrom(ms, ms[2]!.from)).toBe(2);
    expect(matchIndexFrom(ms, d.content.size)).toBe(0);
    expect(matchIndexFrom([], 3)).toBe(-1);
  });
});

describe('headingsOf', () => {
  it('lists headings with levels, and indents from the shallowest', () => {
    const hs = headingsOf(doc('## A\n\ntext\n\n### B\n\n## C\n\n#\n'));
    expect(hs.map((h) => [h.level, h.text])).toEqual([
      [2, 'A'],
      [3, 'B'],
      [2, 'C'],
    ]);
    expect(indentLevels(hs)).toEqual([0, 1, 0]);
  });
});

describe('placeOfHeading', () => {
  it('finds a heading by its anchor, past the ones that come before it', () => {
    const d = doc('# Plan\n\n<h2>Dates</h2>\n\n> ## Dates\n\n#\n\n## Costs & dates\n');
    const at = (anchor: string) => {
      const pos = placeOfHeading(d, anchor);
      return pos === null ? null : d.nodeAt(pos)?.type.name;
    };
    expect(d.nodeAt(placeOfHeading(d, 'costs--dates')!)?.textContent).toBe('Costs & dates');
    expect(d.nodeAt(placeOfHeading(d, 'dates-1')!)?.textContent).toBe('Dates');
    expect(at('dates')).toBe('rawBlock');
    expect(at('gone')).toBeNull();
  });
  it('goes by the file, which does not have what is only suggested', () => {
    const added = { type: 'suggestionInsert', attrs: { id: 's1', author: 'claude' } };
    const heading = (...content: object[]) => ({ type: 'heading', attrs: { level: 2 }, content });
    const d = schema.nodeFromJSON({
      type: 'doc',
      content: [
        heading({ type: 'text', text: 'Dates', marks: [added] }),
        heading({ type: 'text', text: 'Key ', marks: [added] }, { type: 'text', text: 'Dates' }),
      ],
    });
    expect(d.nodeAt(placeOfHeading(d, 'dates')!)?.textContent).toBe('Key Dates');
    expect(placeOfHeading(d, 'key-dates')).toBeNull();
  });
});

describe('placeOfPart', () => {
  it('finds a block that shows another file by its number', () => {
    const part = (view: string) => `:::embed{src=../a.sheet kind=sheet view="${view}"}\n:::\n`;
    const d = doc(
      `# Plan\n\n![Map](map.png)\n\n${part('One')}\n> ${part('Two').replace('\n', '\n> ')}`,
    );
    const at = (anchor: string) => {
      const pos = placeOfPart(d, anchor);
      return pos === null ? null : d.nodeAt(pos)!;
    };
    expect(at('~0')?.type.name).toBe('image');
    expect(at('~1')?.attrs.view).toBe('One');
    expect(at('~2')?.attrs.view).toBe('Two');
    expect([at('~3'), at('plan'), at('')]).toEqual([null, null, null]);
  });
});

describe('looksLikeMarkdown', () => {
  it.each([
    '# Title',
    '- item\n- item',
    '1. first',
    '> quote',
    '```js\nx\n```',
    '| a | b |\n|---|---|',
    'some **bold** words',
    'a [link](https://x.y)',
    'run `pnpm test`',
  ])('says yes to %j', (t) => expect(looksLikeMarkdown(t)).toBe(true));
  it.each(['Just a sentence.', '2 * 3 = 6', 'email me at a@b.c', '#hashtag', '   '])(
    'says no to %j',
    (t) => expect(looksLikeMarkdown(t)).toBe(false),
  );
});

describe('doc paths', () => {
  it('writes relative links between docs', () => {
    expect(relativeDocPath('docs/plans/a.md', 'docs/specs/b.md')).toBe('../specs/b.md');
    expect(relativeDocPath('a.md', 'docs/b.md')).toBe('docs/b.md');
    expect(relativeDocPath('docs/a.md', 'docs/b.md')).toBe('b.md');
    expect(relativeDocPath('docs/x/a.md', 'top.md')).toBe('../../top.md');
    expect(relativeDocPath('a.md', 'my notes/b c.md')).toBe('my%20notes/b%20c.md');
  });
  it('resolves links to docs and ignores the rest', () => {
    expect(resolveDocLink('docs/plans/a.md', '../specs/b.md')).toBe('docs/specs/b.md');
    expect(resolveDocLink('docs/a.md', './b.md#risks')).toBe('docs/b.md');
    expect(resolveDocLink('docs/a.md', '/README.md')).toBe('README.md');
    expect(resolveDocLink('a.md', 'my%20notes/b%20c.md')).toBe('my notes/b c.md');
    expect(resolveDocLink('a.md', 'https://example.com/x.md')).toBeNull();
    expect(resolveDocLink('a.md', '#top')).toBeNull();
    expect(resolveDocLink('a.md', 'image.png')).toBeNull();
    expect(resolveDocLink('a.md', '../outside.md')).toBeNull();
  });
});

describe('fuzzy', () => {
  it('matches characters in order and prefers word starts', () => {
    expect(fuzzyMatch('prd', 'Product requirements doc')).not.toBeNull();
    expect(fuzzyMatch('xyz', 'Product')).toBeNull();
    const a = fuzzyMatch('pl', 'Plan')!.score;
    const b = fuzzyMatch('pl', 'Simple')!.score;
    expect(a).toBeGreaterThan(b);
  });
  it('matches words in any order and ranks title matches first', () => {
    const docs = [
      { title: 'Upgrade notes', path: 'notes/upgrade.md' },
      { title: 'Q3 plan', path: 'plans/q3.md' },
      { title: 'Roadmap', path: 'plans/roadmap.md' },
    ];
    expect(fuzzyFilter(docs, 'plan q3').map((d) => d.title)).toEqual(['Q3 plan']);
    expect(fuzzyFilter(docs, 'plans')[0]!.title).toBe('Q3 plan');
    expect(fuzzyFilter(docs, 'road plans').map((d) => d.title)).toEqual(['Roadmap']);
    expect(fuzzyFilter(docs, '')).toEqual(docs);
  });
});
