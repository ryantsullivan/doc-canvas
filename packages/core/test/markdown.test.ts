import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { docSchema, parseMarkdown, serializeMarkdown, type PMNode } from '../src/index.js';

const dir = join(import.meta.dirname, 'fixtures');
const read = (name: string) => readFileSync(join(dir, name), 'utf8');
const roundTrip = (src: string) => {
  const p = parseMarkdown(src);
  return serializeMarkdown(p.doc, { frontmatter: p.frontmatter });
};

describe('Markdown round trip', () => {
  it('writes a canonical document back byte for byte', () => {
    const src = read('basics.md');
    expect(roundTrip(src)).toBe(src);
  });

  for (const name of readdirSync(dir).filter((f) => f.endsWith('.md'))) {
    it(`is stable after one normalisation: ${name}`, () => {
      const once = roundTrip(read(name));
      expect(roundTrip(once)).toBe(once);
    });

    it(`produces a document the schema accepts: ${name}`, () => {
      const { doc } = parseMarkdown(read(name));
      expect(() => docSchema().nodeFromJSON(doc).check()).not.toThrow();
    });
  }

  it('keeps Markdown it does not model exactly as written', () => {
    const out = roundTrip(read('messy.md'));
    for (const kept of [
      '<div align="center">\n  <img src="logo.png" width="80">\n</div>',
      '[link ref][ref]',
      '![inline img](a.png)',
      '[ref]: https://example.com',
      ':::unknown{a=1}\nKeep me.\n:::',
      '::leaf[label]{x=y}',
      '<kbd>Ctrl</kbd>',
    ]) {
      expect(out).toContain(kept);
    }
  });

  it('keeps the frontmatter untouched', () => {
    const p = parseMarkdown('---\ntitle: "A: b"\nlist: [1, 2]\n---\n\nBody\n');
    expect(p.frontmatter).toBe('title: "A: b"\nlist: [1, 2]');
    expect(roundTrip('---\ntitle: "A: b"\nlist: [1, 2]\n---\n\nBody\n')).toBe(
      '---\ntitle: "A: b"\nlist: [1, 2]\n---\n\nBody\n',
    );
  });

  it('does not escape colons in prose', () => {
    expect(roundTrip('Meet at 10:30, note:this.\n')).toBe('Meet at 10:30, note:this.\n');
  });

  it('reads GitHub alerts as callouts and writes them back the same way', () => {
    const src = '> [!TIP]\n> Use the slash menu.\n';
    const { doc } = parseMarkdown(src);
    expect(doc.content?.[0]).toMatchObject({ type: 'callout', attrs: { kind: 'tip' } });
    expect(roundTrip(src)).toBe(src);
  });

  it('reads <details> spread over several blocks as one toggle', () => {
    const { doc } = parseMarkdown('<details>\n<summary>Why</summary>\n\nBecause.\n\n</details>\n');
    expect(doc.content?.[0]?.type).toBe('details');
    expect(doc.content).toHaveLength(1);
  });

  it('gives an empty file an empty paragraph, and writes it back empty', () => {
    const { doc } = parseMarkdown('');
    expect(doc).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] });
    expect(serializeMarkdown(doc)).toBe('');
  });

  it('normalises CRLF line endings', () => {
    expect(roundTrip('# A\r\n\r\nB\r\n')).toBe('# A\n\nB\n');
  });
});

describe('suggestions on disk', () => {
  const ins = { type: 'suggestionInsert', attrs: { id: 's1' } };
  const del = { type: 'suggestionDelete', attrs: { id: 's2' } };
  const doc: PMNode = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'The ' },
          { type: 'text', text: 'quick ', marks: [del] },
          { type: 'text', text: 'slow ', marks: [ins] },
          { type: 'text', text: 'fox.' },
        ],
      },
      { type: 'paragraph', content: [{ type: 'text', text: 'A new paragraph.', marks: [ins] }] },
    ],
  };

  it('writes the original text, so the file reads clean while a suggestion is open', () => {
    expect(serializeMarkdown(doc)).toBe('The quick fox.\n');
  });

  it('can write the text as if every suggestion were accepted', () => {
    expect(serializeMarkdown(doc, { suggestions: 'accepted' })).toBe(
      'The slow fox.\n\nA new paragraph.\n',
    );
  });

  it('ignores comment anchors', () => {
    const d: PMNode = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Hi', marks: [{ type: 'comment', attrs: { id: 'c1' } }] },
          ],
        },
      ],
    };
    expect(serializeMarkdown(d)).toBe('Hi\n');
  });
});

describe('an image with a width', () => {
  const image = (md: string) => parseMarkdown(md).doc.content![0]!;

  it('is an image that keeps its width', () => {
    const md = '<img src="a%20b.png" alt="Say &quot;hi&quot; &amp; go" title="T" width="320">\n';
    expect(image(md)).toMatchObject({
      type: 'image',
      attrs: { src: 'a%20b.png', alt: 'Say "hi" & go', title: 'T', width: 320 },
    });
    expect(serializeMarkdown(parseMarkdown(md).doc)).toBe(md);
    expect(image('<img width="80" src="a.png" />\n')).toMatchObject({
      type: 'image',
      attrs: { src: 'a.png', alt: '', width: 80 },
    });
  });

  it('is left as HTML when that says more than the canvas can keep', () => {
    for (const md of [
      '<img src="a.png" width="50%">',
      '<img src="a.png" width="80" height="20">',
      '<img src="a.png" alt="&copy;" width="80">',
      '<img src="a.png">',
    ])
      expect(image(`${md}\n`), md).toMatchObject({ type: 'rawBlock', attrs: { source: md } });
  });

  it('is plain Markdown without one', () => {
    const doc = (width: unknown) => ({
      type: 'doc',
      content: [{ type: 'image', attrs: { src: 'a.png', alt: 'A', title: null, width } }],
    });
    expect(serializeMarkdown(doc(null))).toBe('![A](a.png)\n');
    expect(serializeMarkdown(doc('wide'))).toBe('![A](a.png)\n');
    expect(serializeMarkdown(doc(200))).toBe('<img src="a.png" alt="A" width="200">\n');
  });
});
