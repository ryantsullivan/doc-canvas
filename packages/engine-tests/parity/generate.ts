/// <reference lib="es2024.string" />
/** Markdown files and edited documents to compare on, the same ones for the same seed. */
import type { PMNode } from '@doc-canvas/core';

export type Random = () => number;

/** mulberry32: small, and the same everywhere. */
export function random(seed: number): Random {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const pick = <T>(r: Random, from: readonly T[]): T => from[Math.floor(r() * from.length)]!;
export const upTo = (r: Random, n: number) => Math.floor(r() * (n + 1));
const times = <T>(n: number, make: () => T): T[] => Array.from({ length: n }, make);

const WORDS = [
  'alpha', 'beta', 'gamma', 'delta', 'plan', 'review', 'the', 'a', 'of', 'to', 'snake_case_name',
  'AT&T', '10:30', 'note:this', 'C++', 'a*b', '2.', '50%', '$5', '#tag', 'x < y', 'café', '日本語', 'नमस्ते', '😀',
  'naïve', '“quoted”', '…', '—', 'e.g.', 'foo_bar', '&amp;', '&copy;', '\\*', 'R&D', '[x]', '(y)', '!',
  'a|b', '~', '`', '1)', '+', '-', '=', '\u00a0', 'www.site.example', 'me@site.example',
  'https://site.example/a_b?c=d&e=f', 'http://site.example/(x)', 'mailto:me@site.example', '@name',
]; // prettier-ignore

const words = (r: Random, n = 6) => times(1 + upTo(r, n), () => pick(r, WORDS)).join(' ');

function inline(r: Random, depth = 2): string {
  const inner = () => (depth > 0 ? inline(r, depth - 1) : words(r, 2));
  const one = (): string =>
    pick(r, [
      () => words(r),
      () => words(r),
      () => `**${inner()}**`,
      () => `*${inner()}*`,
      () => `_${inner()}_`,
      () => `__${inner()}__`,
      () => `***${inner()}***`,
      () => `~~${inner()}~~`,
      () => `~${inner()}~`,
      () => `\`${words(r, 2)}\``,
      () => `\`\` ${words(r, 1)} \` \`\``,
      () => `[${inner()}](https://site.example/${pick(r, ['a', 'a b', 'a(b)', '%20', 'é'])})`,
      () => `[${inner()}](<a b> "${words(r, 1)}")`,
      () => `[${inner()}][ref]`,
      () => '[ref]',
      () => '[ref][]',
      () => '![alt](img.png)',
      () => '![alt *text*](img.png "Title")',
      () => '![alt][ref]',
      () => '<img src="img.png" alt="A &amp; b" width="320">',
      () => `$${pick(r, ['x^2', 'a_b', '\\frac{1}{2}', ' x '])}$`,
      () => '$$x$$',
      () => '[^1]',
      () => '[^note]',
      () => `<mark>${inner()}</mark>`,
      () => '<br>',
      () => '<br/>',
      () => '<kbd>Ctrl</kbd>',
      () => '<!-- comment -->',
      () => '<https://site.example>',
      () => '<me@site.example>',
      () => ':name[label]{key=value}',
      () => ':name{.class #id}',
      () => ':smile:',
      () => '  \nnext',
      () => '\\\nnext',
      () => '\nnext',
      () => '&nbsp;',
      () => '&#x41;&#0;',
      () => `**${words(r, 1)}**${words(r, 1)}`,
      () => `${words(r, 1)}*${words(r, 1)}*`,
    ])();
  return times(1 + upTo(r, 3), one).join(pick(r, [' ', ' ', '']));
}

const oneLine = (r: Random) => inline(r).replace(/\s*\n/g, ' ');

function indent(text: string, first: string, rest: string): string {
  return text
    .split('\n')
    .map((l, i) => (i === 0 ? first + l : l ? rest + l : l))
    .join('\n');
}

function blocks(r: Random, depth = 2, max = 4): string {
  return times(1 + upTo(r, max), () => block(r, depth)).join(
    pick(r, ['\n\n', '\n\n', '\n\n', '\n', '\n\n\n']),
  );
}

function block(r: Random, depth: number): string {
  const inner = (max = 2) => (depth > 0 ? blocks(r, depth - 1, max) : inline(r));
  const item = (marker: string) =>
    indent(inner(pick(r, [0, 0, 1])), marker, ' '.repeat(marker.length));
  const cells = (n: number) => `| ${times(n, () => oneLine(r)).join(' | ')} |`;
  return pick(r, [
    () => inline(r),
    () => inline(r),
    () => inline(r),
    () => `${'#'.repeat(1 + upTo(r, 5))} ${oneLine(r)}`,
    () => `${oneLine(r)}\n${pick(r, ['===', '---', '-', '='])}`,
    () => pick(r, ['---', '***', '_ _ _', '- - -']),
    () => indent(inner(), '> ', pick(r, ['> ', '> ', '', '>'])),
    () => indent(inner(), `> [!${pick(r, ['NOTE', 'tip', 'WARNING', 'OTHER'])}]\n> `, '> '),
    () => times(1 + upTo(r, 3), () => item(pick(r, ['- ', '- ', '* ', '+ ', '-   ']))).join('\n'),
    () => times(1 + upTo(r, 3), (() => item('- ')) as () => string).join('\n\n'),
    () => times(1 + upTo(r, 3), () => item(pick(r, ['1. ', '2. ', '3) ', '10. ']))).join('\n'),
    () => times(1 + upTo(r, 3), () => item(pick(r, ['- [ ] ', '- [x] ', '- ']))).join('\n'),
    () =>
      `${pick(r, ['```', '~~~', '````'])}${pick(r, ['', 'js', 'js title="x y"', 'math', 'csv'])}\n${words(r)}\n\n  ${words(r)}\n${pick(r, ['```', '~~~', '````'])}`,
    () => `    ${words(r)}\n    ${words(r)}`,
    () => `$$\n${pick(r, ['x^2', 'a\nb', '\\sum_i $ x'])}\n$$`,
    () => {
      const n = 1 + upTo(r, 2);
      const rule = times(n, () => pick(r, ['---', ':--', '--:', ':-:', '-'])).join(' | ');
      return [cells(n), `| ${rule} |`, ...times(upTo(r, 3), () => cells(n + upTo(r, 1)))].join('\n');
    },
    () => `<div>\n${words(r)}\n</div>`,
    () => `<details${pick(r, ['', ' open'])}>\n<summary>${words(r, 2)}</summary>\n\n${inner()}\n\n</details>`,
    () => `<details><summary>${words(r, 1)}</summary>\n${words(r)}\n</details>`,
    () => '<!-- a comment -->',
    () => `<img ${pick(r, ['src="a&amp;b.png"', 'src="a.png"', 'src=""', 'src="a&b.png"'])} ${pick(r, ['alt="&quot;A&quot;"', 'title="T"', 'src="c.png"', 'height="9"'])}  width="${pick(r, ['80', '1200', '08', '50%'])}"${pick(r, ['', ' /', '/'])}>`,
    () => `[ref]: https://site.example/x "${words(r, 1)}"`,
    () => `[^${pick(r, ['1', 'note'])}]: ${indent(inner(1), '', '    ')}`,
    () => `:::diagram{id=${pick(r, ['flow', '"a b"', 'x&amp;y'])}}\n![${words(r, 2)}](a.svg)\n:::`,
    () => `:::chart{type=line x="${words(r, 1).replace(/"/g, '')}" y=v${pick(r, ['', ' subtitle="Days, all" highlight="a | b"', ' notes="a: One | b: Two" lines="20%: Goal"', ' zones="bad below 2: Too few | a to b: Test"', ' other=1'])}}\n\`\`\`csv\na,b\n1,2\n\`\`\`\n:::`,
    () => `:::embed{src=page.html height=${pick(r, ['200', '360', 'x'])}}\n:::`,
    () =>
      `:::embed{src="${pick(r, ['../costs.sheet', 'a b.deck', ''])}" kind=${pick(r, ['sheet', 'deck', '""'])} view="${words(r, 1).replace(/"/g, '')}!A1:B2"${pick(r, ['', ' title="Costs"', ' other=1'])}}\n${pick(r, ['', '```html\n<p>x</p>\n```\n'])}:::`,
    () => `:::${pick(r, ['other', 'chart', 'tabs'])}[${oneLine(r)}]\n${inner()}\n:::`,
    () => `::::outer\n${inner()}\n:::inner\n${inner(1)}\n:::\n::::`,
    () => `::leaf[${words(r, 1)}]{a=b}`,
  ])(); // prettier-ignore
}

const SOUP = [
  ' ', ' ', ' ', '\n', '\n', '\n\n', 'a', 'b', 'c1', '*', '**', '_', '__', '~', '~~', '`', '``', '```',
  '[', ']', '(', ')', '!', '<', '>', '&', '&amp;', ';', ':', '::', ':::', '{', '}', '#', '##', '-', '- ',
  '+', '1.', '1. ', '=', '|', '|-|', '$', '$$', '\\', '"', "'", '\t', '    ', '  \n', '.', ',', '/', '@',
  'x@y.zz', 'www.a.b', 'http://a.b', '<!--', '-->', '<a>', '</a>', '<br>', '[^1]', '[^1]: ', '[a]: b',
  '[a]', '[x] ', '[ ] ', '> ', '---', '😀', 'é', '\u00a0', '“', '{a=b}', '{#i .c}', 'n[l]',
]; // prettier-ignore

const soup = (r: Random) => times(1 + upTo(r, 24), () => pick(r, SOUP)).join('');

function mutate(r: Random, text: string): string {
  let out = text;
  for (let n = 1 + upTo(r, 3); n > 0; n--) {
    const at = upTo(r, out.length);
    const to = Math.min(out.length, at + upTo(r, 12));
    out = pick(r, [
      () => out.slice(0, at) + out.slice(to),
      () => out.slice(0, at) + pick(r, SOUP) + out.slice(at),
      () => out.slice(0, at) + pick(r, SOUP) + out.slice(to),
    ])();
  }
  // Half an emoji is not text that a file can hold.
  return out.toWellFormed();
}

/** One Markdown file. */
export function markdown(r: Random, fixtures: readonly string[]): string {
  const front = r() < 0.1 ? '---\ntitle: A plan\n---\n\n' : '';
  const text = pick(r, [
    () => blocks(r, 2, 6),
    () => blocks(r, 1, 3),
    () => soup(r),
    () => mutate(r, blocks(r)),
    () => mutate(r, pick(r, fixtures)),
  ])();
  const end = pick(r, ['\n', '\n', '\n', '', '\n\n']);
  return front + text + end;
}

/** The file with lines that git writes for conflicts, not always well formed. */
export function withConflicts(r: Random, text: string): string {
  const lines = text.split('\n');
  const insert = (line: string) => lines.splice(upTo(r, lines.length), 0, line);
  for (let n = upTo(r, 3); n > 0; n--) {
    const at = upTo(r, lines.length);
    const some = () => lines.slice(upTo(r, lines.length)).slice(0, upTo(r, 3));
    const base = r() < 0.3 ? ['||||||| 1a2b3c', ...some()] : [];
    const theirs = ['=======', ...some(), '>>>>>>> origin/main'];
    lines.splice(at, 0, '<<<<<<< HEAD', ...some(), ...base, ...theirs);
  }
  for (let n = upTo(r, 2) - 1; n > 0; n--)
    insert(
      pick(r, ['<<<<<<< x', '=======', '>>>>>>>', '|||||||', '<<<<<<<<', '```', '~~~~', ' ```']),
    );
  return lines.join(r() < 0.2 ? '\r\n' : '\n');
}

/* ---- edits ---- */

/** Every node of a document that has children, itself included. */
function parents(node: PMNode): PMNode[] {
  return node.content?.length ? [node, ...node.content.flatMap(parents)] : [];
}

export const MARKS = [
  { type: 'bold' },
  { type: 'italic' },
  { type: 'strike' },
  { type: 'code' },
  { type: 'highlight' },
  { type: 'link', attrs: { href: 'https://site.example/a', title: null } },
  { type: 'link', attrs: { href: 'a b', title: 'A "title"' } },
  { type: 'suggestionInsert', attrs: { id: 's1' } },
  { type: 'suggestionDelete', attrs: { id: 's2' } },
  { type: 'comment', attrs: { id: 'c1' } },
];

const isInline = (node: PMNode) =>
  ['text', 'hardBreak', 'footnoteRef', 'inlineMath', 'rawInline'].includes(node.type);

/** `doc` after a few edits, which can leave it in shapes that no file reads as. */
export function edited(r: Random, doc: PMNode): PMNode {
  const out = structuredClone(doc);
  for (let n = upTo(r, 6); n > 0; n--) {
    const all = parents(out);
    if (!all.length) break;
    const parent = pick(r, all);
    const content = parent.content!;
    const at = upTo(r, content.length - 1);
    const node = content[at]!;
    const mark = () => {
      const added = structuredClone(pick(r, MARKS));
      return [...(node.marks ?? []).filter((m) => m.type !== added.type), added];
    };
    if (node.type === 'text') {
      const text = node.text!;
      const from = upTo(r, text.length);
      pick(r, [
        () => (node.text = (text.slice(0, from) + pick(r, [...SOUP, ...WORDS]) + text.slice(from)).toWellFormed()),
        () => (node.text = pick(r, [words(r), soup(r)])),
        () => (node.marks = mark()),
        () => (node.marks = mark()),
        () => delete node.marks,
        () => {
          const [head, tail] = [text.slice(0, from), text.slice(from)].map((t) => t.toWellFormed());
          if (!head || !tail) return;
          content.splice(at, 1, { ...node, text: head }, { ...node, text: tail, marks: mark() });
        },
        () => content.splice(at + 1, 0, { type: 'hardBreak' }),
        () => content.splice(at, 1),
      ])(); // prettier-ignore
    } else if (isInline(node)) {
      pick(r, [() => content.splice(at, 1), () => (node.marks = mark())])();
    } else {
      const other = upTo(r, content.length - 1);
      pick(r, [
        () => content.splice(at, 1),
        () => content.splice(other, 0, structuredClone(node)),
        () => ([content[at], content[other]] = [content[other]!, node]),
        () => (node.attrs = { ...node.attrs, suggestion: { id: 's3', kind: pick(r, ['insert', 'delete']) } }),
        () => node.content && (node.content = []),
        () => node.attrs && 'spread' in node.attrs && (node.attrs.spread = !node.attrs.spread),
        () => node.attrs && 'start' in node.attrs && (node.attrs.start = pick(r, [0, 1, 7, 99])),
      ])(); // prettier-ignore
    }
  }
  return out;
}
