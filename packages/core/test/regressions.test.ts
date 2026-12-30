import { describe, expect, it } from 'vitest';
import {
  docSchema,
  parseMarkdown,
  serializeMarkdown,
  type PMMark,
  type PMNode,
} from '../src/index.js';

const rt = (src: string) => {
  const p = parseMarkdown(src);
  return serializeMarkdown(p.doc, { frontmatter: p.frontmatter });
};
const stable = (src: string) => {
  const once = rt(src);
  expect(rt(once)).toBe(once);
  return once;
};
const valid = (src: string) => docSchema().nodeFromJSON(parseMarkdown(src).doc).check();

describe('round-trip regressions', () => {
  it('keeps the link around an image (badges in a README)', () => {
    const src =
      '[![CI](https://x.example/badge.svg)](https://x.example/actions) [![npm](https://n.example/b.svg)](https://n.example)\n\nText [![a](b.png)](c) more.\n';
    expect(rt(src)).toBe(src);
    valid(src);
    // Marks are written in the canonical order, link outermost.
    expect(stable('**[![a](b.png)](c)**\n')).toBe('[**![a](b.png)**](c)\n');
  });

  it('keeps a link around a reference image, and link text beside an image editable', () => {
    const src = '[![CI][badge]](https://ci.example)\n\n[badge]: https://ci.example/b.svg\n';
    expect(rt(src)).toBe(src);
    const mixed = '[![logo](l.png) Read the guide](docs/setup.md)\n';
    expect(rt(mixed)).toBe(mixed);
    const para = parseMarkdown(mixed).doc.content![0]!;
    expect(para.content!.find((n) => n.type === 'text')?.text).toBe(' Read the guide');
  });

  it('keeps a multi-line linked image in a quote without doubling the prefix', () => {
    const src = '> [![a](b.png)\n> docs](c)\n';
    expect(rt(rt(src))).toBe(rt(src));
    expect(rt(src)).not.toContain('> >');
  });

  it('keeps a bold inline image bold', () => {
    expect(rt('A **![x](y.png)** b.\n')).toBe('A **![x](y.png)** b.\n');
  });

  it('keeps raw HTML inside a quote without doubling the prefix', () => {
    expect(rt('> <div>\n> hi\n> </div>\n')).toBe('> <div>\n> hi\n> </div>\n');
  });

  it('keeps raw HTML inside a list item without adding indent', () => {
    const src = '- item\n\n  <div>\n  hi\n  </div>\n';
    expect(rt(src)).toBe(src);
  });

  it('leaves alert syntax inside a code fence alone', () => {
    const src = '```md\n> [!NOTE]\n>\n> text\n```\n';
    expect(rt(src)).toBe(src);
  });

  it('writes nested callouts and multi-paragraph callouts', () => {
    expect(rt('> [!WARNING]\n> One.\n>\n> Two.\n')).toBe('> [!WARNING]\n> One.\n>\n> Two.\n');
    expect(stable('- item\n\n  > [!TIP]\n  > Inside a list.\n')).toBe(
      '- item\n\n  > [!TIP]\n  > Inside a list.\n',
    );
  });

  it('accepts linked and bold inline code', () => {
    expect(() => valid('See [`code`](http://x) and **`bold`**.')).not.toThrow();
    expect(rt('See [`code`](http://x) and **`bold`**.\n')).toBe(
      'See [`code`](http://x) and **`bold`**.\n',
    );
  });

  it('keeps a list item that starts with an image or code', () => {
    expect(stable('- ![alt](img.png)\n- b\n')).toBe('- ![alt](img.png)\n- b\n');
    expect(stable('- ```js\n  x\n  ```\n- b\n')).toBe('- ```js\n  x\n  ```\n- b\n');
  });

  it('keeps frontmatter-like text inside a one-block toggle', () => {
    const out = rt('<details><summary>S</summary>\n---\nfoo\n---\n</details>\n');
    expect(out).toContain('foo');
  });

  it('keeps a text directive with a label exactly as written', () => {
    expect(rt('See :abbr[**x**]{title="y"} here.\n')).toBe('See :abbr[**x**]{title="y"} here.\n');
    expect(rt('a :b[x\\*] c\n')).toBe('a :b[x\\*] c\n');
  });

  it('keeps ordered task lists and mixed lists', () => {
    expect(rt('1. [ ] a\n2. [x] b\n')).toBe('1. [ ] a\n2. [x] b\n');
    expect(rt('- [ ] a\n- b\n')).toBe('- [ ] a\n- b\n');
  });

  it('keeps a directive with content or attributes the block does not model', () => {
    const src = ':::chart{type=line width=5}\nCaption here.\n\n```csv\na,b\n```\n:::\n';
    expect(rt(src)).toBe(src);
  });

  it('keeps a summary with markup exactly as written', () => {
    const src = '<details>\n<summary><b>Why</b> &nbsp;</summary>\n\nBody.\n\n</details>\n';
    expect(rt(src)).toBe(src);
  });
});

const p = (content: PMNode[]): PMNode => ({ type: 'paragraph', content });
const t = (text: string, marks?: PMNode['marks']): PMNode => ({
  type: 'text',
  text,
  ...(marks ? { marks } : {}),
});
const ins = [{ type: 'suggestionInsert', attrs: { id: 's' } }];
const doc = (content: PMNode[]): PMNode => ({ type: 'doc', content });
const cell = (type: string, content: PMNode[]): PMNode => ({ type, content: [p(content)] });

describe('serializer regressions', () => {
  it('writes a line break in a table cell as <br>', () => {
    const d = doc([
      {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [cell('tableHeader', [t('a'), { type: 'hardBreak' }, t('b')])],
          },
          { type: 'tableRow', content: [cell('tableCell', [t('x')])] },
        ],
      },
    ]);
    const out = serializeMarkdown(d);
    expect(out).toContain('a<br>b');
    expect(serializeMarkdown(parseMarkdown(out).doc)).toBe(out);
  });

  it('drops a hard break at the end of a paragraph', () => {
    expect(serializeMarkdown(doc([p([t('a'), { type: 'hardBreak' }])]))).toBe('a\n');
  });

  it('keeps a proposed insertion in a toggle summary out of the file', () => {
    const d = doc([
      {
        type: 'details',
        content: [
          { type: 'detailsSummary', content: [t('Old'), t(' NEW', ins)] },
          { type: 'detailsContent', content: [p([t('Body')])] },
        ],
      },
    ]);
    expect(serializeMarkdown(d)).toContain('<summary>Old</summary>');
  });

  it('leaves out a table row that is only a proposed insertion', () => {
    const d = doc([
      {
        type: 'table',
        content: [
          { type: 'tableRow', content: [cell('tableHeader', [t('h')])] },
          { type: 'tableRow', content: [cell('tableCell', [t('new', ins)])] },
        ],
      },
    ]);
    expect(serializeMarkdown(d)).toBe('| h |\n| - |\n');
  });
});

describe('math nodes are schema only', () => {
  it('keeps the names, attribute and HTML of the Tiptap math extension', () => {
    const schema = docSchema();
    const block = schema.nodes.blockMath!.create({ latex: 'e^{i\\pi} + 1 = 0' });
    const inline = schema.nodes.inlineMath!.create({ latex: 'x^2' });
    expect(block.type.spec.atom).toBe(true);
    expect(inline.isInline).toBe(true);
    expect(block.type.spec.toDOM!(block)).toEqual([
      'div',
      { 'data-latex': 'e^{i\\pi} + 1 = 0', 'data-type': 'block-math' },
    ]);
    expect(inline.type.spec.toDOM!(inline)).toEqual([
      'span',
      { 'data-latex': 'x^2', 'data-type': 'inline-math' },
    ]);
  });

  it('never loads KaTeX, so a doc without math stays light', async () => {
    const { readdir, readFile } = await import('node:fs/promises');
    const src = new URL('../src/', import.meta.url);
    const files = (await readdir(src, { recursive: true })).filter((f) => f.endsWith('.ts'));
    for (const f of files) {
      const text = await readFile(new URL(f, src), 'utf8');
      expect(text, f).not.toMatch(/from ['"](katex|@tiptap\/extension-mathematics)/);
    }
  });
});

it('leaves out the spaces at the end of a line, as while someone types', () => {
  const bold = [{ type: 'bold' }];
  const text = (words: string, marks?: { type: string }[]) => ({
    type: 'text',
    text: words,
    ...(marks && { marks }),
  });
  const write = (...content: PMNode[]) =>
    serializeMarkdown({ type: 'doc', content: [{ type: 'paragraph', content }] });
  expect(write(text('Some words '))).toBe('Some words\n');
  expect(write(text('Some '), text('bold ', bold))).toBe('Some **bold**\n');
  expect(write(text('Some'), text(' ', bold))).toBe('Some\n');
});

it('keeps bold and links on what is in a sentence but is no text', () => {
  const source =
    '**So $x$ holds** and *[^n] too*, ~~with <kbd>K</kbd>~~.\n\n[^n]: A note.\n\n**One<br>two** [$y$](a.md)\n';
  const { doc } = parseMarkdown(source);
  const first = doc.content![0]!.content!;
  expect(first.map((node) => node.type === 'text' || node.marks?.[0]?.type)).not.toContain(
    undefined,
  );
  expect(serializeMarkdown(doc)).toBe(source.replace('<br>', '\\\n'));
});

it('keeps bold words that start with a link one run', () => {
  const link = { type: 'link', attrs: { href: 'https://site.example' } };
  const bold = { type: 'bold' };
  const text = (words: string, ...marks: PMMark[]) => ({ type: 'text', text: words, marks });
  const write = (...content: PMNode[]) =>
    serializeMarkdown({ type: 'doc', content: [{ type: 'paragraph', content }] });
  expect(write(text('Hello', link, bold), text(' wide world', bold))).toBe(
    '**[Hello](https://site.example) wide world**\n',
  );
  expect(write(text('Hello', link, bold), text(' wide world', link))).toBe(
    '[**Hello** wide world](https://site.example)\n',
  );
});
