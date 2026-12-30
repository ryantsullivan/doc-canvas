import { describe, expect, test } from 'vitest';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkDirective from 'remark-directive';
import { remarkLinearHtml } from '../src/markdown/linear-html';
import { parseMarkdown } from '../src/markdown/parse';

const plain = unified().use(remarkParse).use(remarkGfm).use(remarkDirective);
const linear = unified().use(remarkParse).use(remarkGfm).use(remarkDirective).use(remarkLinearHtml);

/** A small deterministic generator, so a failing case can be replayed. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const PIECES = [
  '<!--',
  '-->',
  '<!-->',
  '<!--->',
  '--',
  '<?',
  '?>',
  '<!A',
  '<!a b',
  '>',
  '<![CDATA[',
  ']]>',
  '<![CD',
  '<b>',
  '</b>',
  '<a href="x">',
  '<a b="',
  '"',
  "'",
  '<http://a.example>',
  '`',
  '``',
  '*',
  '_',
  '[',
  ']',
  '(',
  ')',
  'a',
  ' ',
  'word ',
  '\n',
  '\n\n',
  '> ',
  '- ',
  '| a | b |\n|---|---|\n',
  ':::note\n',
  '\n:::\n',
  '# ',
  '    ',
  '\\',
];

describe('inline HTML that never closes', { timeout: 30_000 }, () => {
  test('parses to the same tree as micromark on its own', () => {
    const next = rng(7);
    for (let round = 0; round < 3000; round++) {
      let src = '';
      const len = 1 + Math.floor(next() * 40);
      for (let i = 0; i < len; i++) src += PIECES[Math.floor(next() * PIECES.length)];
      expect(linear.parse(src), JSON.stringify(src)).toEqual(plain.parse(src));
    }
  });

  test.each([
    ['comments', (n: number) => 'a <!-- '.repeat(n)],
    [
      'comments and backticks in a directive',
      (n: number) => ':::foo\n' + '`a` <!-- ` '.repeat(n) + '\n:::\n',
    ],
    ['instructions', (n: number) => 'a <? '.repeat(n)],
    ['declarations', (n: number) => 'a <!A '.repeat(n)],
    ['CDATA', (n: number) => 'a <![CDATA[ '.repeat(n)],
    ['comments over many lines', (n: number) => 'a <!-- b <!-- c\n'.repeat(n / 2)],
  ])('%s take no longer than the same text without them', (_name, make) => {
    const time = (src: string) => {
      const t = performance.now();
      parseMarkdown(src);
      return performance.now() - t;
    };
    time(make(500));
    // Micromark alone takes seconds here, and sixteen times longer for each doubling.
    const src = make(4000);
    const html = time(src);
    const text = time(src.replaceAll('<', 'x'));
    expect(html).toBeLessThan(text * 4 + 300);
  });

  test('a comment that does close later in the paragraph is still a comment', () => {
    const tree = linear.parse('a <!-- b <!-- c --> d') as {
      children: { children: { type: string; value: string }[] }[];
    };
    expect(tree.children[0]!.children.map((c) => [c.type, c.value])).toEqual([
      ['text', 'a '],
      ['html', '<!-- b <!-- c -->'],
      ['text', ' d'],
    ]);
  });

  test('an opener in the next paragraph still looks for its own closer', () => {
    const src = 'a <!-- b\n\nc <!-- d -->';
    expect(linear.parse(src)).toEqual(plain.parse(src));
    const tree = linear.parse(src) as { children: { children: { type: string }[] }[] };
    expect(tree.children[1]!.children.map((c) => c.type)).toContain('html');
  });
});
