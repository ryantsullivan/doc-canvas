import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import {
  indexText,
  makeAnchor,
  OBJECT_CHAR,
  parseMarkdown,
  type CommentThread,
  type PMNode,
} from '@doc-canvas/core';
import { exportDocx, exportHtml, type DocxInput } from '../src/index.js';
import { imageInfo } from '../src/image-size.js';

const fixture = readFileSync(
  join(import.meta.dirname, '../../core/test/fixtures/basics.md'),
  'utf8',
);

/** A 3x2 PNG: signature, IHDR and nothing else is enough for the size reader and for Word. */
function png(width: number, height: number): Uint8Array {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const dv = new DataView(b.buffer);
  dv.setUint32(16, width);
  dv.setUint32(20, height);
  return b;
}

async function exportParts(input: Partial<DocxInput> & { md?: string; doc?: PMNode }) {
  const parsed = input.doc
    ? { doc: input.doc, frontmatter: null }
    : parseMarkdown(input.md ?? fixture);
  const bytes = await exportDocx({ path: 'docs/expense.md', ...parsed, ...input, doc: parsed.doc });
  const files = unzipSync(bytes);
  const text = (name: string) => (files[name] ? strFromU8(files[name]) : '');
  const document = text('word/document.xml');
  expectRangesInOrder(document);
  expectNotesWritten(document, text('word/footnotes.xml'));
  expectUniqueAnnotationIds(document, text('word/footnotes.xml'));
  return { files, text, document };
}

/** Comments and tracked changes share one id space: no change may carry a comment's id. */
function expectUniqueAnnotationIds(...parts: string[]) {
  const xml = parts.join('');
  const comments = new Set(
    [...xml.matchAll(/<w:commentRangeStart w:id="(\d+)"/g)].map((m) => m[1]),
  );
  for (const m of xml.matchAll(/<w:(?:ins|del)\b[^>]*w:id="(\d+)"/g)) {
    expect(comments.has(m[1]), `change ${m[1]} has a comment's id`).toBe(false);
  }
}

/** Every footnote reference names a footnote that is there, or Word calls the file corrupt. */
function expectNotesWritten(document: string, footnotes: string) {
  const written = new Set(
    [...footnotes.matchAll(/<w:footnote\b[^>]*w:id="(-?\d+)"/g)].map((m) => m[1]),
  );
  for (const m of document.matchAll(/<w:footnoteReference w:id="(\d+)"\/>/g)) {
    expect(written.has(m[1]), `footnote ${m[1]} is referenced but not written`).toBe(true);
  }
}

/** Every comment range starts before it ends, or Word repairs the file or drops the comment. */
function expectRangesInOrder(xml: string) {
  for (const m of xml.matchAll(/<w:commentRangeStart w:id="(\d+)"\/>/g)) {
    const end = xml.indexOf(`<w:commentRangeEnd w:id="${m[1]}"/>`);
    if (end >= 0) expect(m.index, `comment ${m[1]} ends before it starts`).toBeLessThan(end);
  }
}

/** The visible text of a part, runs joined. */
const visible = (xml: string) =>
  [...xml.matchAll(/<w:(?:t|delText)(?: [^>]*)?>([^<]*)<\/w:(?:t|delText)>/g)]
    .map((m) => m[1])
    .join('');

describe('exportDocx: the fixture', () => {
  const assets: Record<string, Uint8Array> = {
    'docs/docs/img.png': png(1200, 600),
    'docs/expense.canvas/diagrams/flow.svg': new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 320"><rect width="640" height="320"/></svg>',
    ),
  };
  const run = () =>
    exportParts({
      readAsset: (p) => assets[p] ?? null,
      rasterize: async () => png(1280, 640),
    });

  it('names nobody as the author when there is no name, and never the plugin', async () => {
    const about = (await run()).text('docProps/core.xml');
    expect(about).not.toMatch(/dc:creator|lastModifiedBy|Un-named|doc-canvas/);
    expect(exportHtml({ doc: parseMarkdown('Hi').doc, path: 'a.md' })).not.toContain(
      'name="author"',
    );
  });

  it('sets the title and uses Word heading styles with bookmarks', async () => {
    const { document, text } = await run();
    expect(text('docProps/core.xml')).toContain('<dc:title>Expense approvals</dc:title>');
    expect(document).toMatch(/<w:pStyle w:val="Heading1"\/><\/w:pPr><w:bookmarkStart w:name="_h1"/);
    expect(document).toContain('<w:pStyle w:val="Heading2"/>');
  });

  it('keeps inline formatting and makes real hyperlinks', async () => {
    const { document, text } = await run();
    expect(document).toMatch(/<w:b\/>.*?<w:t xml:space="preserve">bold<\/w:t>/);
    expect(document).toMatch(/<w:strike\/>.*?strike</);
    expect(document).toMatch(/<w:rFonts w:ascii="Consolas"[^>]*\/>.*?>code</);
    expect(document).toMatch(/<w:highlight w:val="yellow"\/>.*?>highlighted</);
    expect(document).toMatch(/<w:hyperlink [^>]*r:id="[^"]+"[^>]*>.*?link<\/w:t>/);
    expect(text('word/_rels/document.xml.rels')).toContain('Target="https://example.com"');
    expect(document).toMatch(/text and a line<\/w:t><\/w:r><w:r><w:br\/>/);
  });

  it('starts a paragraph at the right when its script runs from right to left', async () => {
    const { document } = await exportParts({
      md: '# مرحبا\n\nPlain words.\n\nمرحبا **بكم** 2027\n',
    });
    const paragraphs = document.match(/<w:p>.*?<\/w:p>/gs)!;
    expect(paragraphs.map((p) => p.includes('<w:bidi/>'))).toEqual([true, false, true]);
    expect(paragraphs[2]!.match(/<w:rtl\/>/g)!.length).toBeGreaterThan(1);
  });

  it('numbers lists, keeps the start and marks tasks', async () => {
    const { document, text } = await run();
    const numbering = text('word/numbering.xml');
    expect(numbering).toContain('w:val="bullet"');
    expect(numbering).toContain('w:val="decimal"');
    expect(document).toMatch(/<w:ilvl w:val="1"\/>.*?Nested/);
    expect(visible(document)).toContain('☐ Open task');
    expect(visible(document)).toContain('☒ Done task');
  });

  it('writes tables with a repeated header row, alignment and borders', async () => {
    const { document } = await run();
    const table = document.slice(document.indexOf('<w:tbl>'), document.indexOf('</w:tbl>'));
    expect(table).toContain('<w:tblHeader/>');
    expect(table).toContain('<w:tblBorders>');
    expect(table).toMatch(/<w:jc w:val="right"\/>.*?>Count</);
    expect(table).toMatch(/<w:b\/>.*?>Name</);
  });

  it('writes code, callouts, quotes, math and details', async () => {
    const { document } = await run();
    const words = visible(document);
    expect(document).toMatch(/<w:shd [^>]*w:fill="F3F3F1"[^>]*\/>.*?const x: number = 1;/);
    expect(words).toContain('NoteCallouts render in GitHub.');
    expect(words).toContain('WarningCareful.Second paragraph.');
    // A formula is one of Word's own.
    expect(document).toMatch(/<m:oMathPara><m:oMath>[^]*?<m:sSup>[^]*?>c<[^]*?>2</);
    expect(words).toContain('More detailHidden text.');
    // Reference definitions are Markdown plumbing, not text.
    expect(words).not.toContain('[ref]:');
  });

  it('puts footnotes in the footnotes part', async () => {
    const { document, text } = await run();
    expect(document).toContain('<w:footnoteReference w:id="1"/>');
    expect(visible(text('word/footnotes.xml'))).toContain('The note.');
    expect(visible(document)).not.toContain('The note.');
  });

  it('embeds images at their size, scaled to the page, with alt text', async () => {
    const { document, files } = await run();
    const media = Object.keys(files).filter((f) => f.startsWith('word/media/'));
    expect(media.some((f) => f.endsWith('.png'))).toBe(true);
    expect(media.some((f) => f.endsWith('.svg'))).toBe(true);
    expect(document).toContain('descr="A diagram"');
    expect(document).toContain('descr="Flow of approvals"');
    // 1200x600 scaled to 600 px wide: 600 * 9525 EMU.
    expect(document).toContain(`cx="${600 * 9525}" cy="${300 * 9525}"`);
  });

  it('shows a part of another file as a picture over its title, or says it is missing', async () => {
    const renderPart = async () => ({
      png: png(1472, 828),
      width: 736,
      height: 414,
      title: 'Costs',
    });
    const drawn = await exportParts({ renderPart });
    expect(Object.keys(drawn.files).some((f) => /^word\/media\/.*\.png$/.test(f))).toBe(true);
    expect(drawn.document).toMatch(/<\/w:drawing>.*?<w:pStyle w:val="Caption"\/>.*?Unit costs/);
    const { document } = await exportParts({});
    expect(visible(document)).toContain('A part of Unit costs could not be drawn');
  });

  it('writes charts as a table of their rows with a caption', async () => {
    const { document } = await run();
    expect(document).toMatch(/<w:pStyle w:val="Caption"\/>.*?Revenue by quarter/);
    expect(visible(document)).toContain('quarterrevenueQ110Q212');
  });

  it('keeps the width that a picture has in the canvas', async () => {
    const { document } = await exportParts({
      md: '<img src="a.png" alt="Small" width="300">\n',
      readAsset: () => png(1200, 600),
    });
    expect(document).toContain(`cx="${300 * 9525}" cy="${150 * 9525}"`);
  });

  it('draws a chart as the canvas does where it can', async () => {
    const renderChart = () =>
      '<svg xmlns="http://www.w3.org/2000/svg" width="720" height="360" viewBox="0 0 720 360"/>';
    const { document } = await exportParts({ renderChart, rasterize: async () => png(1440, 720) });
    expect(document).toContain('descr="Revenue by quarter"');
    expect(visible(document)).not.toContain('quarterrevenueQ110Q212');
    // Without a picture of it, the numbers are still there.
    const plain = await exportParts({ renderChart, rasterize: async () => null });
    expect(visible(plain.document)).toContain('quarterrevenueQ110Q212');
  });

  it('draws a Mermaid block, and keeps its code where the picture cannot stand for it', async () => {
    const md = '# Flow\n\n```mermaid\nflowchart LR\nA[Draft] --> B[Review]\n```\n\nAfter it.\n';
    const asked: string[] = [];
    const renderMermaid = (text: string) => {
      asked.push(text);
      const svg =
        '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="100" viewBox="0 0 400 100"/>';
      return { svg, alt: 'Draft' };
    };
    const rasterize = async () => png(800, 200);
    const thread = {
      id: 'c1',
      status: 'open',
      anchor: { quote: 'Review', prefix: 'B[', suffix: ']' },
      comments: [
        {
          id: 'c1',
          threadId: 'c1',
          author: { kind: 'person', name: 'Ana Ruiz' },
          body: 'Who reviews?',
          createdAt: '2026-12-01T10:00:00Z',
        },
      ],
    } as CommentThread;
    const { document } = await exportParts({ md, renderMermaid, rasterize, threads: [thread] });
    expect(asked).toEqual(['flowchart LR\nA[Draft] --> B[Review]']);
    expect(document).toContain('descr="Draft"');
    expect(visible(document)).not.toContain('flowchart');
    // The comment on its code is on the picture.
    expect(document.indexOf('commentRangeEnd')).toBeLessThan(document.indexOf('After it.'));
    const plain = await exportParts({ md, renderMermaid, rasterize: async () => null });
    expect(visible(plain.document)).toContain('flowchart LR');
    const none = await exportParts({ md, renderMermaid: () => null, rasterize });
    expect(visible(none.document)).toContain('flowchart LR');
  });

  it('lets a line grow with the picture in it', async () => {
    const { text } = await run();
    expect(text('word/styles.xml')).toMatch(/<w:spacing [^>]*w:line="276" w:lineRule="auto"/);
  });

  it('shows alt text where an image cannot be read', async () => {
    const { document, files } = await exportParts({});
    expect(Object.keys(files).some((f) => f.startsWith('word/media/'))).toBe(false);
    expect(visible(document)).toContain('Image: A diagram');
    expect(visible(document)).toContain('Image: Flow of approvals');
  });
});

describe('exportDocx: comments', () => {
  const md = '# Plan\n\nWe ship the **first release** in March.\n';
  const thread = (status: 'open' | 'resolved', quote = 'first release in'): CommentThread => ({
    id: 'c1',
    status,
    anchor: { quote, prefix: 'We ship the ', suffix: ' March.' },
    comments: [
      {
        id: 'c1',
        threadId: 'c1',
        author: { kind: 'person', name: 'Ana Ruiz' },
        body: 'Is March firm?',
        createdAt: '2026-12-01T10:00:00Z',
      },
      {
        id: 'c2',
        threadId: 'c1',
        author: { kind: 'claude', name: 'Claude' },
        body: 'The roadmap says March.',
        createdAt: '2026-12-01T10:05:00Z',
      },
    ],
  });

  it('writes open threads as Word comments with threaded replies', async () => {
    const { document, text } = await exportParts({ md, threads: [thread('open')] });
    const comments = text('word/comments.xml');
    expect(comments).toMatch(
      /w:author="Ana Ruiz"[^>]*w:initials="AR"|w:initials="AR"[^>]*w:author="Ana Ruiz"/,
    );
    expect(visible(comments)).toBe('Is March firm?The roadmap says March.');
    // The file has the older name.
    expect(comments).toContain('w:author="AI"');
    expect(comments).not.toContain('Claude');
    expect(text('word/commentsExtended.xml')).toContain('w15:paraIdParent');
    // The range covers exactly the quoted text, split across the bold run.
    const inside = document.slice(
      document.indexOf('<w:commentRangeStart w:id="0"/>'),
      document.indexOf('<w:commentRangeEnd w:id="0"/>'),
    );
    expect(visible(inside)).toBe('first release in');
    expect(visible(document)).toBe('PlanWe ship the first release in March.');
    expect(document).toContain('<w:commentReference w:id="1"/>');
  });

  it('leaves resolved threads out and keeps a comment whose text changed', async () => {
    const resolved = await exportParts({ md, threads: [thread('resolved')] });
    expect(resolved.files['word/comments.xml']).toBeUndefined();
    const moved = await exportParts({ md, threads: [thread('open', 'gone text')] });
    expect(visible(moved.text('word/comments.xml'))).toContain(
      'The text this comment was on has changed. It was: “gone text”',
    );
  });
});

describe('exportDocx: suggestions', () => {
  const doc: PMNode = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Ship in ' },
          { type: 'text', text: 'May', marks: [{ type: 'suggestionDelete', attrs: { id: 's1' } }] },
          {
            type: 'text',
            text: 'March',
            marks: [
              { type: 'suggestionInsert', attrs: { id: 's1', createdAt: '2026-12-01T00:00:00Z' } },
            ],
          },
          { type: 'text', text: '.' },
        ],
      },
    ],
  };

  it('writes the original text by default, like the file on disk', async () => {
    expect(visible((await exportParts({ doc })).document)).toBe('Ship in May.');
  });

  it('writes the accepted text when asked', async () => {
    expect(visible((await exportParts({ doc, suggestions: 'accepted' })).document)).toBe(
      'Ship in March.',
    );
  });

  it('writes tracked changes for review in Word', async () => {
    const { document } = await exportParts({ doc, suggestions: 'tracked' });
    expect(document).toMatch(/<w:del [^>]*w:author="AI"[^>]*>.*?<w:delText[^>]*>May</);
    expect(document).toMatch(/<w:ins [^>]*w:author="AI"[^>]*>.*?>March</);
  });
});

describe('imageInfo', () => {
  it('reads PNG, GIF, JPEG and SVG sizes', () => {
    expect(imageInfo(png(3, 2))).toEqual({ type: 'png', width: 3, height: 2 });
    expect(imageInfo(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 5, 0, 7, 0]))).toEqual({
      type: 'gif',
      width: 5,
      height: 7,
    });
    const jpeg = new Uint8Array([
      0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 20, 0, 40, 3, 0, 0, 0,
    ]);
    expect(imageInfo(jpeg)).toEqual({ type: 'jpg', width: 40, height: 20 });
    const svg = new TextEncoder().encode(
      '<svg width="300" height="150" viewBox="0 0 600 300"></svg>',
    );
    expect(imageInfo(svg)).toEqual({ type: 'svg', width: 300, height: 150 });
    expect(imageInfo(new Uint8Array([1, 2, 3]))).toBeNull();
  });

  it('reads an SVG after processing instructions and a doctype with an internal subset', () => {
    const svg = new TextEncoder().encode(
      '<?xml version="1.0"?>\n<?xml-stylesheet href="a.css"?>\n' +
        '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/x.dtd" [\n' +
        '  <!ENTITY ns "http://ns.example/a>b">\n]>\n<!-- made by hand -->\n' +
        '<svg width="30" height="15"></svg>',
    );
    expect(imageInfo(svg)).toEqual({ type: 'svg', width: 30, height: 15 });
    expect(
      imageInfo(new TextEncoder().encode('<?xml version="1.0"?><html><svg></svg></html>')),
    ).toBeNull();
  });
});

describe('exportDocx: review fixes', () => {
  const thread = (quote: string, prefix = '', suffix = ''): CommentThread => ({
    id: 'c1',
    status: 'open',
    anchor: { quote, prefix, suffix },
    comments: [
      {
        id: 'c1',
        threadId: 'c1',
        author: { kind: 'person', name: 'Ana Lee' },
        body: 'Check this.',
        createdAt: '2026-12-20T10:00:00Z',
      },
    ],
  });
  const order = (xml: string) =>
    [...xml.matchAll(/<w:(commentRangeStart|commentRangeEnd|commentReference)\b/g)].map(
      (m) => m[1],
    );

  it('places a comment on the first line of a task item once', async () => {
    const { document } = await exportParts({
      md: '- [ ] Ship the release\n',
      threads: [thread('Ship', '', ' the release')],
    });
    expect(order(document)).toEqual(['commentRangeStart', 'commentRangeEnd', 'commentReference']);
    expect(visible(document)).toBe('☐ Ship the release');
  });

  it('gives an item without a box among tasks its bullet', async () => {
    const { document } = await exportParts({ md: '- Plain\n- [ ] Task\n' });
    const [plain, task] = document.match(/<w:p>[\s\S]*?<\/w:p>/g)!;
    expect(plain).toContain('<w:numPr>');
    expect(task).not.toContain('<w:numPr>');
    expect(visible(document)).toBe('Plain☐ Task');
  });

  it('keeps heading bookmarks in step after a heading written as HTML', async () => {
    const { document } = await exportParts({ md: '# A\n\n<h2>Raw</h2>\n\n## B\n\n[go](#b)\n' });
    expect(document).toContain('w:anchor="_h3"');
    expect(document).toContain('w:name="_h3"');
  });

  it('writes the start of an unanchored comment before its end', async () => {
    const { document } = await exportParts({ md: 'Text.\n', threads: [thread('gone text')] });
    expect(order(document)).toEqual(['commentRangeStart', 'commentRangeEnd', 'commentReference']);
  });

  it('survives a stray percent sign in an internal link', async () => {
    const { document } = await exportParts({ md: '# Done\n\n[see](#100%-done)\n' });
    expect(visible(document)).toContain('see');
  });

  it('keeps an SVG with only a width in proportion', () => {
    const svg = (attrs: string) =>
      new TextEncoder().encode(`<svg ${attrs} viewBox="0 0 600 300"></svg>`);
    expect(imageInfo(svg('width="300"'))).toMatchObject({ width: 300, height: 150 });
    expect(imageInfo(svg('height="100"'))).toMatchObject({ width: 200, height: 100 });
    expect(
      imageInfo(new TextEncoder().encode('<svg viewBox="0 0" stroke-width="2"></svg>')),
    ).toMatchObject({
      width: 600,
      height: 400,
    });
  });

  it('finds images whose path is percent-encoded', async () => {
    const { files } = await exportParts({
      md: '![Flow](img/my%20chart.png)\n',
      readAsset: (p) => (p === 'docs/img/my chart.png' ? png(10, 10) : null),
    });
    expect(Object.keys(files).some((f) => f.startsWith('word/media/'))).toBe(true);
  });

  it('gives every cell and footnote a paragraph, and keeps a table in a note as text', async () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'See' },
            { type: 'footnoteRef', attrs: { label: '1' } },
          ],
        },
        {
          type: 'footnoteDef',
          attrs: { label: '1' },
          content: [
            {
              type: 'table',
              content: [
                {
                  type: 'tableRow',
                  content: [
                    {
                      type: 'tableHeader',
                      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Cell' }] }],
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                {
                  type: 'tableCell',
                  content: [
                    { type: 'rawBlock', attrs: { source: '[r]: x.md', format: 'markdown' } },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    const { text, document } = await exportParts({ doc });
    expect(visible(text('word/footnotes.xml'))).toContain('Cell');
    expect(document).not.toMatch(/<w:tc>(?:<w:tcPr>.*?<\/w:tcPr>)?<\/w:tc>/);
  });

  it('follows block suggestions and leaves no empty bullet', async () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Kept' }] },
        {
          type: 'image',
          attrs: { src: 'a.png', alt: 'Proposed', suggestion: { id: 's1', kind: 'insert' } },
        },
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'One' }] }],
            },
            {
              type: 'listItem',
              content: [
                {
                  type: 'paragraph',
                  content: [
                    {
                      type: 'text',
                      text: 'New',
                      marks: [{ type: 'suggestionInsert', attrs: { id: 's2' } }],
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'a' },
            { type: 'hardBreak', marks: [{ type: 'suggestionInsert', attrs: { id: 's3' } }] },
            { type: 'text', text: 'b' },
          ],
        },
      ],
    };
    const original = await exportParts({ doc });
    expect(visible(original.document)).toBe('KeptOneab');
    expect(original.document.match(/<w:numPr>/g)).toHaveLength(1);
    expect(original.document).not.toContain('<w:br/>');
    const accepted = await exportParts({ doc, suggestions: 'accepted' });
    expect(visible(accepted.document)).toContain('Image: Proposed');
    expect(visible(accepted.document)).toContain('New');
  });

  it('leaves out a bad comment date instead of failing', async () => {
    const t = thread('Text');
    t.comments[0]!.createdAt = '';
    const { text } = await exportParts({ md: 'Text.\n', threads: [t] });
    expect(text('word/comments.xml')).toContain('Check this.');
  });

  it('keeps comments on a note nothing refers to in place', async () => {
    const { document } = await exportParts({
      md: 'Body.\n\n[^x]: Unused note text\n\nAfter.\n',
      threads: [thread('Unused', '', ' note text')],
    });
    expect(order(document)).toEqual(['commentRangeStart', 'commentRangeEnd', 'commentReference']);
    expect(document).toMatch(/commentRangeStart[^]*?>Unused<[^]*?commentRangeEnd/);
    expect(visible(document)).toContain('[x]Unused note text');
  });
});

describe('exportDocx: second review fixes', () => {
  const text = (t: string, marks?: PMNode['marks']): PMNode => ({
    type: 'text',
    text: t,
    ...(marks ? { marks } : {}),
  });
  const p = (...content: PMNode[]): PMNode => ({ type: 'paragraph', content });
  const h = (level: number, t: string, attrs: Record<string, unknown> = {}): PMNode => ({
    type: 'heading',
    attrs: { level, ...attrs },
    content: [text(t)],
  });
  const ins = { type: 'suggestionInsert', attrs: { id: 's1', createdAt: '2026-12-20T10:00:00Z' } };

  it('keeps bookmarks in step when a heading is left out, and keeps its bookmark', async () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        h(1, 'Plan'),
        { type: 'heading', attrs: { level: 2 }, content: [text('Draft', [ins])] },
        h(2, 'Budget'),
        p({ type: 'text', text: 'see', marks: [{ type: 'link', attrs: { href: '#budget' } }] }),
        p({ type: 'text', text: 'old', marks: [{ type: 'link', attrs: { href: '#draft' } }] }),
      ],
    };
    const { document } = await exportParts({ doc });
    // Budget is the third slug, so its bookmark is _h3, on the Budget heading.
    expect(document).toMatch(/w:name="_h3"[^]*?>Budget</);
    expect(document).toContain('w:anchor="_h3"');
    // The left-out heading's bookmark is still written, so the link to it is not dangling.
    expect(document).toContain('w:name="_h2"');
  });

  it('keeps the edge of a callout straight beside a list in it', async () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        {
          type: 'callout',
          attrs: { kind: 'note' },
          content: [
            p(text('Before')),
            { type: 'bulletList', content: [{ type: 'listItem', content: [p(text('One'))] }] },
          ],
        },
      ],
    };
    const { document } = await exportParts({ doc });
    const edges = [...document.matchAll(/<w:pPr>.*?<\/w:pPr>/g)].map(([props]) => {
      const number = (name: string) => Number(new RegExp(`${name}="(\\d+)"`).exec(props)?.[1] ?? 0);
      // In the color of the ground: a callout has no stripe.
      expect(props).toMatch(/<w:left[^>]*w:color="EEF3FC"/);
      return number('w:left') - number('w:hanging') - 20 * number('w:space');
    });
    expect(edges).toHaveLength(3);
    expect(new Set(edges).size).toBe(1);
  });

  it('numbers a list item once when it starts with a callout, details or a table', async () => {
    const item = (...content: PMNode[]): PMNode => ({ type: 'listItem', content });
    const doc: PMNode = {
      type: 'doc',
      content: [
        {
          type: 'orderedList',
          attrs: { start: 1 },
          content: [
            item({ type: 'callout', attrs: { kind: 'note' }, content: [p(text('Text'))] }),
            item({
              type: 'details',
              content: [
                { type: 'detailsSummary', content: [text('More')] },
                { type: 'detailsContent', content: [p(text('Body'))] },
              ],
            }),
            item({
              type: 'table',
              content: [
                {
                  type: 'tableRow',
                  content: [{ type: 'tableHeader', content: [p(text('A'))] }],
                },
              ],
            }),
          ],
        },
      ],
    };
    const { document } = await exportParts({ doc });
    expect(document.match(/<w:numPr>/g)).toHaveLength(3);
  });

  it('writes block suggestions as tracked changes in tracked mode', async () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        {
          type: 'codeBlock',
          attrs: { language: 'ts', suggestion: { id: 's1', kind: 'delete' } },
          content: [text('old()')],
        },
        { type: 'blockMath', attrs: { latex: 'x^2', suggestion: { id: 's2', kind: 'insert' } } },
        p(text('a'), { type: 'inlineMath', attrs: { latex: 'y' }, marks: [ins] }),
      ],
    };
    const { document } = await exportParts({ doc, suggestions: 'tracked' });
    expect(document).toMatch(/<w:del\b[^]*?<w:delText[^>]*>old\(\)<\/w:delText>/);
    expect(document).toMatch(/<m:oMath><w:ins\b[^>]*><m:sSup>[^]*?>x<[^]*?>2</);
    expect(document).toMatch(/<w:ins\b[^]*?>y</);
  });

  it('keeps chart rows in a footnote', async () => {
    const { text: part } = await exportParts({
      md: 'See.[^1]\n\n[^1]: Data\n\n    :::chart{type=bar x=q y=v}\n    ```csv\n    q,v\n    Q1,10\n    ```\n    :::\n',
    });
    const notes = visible(part('word/footnotes.xml'));
    expect(notes).toContain('Data');
    expect(notes).toContain('Q1\t10');
  });

  it('refers to no footnote that is left out', async () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        p(text('See'), { type: 'footnoteRef', attrs: { label: 'n' } }),
        {
          type: 'footnoteDef',
          attrs: { label: 'n' },
          content: [p(text('New note', [ins]))],
        },
      ],
    };
    const { document } = await exportParts({ doc });
    expect(document).not.toContain('w:footnoteReference');
    expect(visible(document)).toContain('[n]');
  });

  it('writes a footnote table as the mode shows it', async () => {
    const del = { type: 'suggestionDelete', attrs: { id: 's2' } };
    const cell = (...c: PMNode[]): PMNode => ({ type: 'tableCell', content: [p(...c)] });
    const doc: PMNode = {
      type: 'doc',
      content: [
        p(text('See'), { type: 'footnoteRef', attrs: { label: '1' } }),
        {
          type: 'footnoteDef',
          attrs: { label: '1' },
          content: [
            {
              type: 'table',
              content: [
                {
                  type: 'tableRow',
                  content: [{ type: 'tableHeader', content: [p(text('When'))] }],
                },
                { type: 'tableRow', content: [cell(text('March', [ins]), text('May', [del]))] },
                { type: 'tableRow', content: [cell(text('Added', [ins]))] },
              ],
            },
          ],
        },
      ],
    };
    const { text: part } = await exportParts({ doc });
    const notes = visible(part('word/footnotes.xml'));
    expect(notes).toContain('When');
    expect(notes).toContain('May');
    expect(notes).not.toContain('March');
    expect(notes).not.toContain('Added');
  });

  it('numbers ordered task lists', async () => {
    const { document, text: part } = await exportParts({
      md: '1. [ ] Draft\n2. [x] Review\n3. [ ] Ship\n',
    });
    expect(document.match(/<w:numPr>/g)).toHaveLength(3);
    expect(part('word/numbering.xml')).toContain('w:val="decimal"');
    expect(visible(document)).toBe('☐ Draft☒ Review☐ Ship');
  });

  it('writes a valid date on tracked changes whose date is bad', async () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        p(text('New', [{ type: 'suggestionInsert', attrs: { id: 's1', createdAt: 'yesterday' } }])),
      ],
    };
    const { document } = await exportParts({ doc, suggestions: 'tracked' });
    const date = document.match(/<w:ins [^>]*w:date="([^"]+)"/)?.[1];
    expect(Number.isNaN(new Date(date!).getTime())).toBe(false);
    expect(date).not.toBe('yesterday');
  });

  it('makes only web and mail links live', async () => {
    const { document } = await exportParts({
      md: '[a](https://x.example) [b](mailto:a@x.example) [c](file:///C:/x.exe) [d](ms-msdt:x) [e](javascript:alert(1))\n',
    });
    expect(document.match(/<w:hyperlink /g)).toHaveLength(2);
    expect(visible(document)).toContain('c');
  });
});

describe('exportDocx: third review fixes', () => {
  const ins = (id: string) => ({ type: 'suggestionInsert', attrs: { id, author: 'claude' } });

  it('applies suggestions to blocks inside list items', async () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [
                { type: 'paragraph', content: [{ type: 'text', text: 'Keep' }] },
                {
                  type: 'codeBlock',
                  attrs: { language: null, suggestion: { id: 's1', kind: 'insert' } },
                  content: [{ type: 'text', text: 'proposedCode()' }],
                },
                {
                  type: 'paragraph',
                  content: [{ type: 'text', text: 'Added', marks: [ins('s2')] }],
                },
              ],
            },
          ],
        },
      ],
    };
    const original = await exportParts({ doc });
    expect(visible(original.document)).toBe('Keep');
    expect(original.document.match(/<w:p>|<w:p /g)?.length).toBe(1);
    const tracked = await exportParts({ doc, suggestions: 'tracked' });
    expect(tracked.document).toMatch(/<w:ins [^>]*>(?:(?!<\/w:ins>).)*proposedCode\(\)/s);
  });

  it('writes one footnote reference per note and a styled number for later citations', async () => {
    const { document } = await exportParts({ md: 'See[^a] and again[^a].\n\n[^a]: Note.\n' });
    expect(document.match(/<w:footnoteReference /g)?.length).toBe(1);
    expect(document).toMatch(/<w:rStyle w:val="FootnoteReference"\/>.*?<w:t[^>]*>1<\/w:t>/s);
  });

  it('counts raw HTML headings as the slugs do, leaving out commented ones', async () => {
    const { document } = await exportParts({
      doc: {
        type: 'doc',
        content: [
          {
            type: 'rawBlock',
            attrs: { format: 'html', source: '<!-- <h2>Draft</h2> -->\n<h2>Usage</h2>' },
          },
          { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Setup' }] },
          {
            type: 'paragraph',
            content: [
              {
                type: 'text',
                text: 'see',
                marks: [{ type: 'link', attrs: { href: '#setup' } }],
              },
            ],
          },
        ],
      },
    });
    const name = document.match(/w:anchor="([^"]+)"/)?.[1];
    expect(name).toBeTruthy();
    const setup = document.slice(document.indexOf(`w:name="${name}"`));
    expect(setup.slice(0, setup.indexOf('</w:p>'))).toContain('Setup');
  });

  it('writes bookmarks for headings in raw HTML and in table rows left out', async () => {
    const html = await exportParts({ md: '<h2>Appendix</h2>\n\n[see](#appendix)\n' });
    const name = html.document.match(/w:anchor="([^"]+)"/)?.[1];
    expect(name).toBeTruthy();
    expect(html.document).toContain(`w:name="${name}"`);

    const doc: PMNode = {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                {
                  type: 'tableHeader',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'H' }] }],
                },
              ],
            },
            {
              type: 'tableRow',
              content: [
                {
                  type: 'tableCell',
                  content: [
                    {
                      type: 'paragraph',
                      content: [{ type: 'text', text: 'gone', marks: [ins('s1')] }],
                    },
                  ],
                },
              ],
            },
          ],
        },
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'After' }] },
      ],
    };
    const { document } = await exportParts({ doc });
    expect(document).toContain('w:name="_h1"');
  });

  it('survives comments with no author or body', async () => {
    const threads = [
      {
        id: 'c1',
        status: 'open',
        anchor: { quote: 'Ship', prefix: '', suffix: '' },
        comments: [{ id: 'c1', threadId: 'c1', author: {}, createdAt: '' }],
      },
    ] as unknown as CommentThread[];
    const { text } = await exportParts({ md: 'Ship it.\n', threads });
    expect(text('word/comments.xml')).toContain('w:author="Unknown"');
  });

  it('tracks a proposed chart rows and caption together', async () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        {
          type: 'chart',
          attrs: {
            kind: 'bar',
            data: 'q,v\nQ1,10',
            title: 'Sales',
            suggestion: { id: 's1', kind: 'insert' },
          },
        },
      ],
    };
    const { document } = await exportParts({ doc, suggestions: 'tracked' });
    const ins = [...document.matchAll(/<w:ins [^>]*>(.*?)<\/w:ins>/gs)]
      .map((m) => visible(m[1]!))
      .join('|');
    for (const t of ['Sales', 'q', 'v', 'Q1', '10']) expect(ins.split('|')).toContain(t);
  });
});

describe('exportDocx: malformed side files and attributes', () => {
  const junk: unknown[] = [null, undefined, 0, 5, '', 'x', true, [], {}, { kind: 5 }, NaN];
  const pick = (i: number) => junk[i % junk.length];

  it('never throws on malformed threads', async () => {
    for (let i = 0; i < junk.length * 3; i++) {
      const threads = [
        pick(i),
        { id: pick(i + 1), status: pick(i + 2), anchor: pick(i + 3), comments: pick(i + 4) },
        {
          id: 'c',
          status: 'open',
          anchor: { quote: pick(i), prefix: pick(i + 1), suffix: pick(i + 2) },
          comments: [
            pick(i + 3),
            { id: pick(i), author: pick(i + 1), body: pick(i + 2), createdAt: pick(i + 3) },
            { author: { name: pick(i + 4), kind: pick(i + 5) }, body: 'ok' },
          ],
        },
      ] as unknown as CommentThread[];
      await expect(exportParts({ md: 'Ship it.\n', threads })).resolves.toBeTruthy();
    }
  });

  it('never throws on malformed node and mark attributes', async () => {
    for (let i = 0; i < junk.length; i++) {
      const v = pick(i);
      const mark = {
        type: 'suggestionInsert',
        attrs: { id: v, author: v, createdAt: v, reason: v },
      };
      const doc = {
        type: 'doc',
        content: [
          { type: 'heading', attrs: { level: v }, content: [{ type: 'text', text: 'T' }] },
          {
            type: 'paragraph',
            attrs: { suggestion: v },
            content: [{ type: 'text', text: 'a', marks: [mark] }],
          },
          { type: 'image', attrs: { src: v, alt: v, suggestion: v } },
          { type: 'chart', attrs: { data: v, src: v, title: v, suggestion: v } },
          {
            type: 'codeBlock',
            attrs: { language: v, suggestion: v },
            content: [{ type: 'text', text: 'c' }],
          },
          {
            type: 'orderedList',
            attrs: { start: v },
            content: [{ type: 'listItem', content: [{ type: 'paragraph' }] }],
          },
          {
            type: 'taskList',
            attrs: { ordered: v, start: v },
            content: [{ type: 'taskItem', attrs: { checked: v } }],
          },
          {
            type: 'paragraph',
            content: [
              { type: 'footnoteRef', attrs: { label: v } },
              { type: 'inlineMath', attrs: { latex: v } },
            ],
          },
          { type: 'footnoteDef', attrs: { label: v } },
          { type: 'rawBlock', attrs: { source: v, format: v } },
          { type: 'link-free', attrs: v },
        ],
      } as unknown as PMNode;
      for (const suggestions of ['original', 'accepted', 'tracked'] as const) {
        await expect(exportParts({ doc, suggestions })).resolves.toBeTruthy();
      }
    }
  });
});

describe('exportDocx: fourth review fixes', () => {
  const ins = (id: string) => ({ type: 'suggestionInsert', attrs: { id, author: 'claude' } });
  const thread = (quote: string, prefix = '', suffix = ''): CommentThread => ({
    id: 'c_1',
    status: 'open',
    anchor: { quote, prefix, suffix },
    comments: [
      {
        id: 'c_1',
        threadId: 'c_1',
        author: { kind: 'person', name: 'Ana' },
        body: 'Check this.',
        createdAt: '2026-12-20T00:00:00Z',
      },
    ],
  });
  /** Every comment range in a part opens before it closes and is closed once. */
  const balanced = (xml: string) => {
    const seq = [...xml.matchAll(/<w:commentRange(Start|End) w:id="(\d+)"/g)];
    const open = new Set<string>();
    for (const [, kind, id] of seq) {
      if (kind === 'Start') open.add(id!);
      else if (!open.delete(id!)) return false;
    }
    return open.size === 0;
  };

  it('finishes when a link has no href', async () => {
    for (const attrs of [{ href: null }, undefined, { href: 42 }]) {
      const doc: PMNode = {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'x', marks: [{ type: 'link', ...(attrs ? { attrs } : {}) }] },
              { type: 'text', text: 'y', marks: [{ type: 'link', ...(attrs ? { attrs } : {}) }] },
              { type: 'text', text: ' z' },
            ],
          },
        ],
      };
      const { document } = await exportParts({ doc });
      expect(visible(document)).toBe('xy z');
    }
  });

  it('numbers footnotes by the references actually written', async () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'A' },
            { type: 'footnoteRef', attrs: { label: 'a' }, marks: [ins('s1')] },
            { type: 'text', text: ' B' },
            { type: 'footnoteRef', attrs: { label: 'b' } },
            { type: 'text', text: ' again' },
            { type: 'footnoteRef', attrs: { label: 'b' } },
          ],
        },
        {
          type: 'footnoteDef',
          attrs: { label: 'a' },
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Note a.' }] }],
        },
        {
          type: 'footnoteDef',
          attrs: { label: 'b' },
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Note b.' }] }],
        },
      ],
    };
    const { document, text } = await exportParts({ doc });
    expect(document).toContain('<w:footnoteReference w:id="1"/>');
    expect(document).not.toContain('w:id="2"/>');
    // The repeat citation shows Word's number for note b, which is 1.
    expect(visible(document).startsWith('A B again1')).toBe(true);
    expect(visible(text('word/footnotes.xml'))).toContain('Note b.');
    // Note a, left without a written reference, stays where it is written, in the body.
    expect(visible(document)).toContain('Note a.');
    expect(visible(document)).not.toContain('Note b.');
  });

  it('writes no footnote reference inside a footnote', async () => {
    const { text, document } = await exportParts({
      md: 'Text[^a] and[^b].\n\n[^a]: See also[^b].\n\n[^b]: Other.\n',
    });
    expect(text('word/footnotes.xml')).not.toContain('<w:footnoteReference');
    expect(document.match(/<w:footnoteReference /g)?.length).toBe(2);
  });

  it('tracks suggested table rows and list items as a whole', async () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                {
                  type: 'tableHeader',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'H' }] }],
                },
              ],
            },
            {
              type: 'tableRow',
              attrs: { suggestion: { id: 's1', kind: 'insert' } },
              content: [
                {
                  type: 'tableCell',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'NewRow' }] }],
                },
              ],
            },
          ],
        },
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              attrs: { suggestion: { id: 's2', kind: 'insert' } },
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'NewItem' }] }],
            },
          ],
        },
      ],
    };
    const { document } = await exportParts({ doc, suggestions: 'tracked' });
    const tracked = [...document.matchAll(/<w:ins [^>]*>(.*?)<\/w:ins>/gs)].map((m) =>
      visible(m[1]!),
    );
    expect(tracked).toContain('NewRow');
    expect(tracked).toContain('NewItem');
  });

  it('keeps comment ranges whole in a table inside a footnote', async () => {
    const md = 'Text[^a].\n\n[^a]: Data:\n\n    | A | B |\n    | - | - |\n    | one | two |\n';
    const { doc } = parseMarkdown(md);
    const def = doc.content!.find((n) => n.type === 'footnoteDef')!;
    // Build the table inside the note directly: Markdown cannot nest one there.
    def.content = [
      { type: 'paragraph', content: [{ type: 'text', text: 'Data' }] },
      {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [
              {
                type: 'tableHeader',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'A' }] }],
              },
            ],
          },
          {
            type: 'tableRow',
            content: [
              {
                type: 'tableCell',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'twelve' }] }],
              },
            ],
          },
        ],
      },
    ];
    const { text, document } = await exportParts({ doc, threads: [thread('twelve')] });
    const notes = text('word/footnotes.xml');
    expect(notes).toContain('<w:commentRangeStart w:id="0"/>');
    expect(notes).toContain('<w:commentRangeEnd w:id="0"/>');
    expect(balanced(notes)).toBe(true);
    expect(balanced(document)).toBe(true);
  });

  it('does not pass an outer item number to a list in its quote', async () => {
    const { document } = await exportParts({ md: '1. > - a\n   >\n   >   more\n' });
    const numbered = [...document.matchAll(/<w:p>(?:(?!<\/w:p>).)*<\/w:p>/gs)]
      .map((m) => m[0])
      .filter((p) => p.includes('<w:numId'));
    // The outer item and the inner bullet are numbered; the continuation paragraph is not.
    const texts = numbered.map(visible);
    expect(texts).not.toContain('more');
  });

  it('falls back to alt text when reading or drawing an image throws', async () => {
    const svg = new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>',
    );
    const a = await exportParts({
      md: '![Broken](a.png)\n\n![Drawing](b.svg)\n\n:::chart{type=bar x=q y=v src=c.csv}\n:::\n',
      readAsset: (p) => {
        if (p.endsWith('b.svg')) return svg;
        throw new Error('unreadable');
      },
      rasterize: async () => {
        throw new Error('bad svg');
      },
    });
    expect(visible(a.document)).toContain('Broken');
    expect(visible(a.document)).toContain('Drawing');
  });
});

describe('exportDocx: fifth review fixes', () => {
  const paragraphs = (xml: string) =>
    [...xml.matchAll(/<w:p>(?:(?!<\/w:p>).)*<\/w:p>/gs)].map((m) => m[0]);
  const extent = (xml: string) =>
    [...xml.matchAll(/<wp:extent cx="(\d+)" cy="(\d+)"\/>/g)].map((m) => [
      Number(m[1]) / 9525,
      Number(m[2]) / 9525,
    ]);

  it('keeps the container indent on a numbered line', async () => {
    const { document } = await exportParts({ md: '> 1. First\n' });
    const first = paragraphs(document).find((p) => visible(p) === 'First')!;
    expect(first).toContain('<w:numPr>');
    // The quote's 360 twips plus the first level's 720, with the number hanging.
    expect(first).toMatch(/<w:ind w:left="1080" w:hanging="360"\/>/);
  });

  it('keeps the start of a nested ordered list', async () => {
    const { document, text } = await exportParts({ md: '1. Outer\n\n   3. Inner\n   4. Next\n' });
    const numbering = text('word/numbering.xml');
    const inner = paragraphs(document).find((p) => visible(p) === 'Inner')!;
    const numId = inner.match(/<w:numId w:val="(\d+)"\/>/)![1];
    const num = numbering.match(
      new RegExp(`<w:num w:numId="${numId}"[^>]*>.*?<w:abstractNumId w:val="(\\d+)"/>`, 's'),
    )![1];
    const abstract = numbering.match(
      new RegExp(`<w:abstractNum [^>]*w:abstractNumId="${num}"[^>]*>(.*?)</w:abstractNum>`, 's'),
    )![1]!;
    expect(abstract).toMatch(/<w:lvl w:ilvl="1"[^>]*><w:start w:val="3"\/>/);
  });

  it('reads no size from a bad SVG width and draws it at the default', async () => {
    const svg = new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg" width="1.2.3" height="."></svg>',
    );
    expect(imageInfo(svg)).toEqual({ type: 'svg', width: 600, height: 400 });
    const { document } = await exportParts({
      md: '![Drawing](a.svg)\n',
      readAsset: () => svg,
      rasterize: async () => png(10, 10),
    });
    expect(document).not.toContain('NaN');
    expect(extent(document)).toEqual([[600, 400]]);
  });

  it('reads and rasterizes a picture shown twice only once, and draws it both times', async () => {
    const svg = new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"></svg>',
    );
    const reads: string[] = [];
    let rasterized = 0;
    const { document } = await exportParts({
      md: '![One](a.svg)\n\n![Two](./a.svg)\n',
      readAsset: (path) => {
        reads.push(path);
        return svg;
      },
      rasterize: async () => {
        rasterized++;
        return png(20, 10);
      },
    });
    expect(reads).toEqual(['docs/a.svg']);
    expect(rasterized).toBe(1);
    expect(extent(document)).toEqual([
      [20, 10],
      [20, 10],
    ]);
  });

  it('drops style and script content and decodes entities in raw HTML', async () => {
    const { document } = await exportParts({
      md: '<div><style>p { color: red }</style><script>let a = 1;</script>A&#8212;B &#x2013; &copy; &mdash; &amp;lt; &bogus;</div>\n',
    });
    const words = visible(document);
    expect(words).not.toContain('color');
    expect(words).not.toContain('let a');
    expect(words).toContain('A—B – © — &amp;lt; &amp;bogus;');
  });

  it('reads entities and callout kinds from their own tables only', async () => {
    const { document } = await exportParts({
      doc: {
        type: 'doc',
        content: [
          {
            type: 'rawBlock',
            attrs: { format: 'html', source: '<div>a &constructor; b &toString; c</div>' },
          },
          {
            type: 'callout',
            attrs: { kind: 'constructor' },
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Body' }] }],
          },
        ],
      },
    });
    const words = visible(document);
    expect(words).not.toContain('native code');
    expect(words).toContain('a &amp;constructor; b &amp;toString; c');
    expect(words).toContain('Note');
  });

  it('keeps text after a style body that holds a comment opener', async () => {
    const { document } = await exportParts({
      doc: {
        type: 'doc',
        content: [
          {
            type: 'rawBlock',
            attrs: {
              format: 'html',
              source: '<style>p::before{content:"<!--"}</style><p>Shown text</p>',
            },
          },
        ],
      },
    });
    expect(visible(document)).toContain('Shown text');
  });

  it('takes a file as an image only by its full signature or SVG root', async () => {
    const seen: string[] = [];
    const files: Record<string, Uint8Array> = {
      'docs/notes.md': new TextEncoder().encode('# Notes\n\nDraw it as <svg> later.\n'),
      'docs/gi.txt': new TextEncoder().encode('GIs and more text here'),
    };
    const { document } = await exportParts({
      md: '![a](notes.md) ![b](gi.txt)\n',
      readAsset: (p) => files[p] ?? null,
      rasterize: async (svg) => {
        seen.push(new TextDecoder().decode(svg));
        return null;
      },
    });
    expect(seen).toEqual([]);
    expect(document).not.toContain('<w:drawing>');
  });

  it('keeps a suggested cell in its place in every mode', async () => {
    const { doc } = parseMarkdown('| A | B | C |\n| - | - | - |\n| 1 | 2 | 3 |\n');
    const row = doc.content![0]!.content![1]!;
    row.content![1]!.attrs = {
      ...row.content![1]!.attrs,
      suggestion: { id: 's_1', kind: 'insert', author: 'Claude' },
    };
    for (const suggestions of ['original', 'accepted', 'tracked'] as const) {
      const { document } = await exportParts({ doc, suggestions });
      const rows = [...document.matchAll(/<w:tr>.*?<\/w:tr>/gs)].map((m) => m[0]);
      expect(rows[1]!.match(/<w:tc>/g)).toHaveLength(3);
      expect(visible(rows[1]!)).toMatch(/1.*3/s);
    }
  });

  it('puts a comment on a diagram part on the diagram, naming the part', async () => {
    const comment = {
      id: 'c_part',
      threadId: 'c_part',
      author: { kind: 'person' as const, name: 'Ana' },
      body: 'Is this the right store?',
      createdAt: '2026-12-19T10:00:00.000Z',
    };
    const anchor = {
      quote: '',
      prefix: '',
      suffix: '',
      part: { diagram: 'flow', name: 'db', text: 'Database' },
    };
    const { document, text } = await exportParts({
      md: 'Intro text.\n\n:::diagram{id=flow}\n![Flow](flow.svg)\n:::\n\nAfter.\n',
      threads: [{ id: 'c_part', status: 'open', anchor, comments: [{ ...comment, anchor }] }],
    });
    expect(visible(text('word/comments.xml'))).toContain('On the diagram: “Database”');
    const start = document.indexOf('<w:commentRangeStart w:id="0"/>');
    const intro = document.indexOf('Intro text.');
    expect(start).toBeGreaterThan(intro);
    expect(document.slice(start, document.indexOf('<w:commentRangeEnd w:id="0"/>'))).toContain(
      'Flow',
    );
    // The range ends in the diagram's own paragraph, not in the one after it.
    const paras = [...document.matchAll(/<w:p>(?:(?!<\/w:p>).)*<\/w:p>/gs)].map((m) => m[0]);
    const holder = paras.find((x) => x.includes('<w:commentRangeEnd w:id="0"/>'))!;
    expect(holder).toContain('Flow');
    expect(holder).not.toContain('After.');
    expect(paras.some((x) => x.includes('After.'))).toBe(true);
  });

  it('reads raw HTML tags whole when a quoted value holds a >', async () => {
    const { document } = await exportParts({
      doc: {
        type: 'doc',
        content: [
          {
            type: 'rawBlock',
            attrs: {
              format: 'html',
              source:
                '<h2 title="a > b">Intro</h2><p>Body <img alt="x > y" src="gone.png"> end</p>',
            },
          },
        ],
      },
    });
    const words = visible(document);
    expect(words).toContain('Intro');
    expect(words).toContain('x &gt; y');
    expect(words).not.toContain('b&quot;');
    expect(words).not.toContain('y&quot;');
  });

  it('opens no comment inside an attribute value of raw HTML', async () => {
    const { document } = await exportParts({
      doc: {
        type: 'doc',
        content: [
          {
            type: 'rawBlock',
            attrs: {
              format: 'html',
              source: '<p title="see <!-- note">Visible paragraph</p>\n<p>More text</p>',
            },
          },
        ],
      },
    });
    const words = visible(document);
    expect(words).toContain('Visible paragraph');
    expect(words).toContain('More text');
  });

  it('keeps the text of custom elements named like style or script', async () => {
    const { document } = await exportParts({
      doc: {
        type: 'doc',
        content: [
          {
            type: 'rawBlock',
            attrs: {
              format: 'html',
              source:
                '<style-guide><p>Use plain words.</p></style-guide><script-loader>Loaded.</script-loader>',
            },
          },
        ],
      },
    });
    const words = visible(document);
    expect(words).toContain('Use plain words.');
    expect(words).toContain('Loaded.');
  });

  it('fits an image to the page height and to its table cell', async () => {
    const tall = png(400, 4000);
    const wide = png(1200, 600);
    const { document } = await exportParts({
      md: '![Tall](t.png)\n\n| a | b |\n| - | - |\n| ![Wide](w.png) | x |\n\n> ![Quoted](w.png)\n',
      readAsset: (p) => (p.endsWith('t.png') ? tall : wide),
    });
    const [t, cell, quoted] = extent(document);
    expect(t![1]).toBeLessThanOrEqual(930);
    expect(t![0]).toBe(93);
    // Half the page less the cell margins.
    expect(cell![0]).toBeLessThanOrEqual(300 - 13);
    expect(cell![0]).toBeGreaterThan(250);
    // The page less the quote's indent.
    expect(quoted![0]).toBe(576);
  });

  it('reads a JPEG size past fill bytes and standalone markers', () => {
    const jpeg = new Uint8Array([
      0xff, 0xd8, 0xff, 0xff, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0x01, 0xff, 0xd0, 0xff, 0xff, 0xc2, 0,
      11, 8, 0, 20, 0, 40, 3, 0, 0, 0,
    ]);
    expect(imageInfo(jpeg)).toEqual({ type: 'jpg', width: 40, height: 20 });
    // A zero size is no size.
    const zero = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 0, 0, 40, 3, 0, 0, 0]);
    expect(imageInfo(zero)).toBeNull();
  });

  it('ends a comment on a block atom with the atom, not in the next footnote', async () => {
    const { doc } = parseMarkdown('Text[^1].\n\n![chart](a.png)\n\n[^1]: The note.\n');
    const index = indexText(doc);
    const at = index.text.lastIndexOf(OBJECT_CHAR);
    expect(at).toBe(index.text.indexOf(`\n${OBJECT_CHAR}`) + 1);
    const thread: CommentThread = {
      id: 'c1',
      status: 'open',
      anchor: makeAnchor(index.text, at, at + 1),
      comments: [
        {
          id: 'm1',
          author: { name: 'Ada Example' },
          body: 'On the picture.',
          createdAt: '2026-01-01T00:00:00Z',
        },
      ],
    } as CommentThread;
    const { document, text } = await exportParts({ doc, threads: [thread] });
    const notes = text('word/footnotes.xml');
    expect(notes).not.toContain('commentRange');
    expect(notes).not.toContain('commentReference');
    const picture = paragraphs(document).find((p) => p.includes('Image: chart'))!;
    expect(picture).toMatch(/commentRangeStart w:id="0"[^]*commentRangeEnd w:id="0"/);
    expect(picture).toContain('<w:commentReference w:id="0"/>');
  });

  it('writes a chart with many rows, and never spreads a list into push', async () => {
    // A spread of some 150,000 items overflows the stack. Exporting that many rows takes gigabytes
    // in the docx library, so the rows here are fewer and the source is checked for the pattern.
    const csv = 'a,b\n' + '1,2\n'.repeat(5_000);
    const { document } = await exportParts({
      md: ':::chart{type=bar x=a y=b src=c.csv}\n:::\n',
      readAsset: () => new TextEncoder().encode(csv),
    });
    expect(document).toContain('<w:tbl>');
    const source = readFileSync(join(import.meta.dirname, '../src/docx.ts'), 'utf8');
    expect(source).not.toMatch(/\.push\(\s*\.\.\./);
  }, 60_000);
});

describe('exportDocx: sixth review fixes', () => {
  const paragraphs = (xml: string) =>
    [...xml.matchAll(/<w:p>(?:(?!<\/w:p>).)*<\/w:p>/gs)].map((m) => m[0]);
  const note = (text: string) => ({
    id: 'm',
    author: { kind: 'person', name: 'Ada Example' },
    body: text,
    createdAt: '2026-01-01T00:00:00Z',
  });

  it('keeps every comment that spans whole blocks inside one part', async () => {
    const md = `${fixture}\nMore text.[^2]\n\n[^2]: First line of the note.\n\n    Second line of the note.\n\nLast line.\n`;
    const { doc } = parseMarkdown(md);
    const index = indexText(doc);
    // Every place a block starts or ends, and so every span of whole blocks, including the breaks.
    const cuts = new Set([0, index.text.length]);
    for (let k = 0; k < index.text.length; k++) {
      if (index.text[k] === '\n') cuts.add(k).add(k + 1);
    }
    const at = [...cuts].sort((a, b) => a - b);
    const threads: CommentThread[] = [];
    for (const from of at)
      for (const to of at)
        if (to > from)
          threads.push({
            id: `c${threads.length}`,
            status: 'open',
            anchor: makeAnchor(index.text, from, to),
            comments: [note(`${from}-${to}`)],
          } as CommentThread);
    expect(threads.length).toBeGreaterThan(100);
    const { document, text } = await exportParts({ doc, threads });
    const parts = { body: document, notes: text('word/footnotes.xml') };
    const where = (tag: string, id: number) =>
      Object.entries(parts)
        .filter(([, xml]) => xml.includes(`<w:${tag} w:id="${id}"/>`))
        .map(([name]) => name);
    for (let id = 0; id < threads.length; id++) {
      const start = where('commentRangeStart', id);
      expect(start, threads[id]!.comments[0]!.body).toHaveLength(1);
      expect(where('commentRangeEnd', id), threads[id]!.comments[0]!.body).toEqual(start);
      expect(where('commentReference', id), threads[id]!.comments[0]!.body).toEqual(start);
    }
  }, 60_000);

  it('counts the headings of a second note with the same label', async () => {
    const { document } = await exportParts({
      md: 'x[^1]\n\n[^1]: one\n\n[^1]: ## Inner\n\n## Target\n\n[go](#target)\n',
    });
    const anchor = document.match(/<w:hyperlink [^>]*w:anchor="([^"]+)"/)![1];
    const target = paragraphs(document).find((p) => visible(p) === 'Target')!;
    expect(target).toMatch(new RegExp(`<w:bookmarkStart [^>]*w:name="${anchor}"`));
  });

  it('marks the paragraph mark of a paragraph suggested whole', async () => {
    const del = { type: 'suggestionDelete', attrs: { id: 's1' } };
    const ins = { type: 'suggestionInsert', attrs: { id: 's2' } };
    const p = (content: PMNode[], attrs?: Record<string, unknown>): PMNode => ({
      type: 'paragraph',
      ...(attrs ? { attrs } : {}),
      content,
    });
    const doc: PMNode = {
      type: 'doc',
      content: [
        p([{ type: 'text', text: 'Keep.' }]),
        p([{ type: 'text', text: 'Gone block.' }], { suggestion: { id: 's3', kind: 'delete' } }),
        p([{ type: 'text', text: 'Gone text.', marks: [del] }]),
        p([{ type: 'text', text: 'New text.', marks: [ins] }]),
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              attrs: { suggestion: { id: 's4', kind: 'delete' } },
              content: [p([{ type: 'text', text: 'Gone item.' }])],
            },
          ],
        },
        p([
          { type: 'text', text: 'Half ' },
          { type: 'text', text: 'gone.', marks: [del] },
        ]),
        p([{ type: 'text', text: 'End.' }]),
      ],
    };
    const { document } = await exportParts({ doc, suggestions: 'tracked' });
    const mark = (words: string) => {
      const para = paragraphs(document).find((x) => visible(x) === words)!;
      const rPr = para.match(/<w:pPr>.*?<w:rPr>(.*?)<\/w:rPr>.*?<\/w:pPr>/s)?.[1] ?? '';
      return rPr.match(/<w:(ins|del) /)?.[1];
    };
    expect(mark('Keep.')).toBeUndefined();
    expect(mark('Gone block.')).toBe('del');
    expect(mark('Gone text.')).toBe('del');
    expect(mark('New text.')).toBe('ins');
    expect(mark('Gone item.')).toBe('del');
    expect(mark('Half gone.')).toBeUndefined();
    expect(mark('End.')).toBeUndefined();
    // Original mode writes no revisions at all.
    expect((await exportParts({ doc })).document).not.toMatch(/<w:(ins|del) /);
  });
});

describe('exportDocx: seventh review fixes', () => {
  const ins = { type: 'suggestionInsert', attrs: { id: 's1', createdAt: '2026-12-20T10:00:00Z' } };
  const del = { type: 'suggestionDelete', attrs: { id: 's2', createdAt: '2026-12-20T10:00:00Z' } };
  const para = (...content: PMNode[]): PMNode => ({ type: 'paragraph', content });
  const words = (t: string, marks?: PMNode['marks']): PMNode => ({
    type: 'text',
    text: t,
    ...(marks ? { marks } : {}),
  });
  const paragraphs = (xml: string) =>
    [...xml.matchAll(/<w:p>(?:(?!<\/w:p>).)*<\/w:p>/gs)].map((m) => m[0]);

  it('numbers the first paragraph of an item that starts with an HTML comment', async () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        {
          type: 'orderedList',
          attrs: { start: 1 },
          content: [
            {
              type: 'listItem',
              content: [
                { type: 'rawBlock', attrs: { format: 'html', source: '<!-- note -->' } },
                para(words('First')),
              ],
            },
            { type: 'listItem', content: [para(words('Second'))] },
          ],
        },
      ],
    };
    const { document } = await exportParts({ doc });
    const first = paragraphs(document).find((x) => visible(x) === 'First')!;
    expect(first).toContain('<w:numPr>');
    expect(document.match(/<w:numPr>/g)).toHaveLength(2);
  });

  it('tracks note references, raw Markdown and unknown notes that are suggestions', async () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        para(
          words('A'),
          { type: 'footnoteRef', attrs: { label: '1' }, marks: [ins] },
          words(' B'),
          { type: 'footnoteRef', attrs: { label: 'missing' }, marks: [del] },
          words(' C'),
          { type: 'rawInline', attrs: { format: 'markdown', source: '[x][ref]' }, marks: [ins] },
        ),
        { type: 'footnoteDef', attrs: { label: '1' }, content: [para(words('Note.'))] },
      ],
    };
    const { document } = await exportParts({ doc, suggestions: 'tracked' });
    expect(document).toMatch(/<w:ins [^>]*>(?:(?!<\/w:ins>).)*<w:footnoteReference /s);
    const deleted = [...document.matchAll(/<w:del [^>]*>(.*?)<\/w:del>/gs)].map((m) =>
      visible(m[1]!),
    );
    expect(deleted).toContain('[missing]');
    const inserted = [...document.matchAll(/<w:ins [^>]*>(.*?)<\/w:ins>/gs)].map((m) =>
      visible(m[1]!),
    );
    expect(inserted).toContain('[x][ref]');
  });

  it('marks a row suggested whole as a tracked row change', async () => {
    const cell = (t: string, marks?: PMNode['marks']): PMNode => ({
      type: 'tableCell',
      content: [para(words(t, marks))],
    });
    const doc: PMNode = {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [
            { type: 'tableRow', content: [{ type: 'tableHeader', content: [para(words('H'))] }] },
            {
              type: 'tableRow',
              attrs: { suggestion: { id: 's3', kind: 'insert' } },
              content: [cell('Added')],
            },
            { type: 'tableRow', content: [cell('Removed', [del])] },
            { type: 'tableRow', content: [cell('Kept')] },
          ],
        },
      ],
    };
    const { document } = await exportParts({ doc, suggestions: 'tracked' });
    const rows = [...document.matchAll(/<w:tr>(?:(?!<\/w:tr>).)*<\/w:tr>/gs)].map((m) => m[0]);
    const rowMark = (t: string) =>
      rows.find((r) => visible(r) === t)!.match(/<w:trPr>(?:(?!<\/w:trPr>).)*<w:(ins|del) /s)?.[1];
    expect(rowMark('H')).toBeUndefined();
    expect(rowMark('Added')).toBe('ins');
    expect(rowMark('Removed')).toBe('del');
    expect(rowMark('Kept')).toBeUndefined();
    expect((await exportParts({ doc })).document).not.toMatch(/<w:(ins|del) /);
  });

  it('keeps a comment on a row left out in the row before it', async () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [
            { type: 'tableRow', content: [{ type: 'tableHeader', content: [para(words('H'))] }] },
            {
              type: 'tableRow',
              content: [{ type: 'tableCell', content: [para(words('Before'))] }],
            },
            {
              type: 'tableRow',
              content: [{ type: 'tableCell', content: [para(words('Proposed', [ins]))] }],
            },
            {
              type: 'tableRow',
              content: [{ type: 'tableCell', content: [para(words('After'))] }],
            },
          ],
        },
      ],
    };
    const index = indexText(doc);
    const at = index.text.indexOf('Proposed');
    const threads: CommentThread[] = [
      {
        id: 'c1',
        status: 'open',
        anchor: makeAnchor(index.text, at, at + 'Proposed'.length),
        comments: [
          {
            id: 'c1',
            threadId: 'c1',
            author: { kind: 'person', name: 'Ana Lee' },
            body: 'Why this row?',
            createdAt: '2026-12-20T10:00:00Z',
          },
        ],
      },
    ];
    const { document } = await exportParts({ doc, threads });
    expect(visible(document)).not.toContain('Proposed');
    const rows = [...document.matchAll(/<w:tr>(?:(?!<\/w:tr>).)*<\/w:tr>/gs)].map((m) => m[0]);
    const before = rows.find((r) => visible(r) === 'Before')!;
    const after = rows.find((r) => visible(r) === 'After')!;
    expect(before).toContain('<w:commentRangeStart');
    expect(before).toContain('<w:commentReference');
    expect(after).not.toContain('<w:comment');
  });
});

describe('exportDocx: eighth review', () => {
  const insert = { id: 's1', kind: 'insert' };
  const remove = { id: 's2', kind: 'delete' };
  const plain = (t: string): PMNode => ({
    type: 'paragraph',
    content: [{ type: 'text', text: t }],
  });
  /** Every character XML 1.0 refuses in a part, or none. */
  const unsafe = (xml: string) =>
    xml.match(
      // eslint-disable-next-line no-control-regex
      /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
    ) ?? [];

  it('writes no character XML cannot hold, from text, entities, comments or authors', async () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        {
          type: 'codeBlock',
          attrs: { language: 'c' },
          content: [{ type: 'text', text: 'a\fb\u0001c\uD800d' }],
        },
        { type: 'rawBlock', attrs: { format: 'html', value: '<p>x&#1;y&#12;z</p>' } },
        plain('Here\u000B now'),
      ],
    };
    const index = indexText(doc);
    const at = index.text.indexOf('Here');
    const threads: CommentThread[] = [
      {
        id: 't1',
        status: 'open',
        anchor: makeAnchor(index.text, at, at + 4),
        comments: [
          {
            id: 'c1',
            threadId: 't1',
            author: { kind: 'person', name: 'Ana\u0002 Lee' },
            body: 'Odd\u0007 body',
            createdAt: '2026-12-20T10:00:00Z',
          },
        ],
      },
    ];
    const { files, document, text } = await exportParts({ doc, threads, title: 'T\u0003' });
    for (const name of Object.keys(files).filter((n) => /\.(xml|rels)$/.test(n)))
      expect(unsafe(text(name)), name).toEqual([]);
    expect(visible(document)).toContain('a b c\uFFFDd');
    // The comment still lands on its words: replacements keep the text's length.
    expect(document).toMatch(/<w:commentRangeStart[^>]*\/>(?:(?!<w:t).)*<w:t[^>]*>Here/s);
    expect(visible(text('word/comments.xml'))).toContain('Odd  body');
  });

  it('gives an author whose name starts with an emoji whole initials', async () => {
    const doc: PMNode = { type: 'doc', content: [plain('Hello')] };
    const index = indexText(doc);
    const threads: CommentThread[] = [
      {
        id: 't1',
        status: 'open',
        anchor: makeAnchor(index.text, 0, 5),
        comments: [
          {
            id: 'c1',
            threadId: 't1',
            author: { kind: 'person', name: '🙂 Sam' },
            body: 'Hi',
            createdAt: '2026-12-20T10:00:00Z',
          },
        ],
      },
    ];
    const comments = (await exportParts({ doc, threads })).text('word/comments.xml');
    expect(comments).toContain('w:initials="🙂S"');
    expect(unsafe(comments)).toEqual([]);
  });

  it('tracks a suggested picture itself, not only its label', async () => {
    const doc: PMNode = {
      type: 'doc',
      content: [{ type: 'image', attrs: { src: 'a.png', alt: 'New', suggestion: insert } }],
    };
    const { document } = await exportParts({
      doc,
      suggestions: 'tracked',
      readAsset: () => png(40, 20),
    });
    expect(document).toMatch(/<w:ins [^>]*>(?:(?!<\/w:ins>).)*<w:drawing>/s);
  });

  it('tracks the rows of a suggested chart and its caption mark', async () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        {
          type: 'chart',
          attrs: { kind: 'bar', data: 'q,v\nQ1,10', title: 'Sales', suggestion: remove },
        },
      ],
    };
    const { document } = await exportParts({ doc, suggestions: 'tracked' });
    const rows = [...document.matchAll(/<w:tr>(?:(?!<\/w:tr>).)*<\/w:tr>/gs)].map((m) => m[0]);
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r).toMatch(/<w:trPr>(?:(?!<\/w:trPr>).)*<w:del /s);
    const caption = document.match(/<w:p>(?:(?!<\/w:p>).)*Sales(?:(?!<\/w:p>).)*<\/w:p>/s)![0];
    expect(caption).toMatch(/<w:rPr><w:del /);
    expect((await exportParts({ doc })).document).not.toMatch(/<w:(ins|del) /);
  });

  it('tracks a suggested rule as a paragraph and keeps a quote border on a rule', async () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        { type: 'horizontalRule', attrs: { suggestion: insert } },
        { type: 'blockquote', content: [plain('Quoted'), { type: 'horizontalRule' }] },
      ],
    };
    const { document } = await exportParts({ doc, suggestions: 'tracked' });
    const paras = [...document.matchAll(/<w:p>(?:(?!<\/w:p>).)*<\/w:p>/gs)].map((m) => m[0]);
    const rules = paras.filter((x) => x.includes('<w:bottom '));
    expect(rules).toHaveLength(2);
    // The suggested rule's paragraph mark is an insertion, so rejecting it removes the line.
    expect(rules[0]).toMatch(/<w:pPr>(?:(?!<\/w:pPr>).)*<w:rPr><w:ins /s);
    // The rule in the quote keeps the quote's left border beside its own bottom one.
    expect(rules[1]).toMatch(/<w:left /);
  });
});

describe('exportDocx: ninth review', () => {
  /** The list level of each numbered paragraph, in order, with its text. */
  const numbered = (document: string) =>
    [...document.matchAll(/<w:p>(?:(?!<\/w:p>).)*<\/w:p>/gs)]
      .map((m) => m[0])
      .filter((p) => p.includes('<w:numPr>'))
      .map((p) => `${/<w:ilvl w:val="(\d)"/.exec(p)![1]}:${visible(p)}`);

  const para = (text: string): PMNode => ({
    type: 'paragraph',
    content: [{ type: 'text', text }],
  });
  const bullets: PMNode = {
    type: 'bulletList',
    content: [{ type: 'listItem', content: [para('a')] }],
  };
  /** `1.` opening with `first`, then `2. b`. */
  const itemsOpening = (first: PMNode): PMNode => ({
    type: 'doc',
    content: [
      {
        type: 'orderedList',
        attrs: { start: 1 },
        content: [
          { type: 'listItem', content: [first] },
          { type: 'listItem', content: [para('b')] },
        ],
      },
    ],
  });

  it('gives an item that opens with a list its own number', async () => {
    // Markdown gives such an item an empty paragraph first; a doc from JSON need not have one.
    const { document } = await exportParts({ doc: itemsOpening(bullets) });
    expect(numbered(document)).toEqual(['0:', '1:a', '0:b']);
  });

  it('gives an item that opens with a quote holding a list its own number', async () => {
    const { document } = await exportParts({
      doc: itemsOpening({ type: 'blockquote', content: [bullets] }),
    });
    // The list in the quote starts its own levels; the item's number stays on a line above it.
    expect(numbered(document)).toEqual(['0:', '0:a', '0:b']);
  });

  it('keeps an indented table inside the right margin', async () => {
    const { document } = await exportParts({
      md: '- item\n\n  | a | b |\n  |---|---|\n  | 1 | 2 |\n',
    });
    const tblW = /<w:tblW w:type="(\w+)" w:w="(\d+)"\/>/.exec(document)!;
    const ind = /<w:tblInd w:type="dxa" w:w="(\d+)"\/>/.exec(document)!;
    expect(tblW[1]).toBe('dxa');
    expect(Number(tblW[2]) + Number(ind[1])).toBe(9026);
  });

  it('keeps an indented chart table inside the right margin', async () => {
    const { document } = await exportParts({
      md: '> :::chart{title="Rows"}\n> ```csv\n> q,v\n> Q1,1\n> ```\n> :::\n',
    });
    const tblW = /<w:tblW w:type="(\w+)" w:w="(\d+)"\/>/.exec(document)!;
    const ind = /<w:tblInd w:type="dxa" w:w="(\d+)"\/>/.exec(document)!;
    expect(tblW[1]).toBe('dxa');
    expect(Number(tblW[2]) + Number(ind[1])).toBe(9026);
  });
});

describe('exportDocx: tenth review', () => {
  const ins = { type: 'suggestionInsert', attrs: { id: 's1', createdAt: '2026-12-20T10:00:00Z' } };
  const para = (text: string, marks?: PMNode['marks']): PMNode => ({
    type: 'paragraph',
    content: [{ type: 'text', text, ...(marks ? { marks } : {}) }],
  });
  const thread = (doc: PMNode, from: string, to: string, extra: object = {}): CommentThread => {
    const index = indexText(doc);
    const start = index.text.indexOf(from);
    const end = index.text.indexOf(to) + to.length;
    return {
      id: 'c1',
      status: 'open',
      anchor: makeAnchor(index.text, start, end),
      comments: [
        {
          id: 'c1',
          threadId: 'c1',
          author: { kind: 'person', name: 'Ana Lee' },
          body: 'A note',
          createdAt: '2026-12-20T10:00:00Z',
        },
      ],
      ...extra,
    } as CommentThread;
  };

  it('keeps a comment range in order when the row before a left-out row wrote nothing', async () => {
    const cell = (content: PMNode[]): PMNode => ({
      type: 'tableRow',
      content: [{ type: 'tableCell', content }],
    });
    const doc: PMNode = {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [
            { type: 'tableRow', content: [{ type: 'tableHeader', content: [para('H')] }] },
            cell([{ type: 'rawBlock', attrs: { format: 'html', source: '<!-- empty -->' } }]),
            cell([para('Proposed', [ins])]),
            cell([para('After')]),
          ],
        },
      ],
    };
    const { document } = await exportParts({ doc, threads: [thread(doc, 'Proposed', 'After')] });
    expect(document).toContain('<w:commentRangeStart w:id="0"/>');
    expect(document.indexOf('<w:commentRangeStart w:id="0"/>')).toBeLessThan(
      document.indexOf('<w:commentRangeEnd w:id="0"/>'),
    );
  });

  const nested = (): PMNode => ({
    type: 'doc',
    content: [
      {
        type: 'bulletList',
        content: [
          {
            type: 'listItem',
            content: [
              para('Outer'),
              {
                type: 'bulletList',
                attrs: { suggestion: { id: 's1', kind: 'insert' } },
                content: [{ type: 'listItem', content: [para('Inner')] }],
              },
            ],
          },
        ],
      },
    ],
  });

  it('leaves out a nested list suggested as a whole', async () => {
    const { document } = await exportParts({ doc: nested() });
    expect(visible(document)).toContain('Outer');
    expect(visible(document)).not.toContain('Inner');
  });

  it('tracks a nested list suggested as a whole', async () => {
    const { document } = await exportParts({ doc: nested(), suggestions: 'tracked' });
    expect(document).toMatch(/<w:ins [^>]*>(?:(?!<\/w:ins>).)*Inner/s);
  });

  it('tracks the paragraph mark of a task item whose text is a suggestion', async () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        {
          type: 'taskList',
          content: [
            { type: 'taskItem', attrs: { checked: false }, content: [para('New step', [ins])] },
          ],
        },
      ],
    };
    const { document } = await exportParts({ doc, suggestions: 'tracked' });
    const p = [...document.matchAll(/<w:p>(?:(?!<\/w:p>).)*<\/w:p>/gs)]
      .map((m) => m[0])
      .find((x) => x.includes('New step'))!;
    expect(p).toMatch(/<w:rPr><w:ins /);
  });

  it('reads a thread with no status as open, as the canvas does', async () => {
    const doc: PMNode = { type: 'doc', content: [para('Some text')] };
    const t = thread(doc, 'Some', 'text') as Partial<CommentThread>;
    delete t.status;
    const { text } = await exportParts({ doc, threads: [t] as CommentThread[] });
    expect(text('word/comments.xml')).toContain('A note');
  });
});

describe('exportDocx: twelfth review', () => {
  const para = (t: string): PMNode => ({ type: 'paragraph', content: [{ type: 'text', text: t }] });
  const sugg = (kind: 'insert' | 'delete') => ({
    id: 's1',
    kind,
    createdAt: '2026-12-20T10:00:00Z',
  });

  it('resolves reference links and images through their definitions', async () => {
    const { document, text } = await exportParts({
      md: 'Hi [ref link][r], [Short], [col][] and ![ri][img] and [none][x].\n\n[r]: https://a.example/x "T"\n[short]: #sec\n[col]: https://c.example\n[img]: p.png\n\n# Sec\n',
      readAsset: (p) => (p === 'docs/p.png' ? png(30, 20) : null),
    });
    const words = visible(document);
    expect(words).not.toContain('[ref link][r]');
    expect(words).not.toContain('![ri][img]');
    expect(words).toContain('[none][x]');
    const rels = text('word/_rels/document.xml.rels');
    expect(rels).toContain('https://a.example/x');
    expect(rels).toContain('https://c.example');
    expect(document).toMatch(/<w:hyperlink [^>]*w:anchor="_h1"[^>]*>.*?Short<\/w:t>/);
    expect(document).toContain('<pic:pic');
  });

  it('writes a very long code block without overflowing the stack', async () => {
    const code = Array.from({ length: 200_000 }, () => 'x').join('\n');
    const doc: PMNode = {
      type: 'doc',
      content: [
        { type: 'codeBlock', attrs: { language: '' }, content: [{ type: 'text', text: code }] },
      ],
    };
    const bytes = await exportDocx({ path: 'docs/a.md', doc });
    expect(bytes.length).toBeGreaterThan(0);
  }, 60_000);

  it('tracks task boxes, callout labels and lone note labels with their block', async () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        {
          type: 'taskList',
          attrs: { spread: false, ordered: false, start: 1 },
          content: [
            {
              type: 'taskItem',
              attrs: { checked: false, plain: false, suggestion: sugg('insert') },
              content: [para('new step')],
            },
            {
              type: 'taskItem',
              attrs: { checked: false, plain: false },
              content: [
                {
                  type: 'paragraph',
                  content: [
                    {
                      type: 'text',
                      text: 'marked step',
                      marks: [{ type: 'suggestionInsert', attrs: { id: 's2' } }],
                    },
                  ],
                },
              ],
            },
            {
              type: 'taskItem',
              attrs: { checked: true, plain: false, suggestion: sugg('insert') },
              content: [
                {
                  type: 'bulletList',
                  attrs: { spread: false, ordered: false, start: 1 },
                  content: [{ type: 'listItem', attrs: {}, content: [para('inner')] }],
                },
              ],
            },
          ],
        },
        {
          type: 'callout',
          attrs: { kind: 'tip', suggestion: sugg('delete') },
          content: [para('Body')],
        },
        {
          type: 'footnoteDef',
          attrs: { label: 'x', suggestion: sugg('insert') },
          content: [para('Lonely')],
        },
      ],
    };
    const { document } = await exportParts({ doc, suggestions: 'tracked' });
    // Every run of these blocks sits inside a tracked change: none is left loose in a paragraph.
    const loose = [...document.matchAll(/<w:p\b[^]*?<\/w:p>/g)]
      .map((m) => m[0].replace(/<w:(ins|del)\b[^>]*[^/]>[^]*?<\/w:\1>/g, ''))
      .flatMap((p) => [...p.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]));
    expect(loose).not.toContain('☐ ');
    expect(loose).not.toContain('☒ ');
    expect(loose).not.toContain('Tip');
    expect(loose).not.toContain('[x]');
    expect(document).toMatch(/<w:del\b[^>]*>(?:(?!<\/w:del>)[^])*Tip/);
  });
});

describe('exportDocx: thirteenth review', () => {
  const t = (text: string, marks?: PMNode['marks']): PMNode => ({
    type: 'text',
    text,
    ...(marks ? { marks } : {}),
  });
  const para = (...content: PMNode[]): PMNode => ({ type: 'paragraph', content });

  it('writes an inline <br> kept as raw HTML as a line break', async () => {
    const br = (source: string): PMNode => ({
      type: 'rawInline',
      attrs: { format: 'html', source },
    });
    const { document } = await exportParts({
      doc: {
        type: 'doc',
        content: [
          para(t('one'), br('<br>'), t('two'), br('<BR class="x" />'), t('three'), br('<b>')),
        ],
      },
    });
    expect(document).toMatch(/>one<\/w:t>(?:(?!<w:t)[^])*<w:br\/>(?:(?!<w:t)[^])*<w:t[^>]*>two/);
    expect(document).toMatch(/>two<\/w:t>(?:(?!<w:t)[^])*<w:br\/>(?:(?!<w:t)[^])*<w:t[^>]*>three/);
    expect(document.match(/<w:br\/>/g)).toHaveLength(2);
  });

  it('keeps the one footnote reference for the marker in the text, not one in an uncited note', async () => {
    const { document, text } = await exportParts({
      md: 'Start.\n\n[^b]: Uncited, citing[^a] inside.\n\nLater cites[^a].\n\n[^a]: Note A.\n',
    });
    const refs = [...document.matchAll(/<w:footnoteReference w:id="(\d+)"\/>/g)];
    expect(refs).toHaveLength(1);
    expect(document.indexOf('Later cites')).toBeLessThan(refs[0]!.index!);
    expect(text('word/footnotes.xml')).toContain('Note A.');
  });

  it('tracks suggestions in a table inside a footnote', async () => {
    const del = { type: 'suggestionDelete', attrs: { id: 's1', author: 'Claude' } };
    const ins = { type: 'suggestionInsert', attrs: { id: 's2', author: 'Claude' } };
    const cell = (...c: PMNode[]): PMNode => ({ type: 'tableCell', content: [para(...c)] });
    const doc: PMNode = {
      type: 'doc',
      content: [
        para(t('See'), { type: 'footnoteRef', attrs: { label: 'n' } }),
        {
          type: 'footnoteDef',
          attrs: { label: 'n' },
          content: [
            para(t('Note')),
            {
              type: 'table',
              content: [
                { type: 'tableRow', content: [{ type: 'tableHeader', content: [para(t('h'))] }] },
                { type: 'tableRow', content: [cell(t('old', [del]), t('new', [ins]))] },
              ],
            },
          ],
        },
      ],
    };
    const { text } = await exportParts({ doc, suggestions: 'tracked' });
    const notes = text('word/footnotes.xml');
    expect(notes).toMatch(/<w:del\b[^>]*>(?:(?!<\/w:del>)[^])*<w:delText[^>]*>old</);
    expect(notes).toMatch(/<w:ins\b[^>]*>(?:(?!<\/w:ins>)[^])*>new</);
  });

  it('reads a chart from a CSV or TSV path with a query, and from no other file', async () => {
    const files: Record<string, Uint8Array> = {
      'docs/data/sales.csv': new TextEncoder().encode('quarter,revenue\nQ1,10\n'),
      'docs/data/rows.tsv': new TextEncoder().encode('quarter\trevenue, net\nQ2\t12\n'),
      'docs/.env': new TextEncoder().encode('API_KEY=abc123\n'),
    };
    const chart = (src: string): PMNode => ({ type: 'chart', attrs: { src, title: 'Rows' } });
    const { document } = await exportParts({
      doc: {
        type: 'doc',
        content: [chart('data/sales.csv?v=2'), chart('data/rows.tsv#x'), chart('.env')],
      },
      readAsset: (p) => files[p] ?? null,
    });
    const words = visible(document);
    expect(words).toContain('Q1');
    expect(words).toContain('revenue, net');
    expect(words).toContain('Q2');
    expect(words).not.toContain('API_KEY');
  });

  /** A JPEG header: SOI, an APP1 EXIF segment with an Orientation tag, and a SOF0 frame. */
  function jpeg(width: number, height: number, orientation: number, little = false): Uint8Array {
    const tiff = new Uint8Array(26);
    const tv = new DataView(tiff.buffer);
    tiff.set(little ? [0x49, 0x49] : [0x4d, 0x4d]);
    tv.setUint16(2, 42, little);
    tv.setUint32(4, 8, little);
    tv.setUint16(8, 1, little);
    tv.setUint16(10, 0x0112, little);
    tv.setUint16(12, 3, little);
    tv.setUint32(14, 1, little);
    tv.setUint16(18, orientation, little);
    const app1 = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
    const sof = [
      0xff,
      0xc0,
      0,
      11,
      8,
      height >> 8,
      height & 255,
      width >> 8,
      width & 255,
      1,
      1,
      0x11,
      0,
    ];
    const len = app1.length + 2;
    return new Uint8Array([
      0xff,
      0xd8,
      0xff,
      0xe1,
      len >> 8,
      len & 255,
      ...app1,
      ...sof,
      0xff,
      0xd9,
    ]);
  }

  it('turns a photo with an EXIF orientation upright', async () => {
    expect(imageInfo(jpeg(400, 300, 6))).toEqual({
      type: 'jpg',
      width: 300,
      height: 400,
      orientation: 6,
    });
    expect(imageInfo(jpeg(400, 300, 8, true))).toMatchObject({ width: 300, height: 400 });
    expect(imageInfo(jpeg(400, 300, 3))).toMatchObject({ width: 400, height: 300 });
    expect(imageInfo(jpeg(400, 300, 1))).toEqual({ type: 'jpg', width: 400, height: 300 });
    const { document } = await exportParts({
      md: '![Portrait](p.jpg)\n',
      readAsset: (p) => (p === 'docs/p.jpg' ? jpeg(400, 300, 6) : null),
    });
    // The shape keeps the stored 400 x 300 and turns a quarter; the line makes room for 300 x 400.
    expect(document).toContain('<wp:extent cx="3810000" cy="2857500"/>');
    expect(document).toContain('<wp:effectExtent t="476250" r="-476250" b="476250" l="-476250"/>');
    expect(document).toMatch(/<a:xfrm rot="5400000"/);
  });
});

describe('exportDocx: fourteenth review fixes', () => {
  const note = (label: string, body: string): PMNode => ({
    type: 'footnoteDef',
    attrs: { label },
    content: [{ type: 'paragraph', content: [{ type: 'text', text: body }] }],
  });
  const para = (...content: PMNode[]): PMNode => ({ type: 'paragraph', content });
  const ref = (label: string): PMNode => ({ type: 'footnoteRef', attrs: { label } });
  const words = (t: string): PMNode => ({ type: 'text', text: t });

  it.each([
    ['a quote', (d: PMNode): PMNode => ({ type: 'blockquote', content: [d] })],
    [
      'a list item',
      (d: PMNode): PMNode => ({
        type: 'bulletList',
        content: [{ type: 'listItem', content: [para(words('Item')), d] }],
      }),
    ],
    [
      'a callout',
      (d: PMNode): PMNode => ({ type: 'callout', attrs: { kind: 'note' }, content: [d] }),
    ],
  ])('makes a Word footnote of a note defined inside %s', async (_, wrap) => {
    const { document, text } = await exportParts({
      doc: {
        type: 'doc',
        content: [para(words('Text'), ref('1')), wrap(note('1', 'The nested note'))],
      },
    });
    expect(document).toContain('<w:footnoteReference w:id="1"/>');
    expect(visible(document)).not.toContain('The nested note');
    expect(visible(text('word/footnotes.xml'))).toContain('The nested note');
  });

  it('writes the first of two nested notes with one label, and comments on it stay in it', async () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        para(words('Text'), ref('1')),
        { type: 'blockquote', content: [note('1', 'First body')] },
        { type: 'blockquote', content: [note('1', 'Second body')] },
      ],
    };
    const { document, text } = await exportParts({
      doc,
      threads: [
        {
          id: 't1',
          status: 'open',
          anchor: { quote: 'First', prefix: '', suffix: '' },
          comments: [
            {
              id: 't1',
              threadId: 't1',
              author: { kind: 'person', name: 'Ana' },
              body: 'On the note',
              createdAt: '2026-12-19T10:00:00.000Z',
              anchor: { quote: 'First', prefix: '', suffix: '' },
            },
          ],
        } as never,
      ],
    });
    const notes = text('word/footnotes.xml');
    expect(visible(notes)).toContain('First body');
    expect(visible(notes)).not.toContain('Second body');
    expect(notes).toContain('<w:commentRangeStart w:id="0"/>');
    expect(document).not.toContain('<w:commentRangeStart w:id="0"/>');
  });
});

describe('exportDocx: fifteenth review fixes', () => {
  const thread = (id: string, quote: string, prefix = '', suffix = ''): CommentThread => ({
    id,
    status: 'open',
    anchor: { quote, prefix, suffix },
    comments: [
      {
        id,
        threadId: id,
        author: { kind: 'person', name: 'Ana Lee' },
        body: `Note ${id}.`,
        createdAt: '2026-12-20T10:00:00Z',
      },
    ],
  });
  /** Every comment has its start, its end and its reference written, in that order. */
  const expectAllPlaced = (document: string, comments: string, n: number) => {
    expect(comments.match(/<w:comment /g)).toHaveLength(n);
    for (let id = 0; id < n; id++) {
      const start = document.indexOf(`<w:commentRangeStart w:id="${id}"/>`);
      const end = document.indexOf(`<w:commentRangeEnd w:id="${id}"/>`);
      const ref = document.indexOf(`<w:commentReference w:id="${id}"/>`);
      expect(start, `comment ${id} start`).toBeGreaterThanOrEqual(0);
      expect(end, `comment ${id} end`).toBeGreaterThanOrEqual(start);
      expect(ref, `comment ${id} reference`).toBeGreaterThan(end);
    }
  };
  const para = (t: string): PMNode => ({ type: 'paragraph', content: [{ type: 'text', text: t }] });

  it('places a comment on the point at the very end of the text, and the ones after it', async () => {
    const { document, text } = await exportParts({
      md: 'First part.\n\nLast words.\n',
      threads: [thread('a', '', 'Last words.'), thread('b', 'First')],
    });
    expectAllPlaced(document, text('word/comments.xml'), 2);
    // The point comment sits at the end of the last paragraph.
    const last = document.match(/<w:p>(?:(?!<\/w:p>).)*Last words\.(?:(?!<\/w:p>).)*<\/w:p>/s)![0];
    expect(last).toMatch(/Last words\.<\/w:t><\/w:r><w:commentRangeStart w:id="\d"\/>/);
  });

  it('places every comment on a doc with no text', async () => {
    const { document, text } = await exportParts({
      doc: { type: 'doc', content: [{ type: 'paragraph' }] },
      threads: [thread('a', ''), thread('b', 'gone'), thread('c', '')],
    });
    expectAllPlaced(document, text('word/comments.xml'), 3);
  });

  it('writes no label beside a suggested image or rule in tracked mode', async () => {
    const insert = { id: 's1', kind: 'insert' };
    const doc: PMNode = {
      type: 'doc',
      content: [
        { type: 'image', attrs: { src: 'a.png', alt: 'Chart', suggestion: insert } },
        { type: 'horizontalRule', attrs: { suggestion: insert } },
      ],
    };
    const readAsset = () => png(40, 20);
    const tracked = await exportParts({ doc, suggestions: 'tracked', readAsset });
    expect(visible(tracked.document)).not.toMatch(/Image|Rule/);
    // The picture itself is the tracked insertion.
    expect(tracked.document).toMatch(/<w:ins [^>]*>(?:(?!<\/w:ins>).)*<w:drawing>/s);
    // Accepted, the picture is shown with no label either.
    const accepted = await exportParts({ doc, suggestions: 'accepted', readAsset });
    expect(accepted.document).toContain('<w:drawing>');
    expect(visible(accepted.document)).toBe('');
  });

  const link = (href: string): PMNode => ({
    type: 'paragraph',
    content: [{ type: 'text', text: 'see', marks: [{ type: 'link', attrs: { href } }] }],
  });

  it('makes slugs from the heading text this mode shows', async () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 2 },
          content: [
            {
              type: 'text',
              text: 'Old',
              marks: [{ type: 'suggestionDelete', attrs: { id: 's1' } }],
            },
            {
              type: 'text',
              text: 'New',
              marks: [{ type: 'suggestionInsert', attrs: { id: 's2' } }],
            },
            { type: 'text', text: ' plan' },
          ],
        },
        link('#new-plan'),
      ],
    };
    for (const suggestions of ['accepted', 'tracked'] as const) {
      const { document } = await exportParts({ doc, suggestions });
      expect(document, suggestions).toContain('w:anchor="_h1"');
    }
    const original = await exportParts({
      doc: { ...doc, content: [doc.content![0]!, link('#old-plan')] },
    });
    expect(original.document).toContain('w:anchor="_h1"');
  });

  it('gives the slug to the heading shown, not to one left out before it', async () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 2, suggestion: { id: 's1', kind: 'insert' } },
          content: [{ type: 'text', text: 'Intro' }],
        },
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Intro' }] },
        para('Body'),
        link('#intro'),
      ],
    };
    const { document } = await exportParts({ doc });
    // The real heading is the second slug, so its bookmark is _h2, and the link lands on it.
    expect(document).toMatch(/w:name="_h2"[^]*?>Intro</);
    expect(document).toContain('w:anchor="_h2"');
  });
});

describe('exportDocx: sixteenth review', () => {
  const text = (t: string, marks?: PMNode['marks']): PMNode => ({ type: 'text', text: t, marks });
  const insert = [{ type: 'suggestionInsert', attrs: { id: 's_1', author: 'Claude' } }];

  it('writes a footnote for every reference, even one whose note sits in a block left out', async () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [text('See'), { type: 'footnoteRef', attrs: { label: '1' } }],
        },
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [
                { type: 'paragraph', content: [text('Proposed', insert)] },
                { type: 'footnoteDef', attrs: { label: '1' }, content: [] },
              ],
            },
          ],
        },
      ],
    };
    const { document, text: part } = await exportParts({ doc, suggestions: 'original' });
    expect(visible(document)).not.toContain('Proposed');
    // The note was left out with its item, so the marker is a plain label, not a broken reference.
    expect(document).not.toContain('<w:footnoteReference');
    expectNotesWritten(document, part('word/footnotes.xml'));
  });

  it('keeps the text of a raw Markdown block that opens with a reference definition', async () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        {
          type: 'rawBlock',
          attrs: {
            format: 'markdown',
            source: '[a]: https://a.example\n  "A title"\nSome text kept as raw Markdown',
          },
        },
        {
          type: 'rawBlock',
          attrs: { format: 'markdown', source: '[^1]: a note kept raw' },
        },
        { type: 'rawBlock', attrs: { format: 'markdown', source: '[b]: https://b.example' } },
      ],
    };
    const words = visible((await exportParts({ doc })).document);
    expect(words).toContain('Some text kept as raw Markdown');
    expect(words).toContain('[^1]: a note kept raw');
    expect(words).not.toContain('a.example');
    expect(words).not.toContain('A title');
    expect(words).not.toContain('b.example');
  });
});

describe('exportDocx: seventeenth review', () => {
  const t = (text: string, marks?: PMNode['marks']): PMNode => ({
    type: 'text',
    text,
    ...(marks ? { marks } : {}),
  });
  const para = (...content: PMNode[]): PMNode => ({ type: 'paragraph', content });
  const del = { type: 'suggestionDelete', attrs: { id: 's1', author: 'Claude' } };

  it('keeps formulas, breaks, links and note numbers in a table inside a footnote', async () => {
    const cell = (...c: PMNode[]): PMNode => ({ type: 'tableCell', content: [para(...c)] });
    const link = { type: 'link', attrs: { href: 'https://a.example/x' } };
    const doc: PMNode = {
      type: 'doc',
      content: [
        para(t('See'), { type: 'footnoteRef', attrs: { label: 'n' } }),
        {
          type: 'footnoteDef',
          attrs: { label: 'n' },
          content: [
            {
              type: 'table',
              content: [
                { type: 'tableRow', content: [{ type: 'tableHeader', content: [para(t('h'))] }] },
                {
                  type: 'tableRow',
                  content: [
                    cell({ type: 'inlineMath', attrs: { latex: 'E=mc^2' } }),
                    cell(t('a'), { type: 'hardBreak' }, t('b')),
                    cell(
                      t('a'),
                      { type: 'rawInline', attrs: { format: 'html', source: '<br>' } },
                      t('c'),
                    ),
                    cell(t('site', [link]), { type: 'footnoteRef', attrs: { label: 'n' } }),
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    const { text } = await exportParts({ doc });
    const notes = text('word/footnotes.xml');
    expect(notes).toMatch(/<m:oMath>[^]*?>m<[^]*?<m:sSup>[^]*?>c<[^]*?>2</);
    expect(notes).toMatch(/xmlns:m=/);
    expect(notes).toMatch(
      />a<\/w:t><\/w:r><w:r>(?:<w:rPr>(?:(?!<\/w:rPr>)[^])*<\/w:rPr>)?<w:br\/>/,
    );
    expect(notes.match(/<w:br\/>/g)).toHaveLength(2);
    expect(notes).toContain('<w:hyperlink');
    expect(visible(notes)).toContain('site1');
  });

  it('puts the real note reference on a marker that is not a suggested deletion', async () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        para(t('old claim', [del]), { type: 'footnoteRef', attrs: { label: 'a' }, marks: [del] }),
        para(t('new claim'), { type: 'footnoteRef', attrs: { label: 'a' } }),
        para(t('other'), { type: 'footnoteRef', attrs: { label: 'b' } }),
        { type: 'footnoteDef', attrs: { label: 'a' }, content: [para(t('Note A'))] },
        { type: 'footnoteDef', attrs: { label: 'b' }, content: [para(t('Note B'))] },
      ],
    };
    const { document } = await exportParts({ doc, suggestions: 'tracked' });
    const newClaim = document.indexOf('new claim');
    // The deleted marker is a plain number inside its deletion, not the reference.
    expect(document.indexOf('<w:footnoteReference')).toBeGreaterThan(newClaim);
    expect(document.match(/<w:footnoteReference w:id="1"\/>/g)).toHaveLength(1);
    expect(document).toContain('<w:footnoteReference w:id="2"/>');
  });
});

describe('exportDocx: eighteenth review', () => {
  const t = (text: string, marks?: PMNode['marks']): PMNode => ({
    type: 'text',
    text,
    ...(marks ? { marks } : {}),
  });
  const para = (...content: PMNode[]): PMNode => ({ type: 'paragraph', content });

  it('styles text as a link only when Word makes the link live', async () => {
    const { document, text } = await exportParts({
      md: '[setup](setup.md), [gone](#nowhere), [bad](javascript:alert(1)) and [site](https://a.example)\n\n| a |\n| - |\n| [cell](other.md) |\n\n[^1]: | a |\n    | - |\n    | [note](other.md) |\n\nSee[^1].\n',
    });
    const styled = [...document.matchAll(/<w:rStyle w:val="Hyperlink"\/>/g)].length;
    // Only the web link is live and styled.
    expect(styled).toBe(1);
    expect(document).toContain('<w:hyperlink');
    // A table inside a note is written as lines, with the same rule.
    expect(visible(text('word/footnotes.xml'))).toContain('note');
    expect(text('word/footnotes.xml')).not.toContain('w:val="Hyperlink"');
  });

  it('reads and hides a definition whose url is on the next line', async () => {
    const { document, text } = await exportParts({
      md: 'Read [docs][].\n\n[docs]:\n  https://a.example/docs\n',
    });
    expect(text('word/_rels/document.xml.rels')).toContain('Target="https://a.example/docs"');
    expect(visible(document)).not.toContain('[docs]:');
    expect(visible(document)).not.toContain('https://a.example/docs');
  });

  it('numbers notes in heading slugs as the mode shows them', async () => {
    const ins = { type: 'suggestionInsert', attrs: { id: 's1', author: 'Claude' } };
    const doc: PMNode = {
      type: 'doc',
      content: [
        para(t('New', [ins]), { type: 'footnoteRef', attrs: { label: 'a' }, marks: [ins] }),
        {
          type: 'heading',
          attrs: { level: 2 },
          content: [t('Intro'), { type: 'footnoteRef', attrs: { label: 'b' } }],
        },
        para(t('see', [{ type: 'link', attrs: { href: '#intro1' } }])),
        { type: 'footnoteDef', attrs: { label: 'a' }, content: [para(t('A'))] },
        { type: 'footnoteDef', attrs: { label: 'b' }, content: [para(t('B'))] },
      ],
    };
    const { document } = await exportParts({ doc, suggestions: 'original' });
    expect(document).toMatch(/<w:hyperlink [^>]*w:anchor="_h1"/);
  });

  it('writes pictures given as HTML, in a block and inline', async () => {
    const assets: Record<string, Uint8Array> = { 'docs/arch.png': png(400, 200) };
    const { document } = await exportParts({
      md: '<p align="center"><img src="arch.png" alt="Architecture" width="500"></p>\n\nInline <img alt=\'Logo\' src="arch.png"> here and <img src="missing.png" alt="Gone">.\n',
      readAsset: (p) => assets[p] ?? null,
    });
    expect(document.match(/<w:drawing>/g)).toHaveLength(2);
    expect(document).toContain('descr="Architecture"');
    expect(visible(document)).toContain('Gone');
  });
});

describe('exportDocx: nineteenth review', () => {
  const para = (text: string): PMNode => ({ type: 'paragraph', content: [{ type: 'text', text }] });
  const raw = (source: string): PMNode => ({ type: 'rawBlock', attrs: { format: 'html', source } });
  const comment = (anchor: CommentThread['anchor']): CommentThread => ({
    id: 'c1',
    status: 'open',
    anchor,
    comments: [
      {
        id: 'c1',
        threadId: 'c1',
        author: { kind: 'person', name: 'Ana Lee' },
        body: 'A note',
        createdAt: '2026-12-20T10:00:00Z',
      },
    ],
  });

  it('numbers an item once when its HTML block opens with a picture', async () => {
    const assets: Record<string, Uint8Array> = { 'docs/a.png': png(40, 20) };
    const item = (content: PMNode[]): PMNode => ({ type: 'listItem', content });
    const doc: PMNode = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Top' }] },
        {
          type: 'orderedList',
          attrs: { start: 1 },
          content: [
            item([raw('<!-- a --><img src="a.png" alt="A"><h3>Step</h3>')]),
            item([para('next')]),
          ],
        },
      ],
    };
    const { document } = await exportParts({
      doc,
      readAsset: (p) => assets[p] ?? null,
      threads: [comment({ quote: 'Top', prefix: '', suffix: '' })],
    });
    expect(document.match(/<w:numPr>/g)).toHaveLength(2);
  });

  it('keeps a comment on an HTML block open past its picture', async () => {
    const assets: Record<string, Uint8Array> = { 'docs/a.png': png(40, 20) };
    const doc: PMNode = {
      type: 'doc',
      content: [para('Before'), raw('<img src="a.png" alt="A"><p>Caption text</p>'), para('After')],
    };
    const index = indexText(doc);
    const at = index.text.indexOf('\uFFFC');
    const { document } = await exportParts({
      doc,
      readAsset: (p) => assets[p] ?? null,
      threads: [comment(makeAnchor(index.text, at, at + 1))],
    });
    const end = document.indexOf('<w:commentRangeEnd w:id="0"/>');
    expect(end).toBeGreaterThan(document.indexOf('Caption text'));
    expect(end).toBeLessThan(document.indexOf('After'));
  });

  it('gives tracked changes ids no comment uses', async () => {
    const ins = { type: 'suggestionInsert', attrs: { id: 's1', author: 'Claude' } };
    const doc: PMNode = {
      type: 'doc',
      content: [
        para('One two'),
        { type: 'paragraph', content: [{ type: 'text', text: 'new', marks: [ins] }] },
      ],
    };
    const a = comment({ quote: 'One', prefix: '', suffix: '' });
    const b = { ...comment({ quote: 'two', prefix: '', suffix: '' }), id: 'c2' };
    b.comments = [{ ...b.comments[0]!, id: 'c2', threadId: 'c2' }];
    const { document } = await exportParts({ doc, threads: [a, b], suggestions: 'tracked' });
    expect(document).toContain('<w:commentRangeStart w:id="1"/>');
    expect(document).toMatch(/<w:ins\b/);
  });
});

describe('exportDocx: twentieth review', () => {
  const para = (words: string): PMNode => ({
    type: 'paragraph',
    content: [{ type: 'text', text: words }],
  });
  const code: PMNode = {
    type: 'codeBlock',
    attrs: { language: 'sh' },
    content: [{ type: 'text', text: 'make test' }],
  };
  const quote: PMNode = { type: 'blockquote', content: [para('Quoted step')] };

  it('keeps the box of a task item that opens with a code block or a quote', async () => {
    for (const [first, words] of [
      [code, 'make test'],
      [quote, 'Quoted step'],
    ] as const) {
      for (const checked of [false, true]) {
        const doc: PMNode = {
          type: 'doc',
          content: [
            {
              type: 'taskList',
              attrs: { ordered: true, start: 1 },
              content: [
                { type: 'taskItem', attrs: { checked }, content: [first] },
                { type: 'taskItem', attrs: { checked: false }, content: [para('Next')] },
              ],
            },
          ],
        };
        const { document } = await exportParts({ doc });
        const box = checked ? '☒' : '☐';
        const text = visible(document);
        expect(text.indexOf(box)).toBeLessThan(text.indexOf(words));
        // The item is numbered once, on the box's line, so the next item is the second.
        const paras = [...document.matchAll(/<w:p>(?:(?!<\/w:p>).)*<\/w:p>/gs)].map((m) => m[0]);
        const numbered = paras.filter((x) => x.includes('<w:numPr>'));
        expect(numbered).toHaveLength(2);
        expect(numbered[0]).toContain(box);
        expect(numbered[0]).not.toContain(words);
      }
    }
  });
});

describe('exportDocx: twenty-first review', () => {
  const t = (text: string, marks?: PMNode['marks']): PMNode => ({
    type: 'text',
    text,
    ...(marks ? { marks } : {}),
  });
  const para = (...content: PMNode[]): PMNode => ({ type: 'paragraph', content });
  const del = { type: 'suggestionDelete', attrs: { id: 's1', author: 'Claude' } };

  it('numbers notes by the first marker shown when a suggested deletion is plain text', async () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        para(t('old claim', [del]), { type: 'footnoteRef', attrs: { label: 'a' }, marks: [del] }),
        para(t('other'), { type: 'footnoteRef', attrs: { label: 'b' } }),
        para(t('again'), { type: 'footnoteRef', attrs: { label: 'a' } }),
        { type: 'footnoteDef', attrs: { label: 'a' }, content: [para(t('Note A'))] },
        { type: 'footnoteDef', attrs: { label: 'b' }, content: [para(t('Note B'))] },
      ],
    };
    const { document } = await exportParts({ doc, suggestions: 'original' });
    const other = document.indexOf('other');
    // On disk the deleted text is still there, so note A is cited first and is note 1.
    expect(document.indexOf('<w:footnoteReference w:id="1"/>')).toBeLessThan(other);
    expect(document.indexOf('<w:footnoteReference w:id="2"/>')).toBeGreaterThan(other);
  });

  it('writes block atoms in a table inside a footnote as text', async () => {
    const cell = (...c: PMNode[]): PMNode => ({ type: 'tableCell', content: c });
    const doc: PMNode = {
      type: 'doc',
      content: [
        para(t('See'), { type: 'footnoteRef', attrs: { label: 'n' } }),
        {
          type: 'footnoteDef',
          attrs: { label: 'n' },
          content: [
            {
              type: 'table',
              content: [
                {
                  type: 'tableRow',
                  content: [
                    cell({ type: 'image', attrs: { src: 'gone.png', alt: 'Revenue chart' } }),
                    cell({ type: 'blockMath', attrs: { latex: 'x^2' } }),
                    cell({ type: 'chart', attrs: { title: 'Sales by month' } }),
                    cell({ type: 'embed', attrs: { title: 'Prototype' } }),
                    cell({
                      type: 'rawBlock',
                      attrs: { format: 'html', source: '<b>Raw words</b>' },
                    }),
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    const { text } = await exportParts({ doc });
    const notes = visible(text('word/footnotes.xml'));
    expect(notes).toContain('Image: Revenue chart');
    expect(notes).toContain('x^2');
    expect(notes).toContain('Chart: Sales by month');
    expect(notes).toContain('Embedded page: Prototype');
    expect(notes).toContain('Raw words');
  });

  it('matches note labels without regard to case or spacing', async () => {
    const { document, text } = await exportParts({
      md: 'See this.[^Note]\n\n[^note]: The detail.\n',
    });
    expect(document.match(/<w:footnoteReference w:id="\d+"\/>/g)).toHaveLength(1);
    expect(visible(text('word/footnotes.xml'))).toContain('The detail.');
    expect(visible(document)).not.toContain('[Note]');
    expect(visible(document)).not.toContain('The detail.');
  });

  it('counts note numbers in heading slugs by normalized label', async () => {
    const { document } = await exportParts({
      md: 'First[^A].\n\n## Head[^a]\n\n[see](#head1)\n\n[^a]: Note.\n',
    });
    // `#head1` is the heading's anchor on the git host: both markers are note 1.
    expect(document).toMatch(/<w:hyperlink [^>]*w:anchor="_h1"/);
  });
});

describe('exportDocx: twenty-second review', () => {
  const para = (text: string): PMNode => ({
    type: 'paragraph',
    content: [{ type: 'text', text }],
  });
  const cell = (...c: PMNode[]): PMNode => ({ type: 'tableCell', content: c });
  const row = (...c: PMNode[]): PMNode => ({ type: 'tableRow', content: c });
  const table = (...r: PMNode[]): PMNode => ({ type: 'table', content: r });

  it('sizes a table or chart in a table cell to that cell', async () => {
    const inner = table(row(cell(para('x')), cell(para('y'))));
    const chart: PMNode = { type: 'chart', attrs: { data: 'a,b\n1,2', title: 'C' } };
    const doc: PMNode = {
      type: 'doc',
      content: [table(row(cell(inner), cell(chart), cell(para('z'))))],
    };
    const { document } = await exportParts({ doc });
    const widths = [...document.matchAll(/<w:tblW w:type="dxa" w:w="(\d+)"\/>/g)].map((m) =>
      Number(m[1]),
    );
    // The outer table takes the page; each table in a cell fits a third of it.
    expect(widths[0]).toBe(9026);
    expect(widths.length).toBe(3);
    for (const w of widths.slice(1)) expect(w).toBeLessThanOrEqual(Math.floor(9026 / 3));
    const grid = [...document.matchAll(/<w:gridCol w:w="(\d+)"\/>/g)].map((m) => Number(m[1]));
    expect(Math.max(...grid.slice(3))).toBeLessThanOrEqual(Math.floor(9026 / 3));
  });

  it('gives a long word the room it needs, and turns a right-to-left table round', async () => {
    const words = ['Responsibility', 'a', 'b', 'c', 'd', 'e', 'f', 'g'];
    const { document } = await exportParts({
      doc: { type: 'doc', content: [table(row(...words.map((w) => cell(para(w)))))] },
    });
    const grid = [...document.matchAll(/<w:gridCol w:w="(\d+)"\/>/g)].map((m) => Number(m[1]));
    expect(grid[0]).toBeGreaterThan(1900);
    expect(grid.reduce((a, b) => a + b)).toBeLessThanOrEqual(9026);
    expect(document).not.toContain('<w:bidiVisual');
    // No room for every long word: smaller letters, and still the whole width.
    const long = Array.from({ length: 7 }, () => cell(para('Responsibilities')));
    const tight = await exportParts({ doc: { type: 'doc', content: [table(row(...long))] } });
    expect(Number(/<w:sz w:val="(\d+)"/.exec(tight.document)![1])).toBeLessThan(18);
    // Two tables in a row stay two.
    const two = await exportParts({
      doc: { type: 'doc', content: [table(row(cell(para('a')))), table(row(cell(para('b'))))] },
    });
    expect(two.document).toMatch(/<\/w:tbl><w:p>.*?<\/w:p><w:tbl>/s);
    const hebrew = await exportParts({
      doc: { type: 'doc', content: [table(row(cell(para('שם')), cell(para('גיל'))))] },
    });
    expect(hebrew.document).toContain('<w:bidiVisual');
  });

  it('keeps a comment on a table in a table inside a footnote', async () => {
    const def: PMNode = {
      type: 'footnoteDef',
      attrs: { label: 'a' },
      content: [table(row(cell(para('outer'), table(row(cell(para('deep words')))))))],
    };
    const doc: PMNode = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Text' },
            { type: 'footnoteRef', attrs: { label: 'a' } },
          ],
        },
        def,
      ],
    };
    const index = indexText(doc);
    const start = index.text.indexOf('deep');
    const t: CommentThread = {
      id: 'c1',
      status: 'open',
      anchor: makeAnchor(index.text, start, start + 'deep words'.length),
      comments: [
        {
          id: 'c1',
          threadId: 'c1',
          author: { kind: 'person', name: 'Ana Lee' },
          body: 'A note',
          createdAt: '2026-12-20T10:00:00Z',
        },
      ],
    } as CommentThread;
    const { text } = await exportParts({ doc, threads: [t] });
    const notes = text('word/footnotes.xml');
    expect(notes.match(/<w:commentRangeStart w:id="0"\/>/g)).toHaveLength(1);
    expect(notes.match(/<w:commentRangeEnd w:id="0"\/>/g)).toHaveLength(1);
    expect(notes.match(/<w:commentReference w:id="0"\/>/g)).toHaveLength(1);
  });
});

describe('exportDocx: third export review', () => {
  it('ends a comment at --!> as the HTML parser does', async () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        {
          type: 'rawBlock',
          attrs: {
            format: 'html',
            source: '<!-- a --!><p>Visible <a href="https://x.example">x</a></p>',
          },
        },
      ],
    };
    expect(visible((await exportParts({ doc })).document)).toContain('Visible');
  });
});
