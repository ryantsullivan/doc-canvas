import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  findAnchor,
  indexText,
  makeAnchor,
  parseMarkdown,
  type CommentFile,
  type CommentThread,
  type PMNode,
} from '@doc-canvas/core';
import {
  check,
  exportHtml,
  parseCsv,
  foldReview,
  parseReview,
  REVIEW_LIMITS,
  renderExport,
  headingSlugs,
  sanitizeHtml,
  safeHref,
  sanitizeTag,
  settleSuggestions,
  settledView,
  type HtmlExportInput,
  type ReviewFile,
} from '../src/index.js';

const fixture = readFileSync(
  join(import.meta.dirname, '../../core/test/fixtures/basics.md'),
  'utf8',
);
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
const assets: Record<string, Uint8Array> = {
  'docs/img.png': PNG,
  'docs/docs/img.png': PNG,
  'docs/expense.canvas/diagrams/flow.svg': SVG,
};

const PART = ':::embed{src="../costs.sheet" kind=sheet view="Costs!A1:B2"}\n:::\n';

function exportOf(md: string, extra: Partial<HtmlExportInput> = {}) {
  const { doc, frontmatter } = parseMarkdown(md);
  return renderExport({
    doc,
    frontmatter,
    path: 'docs/expense.md',
    readAsset: (p) => assets[p] ?? null,
    exportedAt: '2026-12-20T00:00:00.000Z',
    exportId: 'test',
    ...extra,
  });
}

/** The article only, without the page script and data. */
const article = (html: string) => html.slice(html.indexOf('<article'), html.indexOf('</article>'));

function thread(id: string, quote: string, status: 'open' | 'resolved' = 'open'): CommentThread {
  const first: CommentFile = {
    id,
    threadId: id,
    author: { kind: 'person', name: 'Ana' },
    body: 'Is this right?',
    createdAt: '2026-12-19T10:00:00.000Z',
    anchor: { quote, prefix: '', suffix: '' },
    status,
  };
  return { id, status, anchor: first.anchor!, comments: [first] };
}

const suggested: PMNode = {
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: 'Ship in ' },
        {
          type: 'text',
          text: 'March',
          marks: [
            { type: 'suggestionInsert', attrs: { id: 's1', author: 'Claude', reason: 'Roadmap' } },
          ],
        },
        {
          type: 'text',
          text: 'May',
          marks: [
            { type: 'suggestionDelete', attrs: { id: 's1', author: 'Claude', reason: 'Roadmap' } },
          ],
        },
        { type: 'text', text: '.' },
      ],
    },
    {
      type: 'codeBlock',
      attrs: {
        language: 'sh',
        suggestion: {
          id: 's2',
          kind: 'insert',
          author: 'Claude',
          reason: 'Example',
          createdAt: '',
        },
      },
      content: [{ type: 'text', text: 'make test' }],
    },
    { type: 'paragraph', content: [{ type: 'text', text: 'End.' }] },
  ],
};

describe('exportHtml: a self-contained page', () => {
  const r = exportOf(fixture);
  const body = article(r.html);

  it('loads nothing from the network', () => {
    expect(r.html).toContain(
      `Content-Security-Policy" content="default-src 'none'; img-src data:;`,
    );
    expect(r.html).not.toMatch(/<(?:img|script|link|iframe)[^>]+(?:src|href)="(?:https?:)?\/\//i);
    expect(r.html).not.toMatch(/<link\b/i);
    expect(body).toMatch(/<img src="data:image\/png;base64,[^"]+" alt="A diagram">/);
    expect(body).toMatch(/<img src="data:image\/svg\+xml;base64,[^"]+" alt="Flow of approvals">/);
  });

  it('gives headings the git host anchors and renders every block', () => {
    expect(body).toContain('<h1 id="expense-approvals" data-o="0">Expense approvals</h1>');
    expect(body).toContain('<h2 id="lists"');
    expect(body).toContain('<math xmlns="http://www.w3.org/1998/Math/MathML" display="block">');
    expect(body).toContain('class="dc-callout dc-callout-warning" role="note"');
    expect(body).toContain('<details class="dc-details"><summary');
    expect(body).toContain('<input type="checkbox" disabled checked aria-label="Done" data-ui>');
    expect(body).toContain('<th scope="col" style="text-align:right">');
    expect(body).toContain('<figcaption>Revenue by quarter</figcaption>');
    expect(body).toContain('<td>Q2</td><td>12</td>');
    expect(body).toContain('<mark class="dc-hl">highlighted</mark>');
    expect(body).toContain('<a href="https://example.com" title="Title" class="dc-ext"');
    expect(r.html).toContain('<title>Expense approvals</title>');
  });

  it('numbers footnotes and lists them at the end with a way back', () => {
    expect(body).toContain('<a href="#fn:1" id="fnref:1" aria-label="Note 1">1</a>');
    expect(body).toMatch(
      /<section class="dc-footnotes"[^>]*>.*<li id="fn:1" value="1"><p[^>]*>The note\.<\/p>/s,
    );
    expect(body).toContain('href="#fnref:1"');
    // The reference definition is read, not shown.
    expect(body).not.toContain('[ref]:');
  });

  it('draws a chart with the given renderer', () => {
    const svg = exportOf(fixture, {
      renderChart: () => '<svg xmlns="http://www.w3.org/2000/svg"/>',
    });
    expect(article(svg.html)).toMatch(/dc-chart"[^>]*><img src="data:image\/svg\+xml;base64,/);
    // Its title is in the picture, so it is not written again.
    expect(article(svg.html)).not.toContain('<figcaption');
  });

  it('reads chart rows only from a CSV or TSV file', () => {
    const files: Record<string, Uint8Array> = {
      'docs/rows.csv': Buffer.from('quarter,revenue\nQ1,10\n'),
      'docs/.env': Buffer.from('API_KEY=abc123\n'),
    };
    const md = (src: string) => `:::chart{src="${src}" title="Rows"}\n:::\n`;
    const csv = exportOf(md('rows.csv'), { readAsset: (p) => files[p] ?? null });
    expect(article(csv.html)).toContain('<td>Q1</td>');
    const env = exportOf(md('.env'), { readAsset: (p) => files[p] ?? null });
    expect(article(env.html)).not.toContain('API_KEY');
    expect(article(env.html)).toContain('not included in this copy');
  });

  it('reads a TSV chart source with tabs', () => {
    const files: Record<string, Uint8Array> = {
      'docs/rows.tsv': Buffer.from('quarter\trevenue\nQ1\t10,5\n'),
    };
    const r = exportOf(':::chart{src="rows.tsv" title="Rows"}\n:::\n', {
      readAsset: (p) => files[p] ?? null,
    });
    const b = article(r.html);
    expect(b).toContain('<th scope="col">quarter</th><th scope="col">revenue</th>');
    expect(b).toContain('<td>Q1</td><td>10,5</td>');
  });

  it('nests no link inside a raw HTML link', () => {
    const fn = article(
      exportOf('<a href="https://x.example">see[^1] more</a>\n\n[^1]: Note.\n').html,
    );
    expect(fn).not.toMatch(/<a [^>]*>(?:(?!<\/a>).)*<a /s);
    expect(fn).toContain('id="fnref:1"');
    const ref = article(
      exportOf('<a href="https://x.example">a [ref][r] b</a>\n\n[r]: https://example.com/r\n').html,
    );
    expect(ref).not.toMatch(/<a [^>]*>(?:(?!<\/a>).)*<a /s);
    expect(ref).toContain('ref');
  });

  it('hides only reference definitions, never other raw Markdown', () => {
    const raw = (source: string) =>
      exportOf('x\n', {
        doc: {
          type: 'doc',
          content: [{ type: 'rawBlock', attrs: { format: 'markdown', source } }],
        },
      });
    const indented = article(raw('  some indented text\n  and more').html);
    expect(indented).toContain('<pre');
    expect(indented).toContain('some indented text');
    const defs = article(raw('[a]: https://example.com\n  "A title"\n[b]: /b').html);
    expect(defs).toContain('<div hidden');
    expect(defs).not.toContain('example.com');
  });

  it('inlines an image only when its bytes are an image, whatever its name', () => {
    const files: Record<string, Uint8Array> = {
      'docs/.env': Buffer.from('API_KEY=abc123\n'),
      'docs/logo.svg': Buffer.from(
        '<?xml version="1.0"?>\n<!-- logo -->\n<svg xmlns="http://www.w3.org/2000/svg"/>',
      ),
    };
    const r = exportOf(
      '![a](.env#x.svg) ![b](.env?.svg) <img src=".env#.svg" alt="c">\n\n![logo](logo.svg)\n',
      {
        readAsset: (p) => files[p] ?? null,
      },
    );
    const b = article(r.html);
    const leaked = Buffer.from('API_KEY=abc123\n').toString('base64');
    expect(r.html).not.toContain(leaked);
    expect(b.match(/data:image\/svg\+xml;base64,/g)).toHaveLength(1);
  });

  it('inlines an SVG that opens with a long comment', () => {
    const svg = Buffer.from(
      `<?xml version="1.0"?>\n<!-- ${'licence text '.repeat(200)} -->\n<svg xmlns="http://www.w3.org/2000/svg"/>`,
    );
    const r = exportOf('![Logo](logo.svg)\n', {
      readAsset: (p) => (p === 'docs/logo.svg' ? svg : null),
    });
    expect(article(r.html)).toContain('src="data:image/svg+xml;base64,');
  });

  it('keeps the first of two notes with one label, and still shows the second', () => {
    const r = exportOf('Text.[^1]\n\n[^1]: First.\n\n[^1]: Second.\n', {
      threads: [thread('c_dup01', 'Second.')],
    });
    const b = article(r.html);
    expect(b).toMatch(/<li id="fn:1" value="1"><p[^>]*>First\.<\/p>/);
    expect(b).toMatch(
      /<aside class="dc-fn-dup"[^>]*><p[^>]*><mark class="dc-comment" data-thread="c_dup01">Second\.<\/mark>/,
    );
  });

  it('matches note labels without regard to case', () => {
    const b = article(exportOf('See this.[^Note]\n\n[^note]: The detail.\n').html);
    expect(b).toContain('<a href="#fn:1" id="fnref:1" aria-label="Note 1">1</a>');
    expect(b).toMatch(/<li id="fn:1" value="1"><p[^>]*>The detail\.<\/p>/);
    expect(b).not.toContain('This note is missing.');
    expect(b).not.toContain('value="2"');
    // The heading slug counts the same note, as `check` does.
    expect(headingSlugs(parseMarkdown('## Intro[^A]\n\nx[^a]\n\n[^a]: n\n').doc)).toEqual([
      'intro1',
    ]);
  });

  it('reads tag names and callout kinds from their own tables only', () => {
    for (const tag of ['constructor', '__proto__', 'toString']) {
      expect(sanitizeTag(`<${tag} class="a">`)).toBeNull();
      expect(sanitizeTag(`<${tag}>`)).toBeNull();
      const html = sanitizeHtml(`<${tag} class="a">hi</${tag}>`);
      expect(html).not.toContain(`<${tag}`);
      expect(html).toContain('hi');
    }
    const r = exportOf('x\n', {
      doc: {
        type: 'doc',
        content: [
          {
            type: 'rawBlock',
            attrs: { format: 'html', source: '<constructor x>hi</constructor>' },
          },
          {
            type: 'callout',
            attrs: { kind: 'constructor' },
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Body' }] }],
          },
        ],
      },
    });
    const b = article(r.html);
    expect(b).not.toContain('native code');
    expect(b).toContain('dc-callout-note');
  });

  it('keeps CSV rows whose cells are all empty', () => {
    expect(parseCsv(',\n1,2')).toEqual([
      ['', ''],
      ['1', '2'],
    ]);
    expect(parseCsv('a,b\n,,\n""\n\n1,2\n')).toEqual([['a', 'b'], ['', '', ''], [''], ['1', '2']]);
    const r = exportOf('x\n', {
      doc: { type: 'doc', content: [{ type: 'chart', attrs: { data: ',\n1,2', title: 'Rows' } }] },
    });
    expect(article(r.html)).toContain('<tbody><tr><td>1</td><td>2</td></tr></tbody>');
  });

  it('marks a suggested note in the Notes list, with no empty box in the text', () => {
    const noted = (kind: 'insert' | 'delete') => {
      const { doc } = parseMarkdown('Text.[^1]\n\n[^1]: The note.\n');
      const def = doc.content!.find((n) => n.type === 'footnoteDef')!;
      def.attrs = { ...def.attrs, suggestion: { id: 's_n', kind, author: 'Claude' } };
      return doc;
    };
    for (const kind of ['insert', 'delete'] as const) {
      const b = article(exportOf('x\n', { doc: noted(kind) }).html);
      const tag = kind === 'insert' ? 'ins' : 'del';
      expect(b).toMatch(
        new RegExp(
          `<li id="fn:1" value="1" class="dc-sugg-block dc-${tag}" data-suggestion="s_n"[^>]*>.*The note\\.`,
          's',
        ),
      );
      expect(b).not.toMatch(/<div class="dc-sugg-block[^"]*"[^>]*><\/div>/);
    }
    // Settled, the note is the file's (original) or the proposal's (accepted), with no marks.
    const kept = article(exportOf('x\n', { doc: noted('delete'), suggestions: 'original' }).html);
    expect(kept).toContain('The note.');
    expect(kept).not.toContain('dc-sugg-block');
    const gone = article(exportOf('x\n', { doc: noted('delete'), suggestions: 'accepted' }).html);
    expect(gone).not.toContain('The note.');
    expect(gone).toContain('This note is missing.');
    const added = article(exportOf('x\n', { doc: noted('insert'), suggestions: 'accepted' }).html);
    expect(added).toContain('The note.');
    expect(added).not.toContain('dc-sugg-block');
  });

  it('reads comments and style bodies in one pass, whichever starts first', () => {
    const html = (source: string) =>
      sanitizeHtml(source, { image: () => null, headingIds: ['shown'] });
    expect(html('<style>p::before{content:"<!--"}</style><p>Shown text</p>')).toContain(
      'Shown text',
    );
    expect(html('<!-- <script> --><p>After</p>')).toContain('After');
    expect(html('<p>a</p><!-- hidden <p>b</p>')).not.toContain('b</p>');
  });

  it('inlines a file as an image only when its whole signature matches', () => {
    const files: Record<string, Uint8Array> = {
      'docs/notes.txt': Buffer.from('RIGHT = 1\nWEBSITE = x\n'),
      'docs/jp.txt': Buffer.from([0xff, 0xd8, 0x41, 0x42]),
      'docs/real.webp': Buffer.from('RIFF\x00\x00\x00\x00WEBPVP8 ', 'latin1'),
    };
    const r = exportOf('![a](notes.txt) ![b](jp.txt) ![c](real.webp)\n', {
      readAsset: (p) => files[p] ?? null,
    });
    const b = article(r.html);
    expect(b.match(/data:image\//g)).toHaveLength(1);
    expect(b).toContain('data:image/webp;base64,');
  });

  it('inlines an SVG with a stylesheet instruction and an internal doctype subset', () => {
    const svg = Buffer.from(
      '<?xml version="1.0"?><?xml-stylesheet href="a.css"?>' +
        '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x.dtd" [<!ENTITY ns "http://ns.example">]>' +
        '<svg xmlns="http://www.w3.org/2000/svg"/>',
    );
    const r = exportOf('![Logo](logo.svg)\n', {
      readAsset: (p) => (p === 'docs/logo.svg' ? svg : null),
    });
    expect(article(r.html)).toContain('src="data:image/svg+xml;base64,');
  });

  it('closes abrupt comments at once', () => {
    const html = (source: string) => sanitizeHtml(source, { image: () => null });
    expect(html('<!--><p>Shown text</p>')).toContain('Shown text');
    expect(html('<!---><p>Also shown</p>')).toContain('Also shown');
  });

  it('ends a comment at --!> as the HTML parser does', () => {
    const html = (source: string) => sanitizeHtml(source, { image: () => null });
    expect(html('<!-- a --!><p>Visible <a href="/Users/me/x">x</a></p>')).toContain('Visible');
    expect(html('<!-- a --!> b --><p>Shown</p>')).toContain(' b --&gt;');
  });

  it('marks raw HTML links to other sites as Markdown links are', () => {
    const r = exportOf('A <a href="https://x.example">site</a> and <a href="other.md">doc</a>.\n');
    const b = article(r.html);
    expect(b).toContain('<a href="https://x.example" class="dc-ext" rel="noopener noreferrer">');
    expect(b).toContain('<a href="other.md">');
    expect(r.html).toContain('a.dc-ext[href^="http"]::after');
  });

  it('puts a comment on a diagram part on that diagram', () => {
    const t = thread('c_part', '');
    t.anchor = {
      quote: '',
      prefix: '',
      suffix: '',
      part: { diagram: 'flow', name: 'db', text: 'Database' },
    };
    const gone = thread('c_gone', '');
    gone.anchor = { quote: '', prefix: '', suffix: '', part: { diagram: 'nope', name: 'x' } };
    const r = exportOf(fixture, { threads: [t, gone] });
    const fig = article(r.html).match(/<figure[^>]*dc-diagram[^>]*>/)![0];
    expect(fig).toContain('dc-comment-block');
    expect(fig).toContain('data-thread="c_part"');
    const o = Number(/data-o="(\d+)"/.exec(fig)![1]);
    expect(r.data.positions.c_part).toBe(o);
    expect(r.data.positions.c_gone).toBeNull();
  });

  it('writes only left, center or right as a cell alignment', () => {
    const cell = (align: string) => ({
      type: 'tableCell',
      attrs: { align },
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }],
    });
    const r = exportOf('x\n', {
      doc: {
        type: 'doc',
        content: [
          {
            type: 'table',
            content: [
              { type: 'tableRow', content: [cell('center'), cell('left;position:fixed;inset:0')] },
            ],
          },
        ],
      },
    });
    const b = article(r.html);
    expect(b).toContain('style="text-align:center"');
    expect(b).not.toContain('position:fixed');
  });

  it('writes the raw ids that check accepts, on semantic tags too', () => {
    const md = '<section id="intro">\n\nHello.\n\n</section>\n\n[see](#intro)\n';
    const b = article(exportOf(md).html);
    expect(b).toContain('<section id="intro">');
    expect(b).toContain('href="#intro"');
    expect(
      check({ doc: parseMarkdown(md).doc, path: 'docs/expense.md' }).findings.map((f) => f.rule),
    ).not.toContain('broken-link');
    // An image the copy cannot carry keeps its id on the alt text.
    const img = article(exportOf('<img id="pic" src="gone.png" alt="Gone">\n').html);
    expect(img).toContain('<span class="dc-alt" id="pic">Gone</span>');
  });

  it('reads a tag whole when a quoted value holds a >', () => {
    const files: Record<string, Uint8Array> = { 'docs/p.png': PNG };
    const r = exportOf(
      '<h2 title="a > b">Intro</h2>\n\n<p><img alt="x > y" src="p.png"></p>\n\n[go](#intro)\n',
      { readAsset: (p) => files[p] ?? null },
    );
    const b = article(r.html);
    expect(b).toContain('<h2 id="intro">Intro</h2>');
    expect(b).toMatch(/<img (?=[^>]*alt="x &gt; y")(?=[^>]*src="data:image\/png;base64,)/);
    expect(b).not.toContain('b&quot;&gt;');
    expect(
      check({
        doc: parseMarkdown('<h2 title="a > b">Intro</h2>\n\n[go](#intro)\n').doc,
        path: 'docs/a.md',
      }).findings,
    ).toEqual([]);
  });

  it('shows a raw link inside a raw link as text, keeping the outer link whole', () => {
    const inline = article(
      exportOf('Say <a href="/x">one <a href="/y" id="inner">two</a> three</a> end.\n').html,
    );
    expect(inline.match(/<a /g)).toHaveLength(1);
    expect(inline).toContain('&lt;a href=&quot;/y&quot; id=&quot;inner&quot;&gt;');
    expect(inline).toMatch(
      /<a href="\/x">one .*two.*&lt;\/a&gt;.* three<span data-atom><\/span><\/a>/,
    );
    expect(inline).not.toContain('id="inner"');
    const block = article(
      exportOf('<p><a href="/x">one <a href="/y" id="inner">two</a> three</a></p>\n').html,
    );
    expect(block.match(/<a /g)).toHaveLength(1);
    expect(block).toMatch(/<a href="\/x"[^>]*>one &lt;a[^<]*two&lt;\/a&gt; three<\/a>/);
    expect(block).not.toContain('id="inner"');
    // `check` agrees: the inner link's id is never written, so a link to it is broken.
    for (const md of [
      'Say <a href="/x">one <a href="/y" id="inner">two</a></a>.\n\n[go](#inner)\n',
      '<p><a href="/x">one <a id="inner">two</a></a></p>\n\n[go](#inner)\n',
    ]) {
      const rules = check({ doc: parseMarkdown(md).doc, path: 'docs/a.md' }).findings.map(
        (f) => f.rule,
      );
      expect(rules).toContain('broken-link');
    }
  });

  it('opens no comment inside an attribute value of raw HTML', () => {
    const html = sanitizeHtml('<p title="see <!-- note">Visible paragraph</p>\n<p>More text</p>');
    expect(html).toContain('Visible paragraph');
    expect(html).toContain('More text');
  });

  it('shows a quiet placeholder when an image cannot be read', () => {
    const r2 = exportOf('![Team photo](missing.png)\n');
    expect(article(r2.html)).toContain('Team photo (not included in this copy)');
  });

  it('renders inline images and reference links kept as raw Markdown', () => {
    const r2 = exportOf(
      'An ![icon](img.png) and a [ref link][r].\n\n[r]: https://example.com/r "R"\n',
    );
    const b = article(r2.html);
    expect(b).toMatch(/<img class="dc-inline-img" src="data:image\/png;base64,[^"]+" alt="icon">/);
    expect(b).toContain('<a href="https://example.com/r" title="R" class="dc-ext"');
  });

  it('keeps script data from closing its element', () => {
    const r2 = exportOf('Text </script><script>alert(1)</script>\n');
    const data = r2.html.slice(r2.html.indexOf('id="dc:data">'));
    expect(data.slice(0, data.indexOf('</script>'))).not.toContain('<');
  });
});

describe('sanitizer', () => {
  it('reads script and style only by their exact names', () => {
    const source = '<style-guide><h2>Rules</h2><p>Use plain words.</p></style-guide>';
    const r = exportOf('x\n', {
      doc: { type: 'doc', content: [{ type: 'rawBlock', attrs: { format: 'html', source } }] },
    });
    const b = article(r.html);
    expect(b).toContain('Use plain words.');
    expect(b).toMatch(/<h2 id="rules">Rules<\/h2>/);
    expect(sanitizeHtml('<h2-x>Not a heading</h2-x>')).not.toContain('<h2');
    expect(sanitizeHtml('<style>p{}</style><b>kept</b>')).toBe('<b>kept</b>');
  });

  it('drops script, handlers and unsafe URLs; keeps the allowed tags', () => {
    const out = sanitizeHtml(
      '<div align="center" onclick="x()"><kbd>Ctrl</kbd> <a href="javascript:alert(1)">bad</a>' +
        '<a href="https://ok.io">ok</a><script>alert(1)</script><style>p{}</style>' +
        '<iframe src="https://e.io"></iframe><!-- note --><img src="x.png" alt="Logo" onerror="x()"></div>',
      { image: () => null },
    );
    expect(out).toBe(
      '<div align="center"><kbd>Ctrl</kbd> <a>bad</a><a href="https://ok.io" class="dc-ext" rel="noopener noreferrer">ok</a>' +
        '&lt;iframe src=&quot;https://e.io&quot;&gt;&lt;/iframe&gt;<span class="dc-alt">Logo</span></div>',
    );
  });

  it('balances tags and renders inline HTML in a paragraph', () => {
    expect(sanitizeHtml('<b><i>x</b>')).toBe('<b><i>x</i></b>');
    const b = article(
      exportOf('Press <kbd>Ctrl</kbd> and H<sub>2</sub>O <blink>x</blink>.\n').html,
    );
    expect(b).toContain('<kbd>Ctrl');
    expect(b).toContain('<sub>2');
    expect(b).toContain('&lt;blink&gt;');
  });
});

describe('comments and suggestions in the page', () => {
  it('highlights threads by their anchor and embeds them for the rail', () => {
    const r = exportOf(fixture, {
      threads: [thread('c_aaaa1', 'bold with nested'), thread('c_bbbb2', 'Careful.', 'resolved')],
    });
    const b = article(r.html);
    expect(b).toContain('<mark class="dc-comment" data-thread="c_aaaa1">bold with </mark>');
    expect(b).toContain('<mark class="dc-comment" data-thread="c_aaaa1">nested</mark>');
    expect(b).toContain(
      '<mark class="dc-comment dc-resolved" data-thread="c_bbbb2">Careful.</mark>',
    );
    expect(r.data.threads.map((t) => t.id)).toEqual(['c_aaaa1', 'c_bbbb2']);
    expect(r.data.positions.c_aaaa1).toBe(r.data.text.indexOf('bold with nested'));
  });

  it('draws a Mermaid block above its code, but shows changes in the code', () => {
    const { doc } = parseMarkdown('```mermaid\nflowchart LR\nA --> B\n```\n');
    const renderMermaid = (text: string) => ({ svg: `<svg>${text.length}</svg>`, alt: 'A' });
    const html = article(exportHtml({ doc, path: 'a.md', renderMermaid }));
    expect(html).toMatch(
      /<figure class="dc-figure dc-mermaid"><img src="data:[^"]*" alt="A"><details class="dc-source">/,
    );
    expect(html).toContain('A --&gt; B');
    const code = doc.content![0]!;
    code.content = [
      ...code.content!,
      {
        type: 'text',
        text: ' --> C',
        marks: [{ type: 'suggestionInsert', attrs: { id: 's1', author: 'Claude' } }],
      },
    ];
    const show = exportHtml({ doc, path: 'a.md', renderMermaid });
    expect(article(show)).not.toContain('dc-mermaid');
    const settled = exportHtml({ doc, path: 'a.md', renderMermaid, suggestions: 'accepted' });
    expect(article(settled)).toContain('dc-mermaid');
  });

  it('shows open suggestions, or settles them', () => {
    const show = article(exportHtml({ doc: suggested, path: 'a.md' }));
    expect(show).toContain(
      '<ins class="dc-ins" data-suggestion="s1" title="Suggested addition by Claude: Roadmap">March</ins>',
    );
    expect(show).toContain('<del class="dc-del" data-suggestion="s1"');
    expect(show).toContain('<div class="dc-sugg-block dc-ins" data-suggestion="s2"');
    const original = article(exportHtml({ doc: suggested, path: 'a.md', suggestions: 'original' }));
    expect(original).toContain('Ship in May.');
    expect(original).not.toContain('make test');
    const accepted = article(exportHtml({ doc: suggested, path: 'a.md', suggestions: 'accepted' }));
    expect(accepted).toContain('Ship in March.');
    expect(accepted).toContain('make test');
    expect(accepted).not.toContain('dc-sugg-block');
  });
});

describe('text offsets match core indexText', () => {
  const docs: [string, PMNode][] = [
    ['basics.md', parseMarkdown(fixture).doc],
    ['suggestions', suggested],
    [
      'nested',
      parseMarkdown('> [!TIP]\n> - a\n>   - b `c`\n\n| x |\n| - |\n| y<br>z |\n\n---\n\n1. one\n')
        .doc,
    ],
  ];
  for (const [name, doc] of docs) {
    for (const mode of ['show', 'original', 'accepted'] as const) {
      it(`${name}, ${mode}`, () => {
        const r = renderExport({ doc, path: 'a.md', suggestions: mode });
        const { text } = indexText(settleSuggestions(doc, mode));
        expect(r.data.text).toBe(text);
        expect(r.counted).toBe(text.length);
        for (const b of r.blocks) {
          expect(text.slice(b.o, b.o + b.text.length)).toBe(b.text);
          expect(text[b.o + b.text.length] ?? '\n').toBe('\n');
        }
        const offsets = [...r.html.matchAll(/data-o="(\d+)"/g)].map((m) => Number(m[1]));
        expect(offsets.length).toBeGreaterThanOrEqual(r.blocks.length);
      });
    }
  }
});

describe('review round trip', () => {
  const docPath = 'docs/expense.md';
  const base = thread('c_0000000001abcd', 'Callouts render in GitHub.');

  /** A review file built the way the page builds it, anchored on the page's embedded text. */
  function pageReview(text: string): ReviewFile {
    const from = text.indexOf('nested italic');
    const id = 'c_00000000zzabcd';
    return {
      format: 'doc-canvas-review',
      version: 1,
      doc: docPath,
      exportId: 'test',
      exportedAt: '2026-12-20T00:00:00.000Z',
      reviewer: 'Sam',
      comments: [
        {
          id: 'c_00000000zzbbbb',
          threadId: id,
          author: { kind: 'person', name: 'Sam' },
          body: 'And a reply to my own.',
          createdAt: '2026-12-20T09:01:00.000Z',
        },
        {
          id,
          threadId: id,
          author: { kind: 'person', name: 'Sam' },
          body: '@Claude can this be shorter?',
          createdAt: '2026-12-20T09:00:00.000Z',
          anchor: makeAnchor(text, from, from + 'nested italic'.length),
          status: 'open',
        },
        {
          id: 'c_00000000zzcccc',
          threadId: base.id,
          author: { kind: 'person', name: 'Sam' },
          body: 'Yes, they do.',
          createdAt: '2026-12-20T09:02:00.000Z',
        },
        {
          id: 'c_00000000zzdddd',
          threadId: 'c_99999999nothere',
          author: { kind: 'person', name: 'Sam' },
          body: 'Lost reply.',
          createdAt: '2026-12-20T09:03:00.000Z',
        },
      ],
      statusChanges: [
        { threadId: base.id, status: 'open', at: '2026-12-20T09:03:00.000Z' },
        { threadId: base.id, status: 'resolved', at: '2026-12-20T09:04:00.000Z' },
      ],
    };
  }

  it('writes a new thread resolved in the same review as resolved', () => {
    const r = exportOf(fixture, { threads: [base] });
    const review = pageReview(r.data.text);
    review.statusChanges.push({
      threadId: 'c_00000000zzabcd',
      status: 'resolved',
      at: '2026-12-20T09:05:00.000Z',
    });
    const folded = foldReview([base], parseReview(JSON.stringify(review)), docPath);
    const first = folded.added.find((c) => c.id === 'c_00000000zzabcd')!;
    expect(first.status).toBe('resolved');
  });

  it('knows a status change it applied when the reviewer renamed themselves since', () => {
    const r = exportOf(fixture, { threads: [base] });
    const once = foldReview([base], parseReview(JSON.stringify(pageReview(r.data.text))), docPath);
    // The author reopens the thread; the reviewer renames themselves and downloads again.
    const reopened = once.threads.map((t) =>
      t.id === base.id ? { ...t, status: 'open' as const } : t,
    );
    const again = { ...pageReview(r.data.text), reviewer: 'Sam K' };
    const twice = foldReview(reopened, parseReview(JSON.stringify(again)), docPath, {
      applied: once.appliedStatus,
    });
    expect(twice.statusChanged).toEqual([]);
    expect(twice.threads.find((t) => t.id === base.id)!.status).toBe('open');
  });

  it('does not let an older review of the same copy undo a newer one', () => {
    const r = exportOf(fixture, { threads: [base] });
    const older = pageReview(r.data.text);
    older.statusChanges = [
      { threadId: base.id, status: 'resolved', at: '2026-12-20T09:04:00.000Z' },
    ];
    const newer = pageReview(r.data.text);
    newer.statusChanges = [
      { threadId: base.id, status: 'resolved', at: '2026-12-20T09:04:00.000Z' },
      { threadId: base.id, status: 'open', at: '2026-12-20T09:06:00.000Z' },
    ];
    const resolved = [{ ...base, status: 'resolved' as const }];
    const b = foldReview(resolved, parseReview(JSON.stringify(newer)), docPath);
    expect(b.threads.find((t) => t.id === base.id)!.status).toBe('open');
    const a = foldReview(b.threads, parseReview(JSON.stringify(older)), docPath, {
      applied: b.appliedStatus,
    });
    expect(a.statusChanged).toEqual([]);
    expect(a.threads.find((t) => t.id === base.id)!.status).toBe('open');
  });

  it('exports, folds back and re-anchors on the live doc', () => {
    const r = exportOf(fixture, { threads: [base] });
    const file = JSON.stringify(pageReview(r.data.text));
    const review = parseReview(file);
    const folded = foldReview([base], review, docPath);

    expect(folded.added.map((c) => c.body)).toEqual([
      '@Claude can this be shorter?',
      'And a reply to my own.',
      'Yes, they do.',
    ]);
    expect(folded.skipped).toEqual([
      { id: 'c_00000000zzdddd', reason: 'The thread it replies to is not in the doc.' },
    ]);
    expect(folded.statusChanged).toEqual([base.id]);

    const fresh = folded.threads.find((t) => t.id === 'c_00000000zzabcd')!;
    expect(fresh.comments.map((c) => c.body)).toEqual([
      '@Claude can this be shorter?',
      'And a reply to my own.',
    ]);
    expect(fresh.comments[0]).toMatchObject({ toClaude: true, status: 'open' });
    const live = indexText(parseMarkdown(fixture).doc).text;
    const at = findAnchor(live, fresh.anchor)!;
    expect(live.slice(at.from, at.to)).toBe('nested italic');

    const old = folded.threads.find((t) => t.id === base.id)!;
    expect(old.status).toBe('resolved');
    expect(old.comments[0]!.status).toBe('resolved');
    expect(old.comments.map((c) => c.body)).toEqual(['Is this right?', 'Yes, they do.']);
    // The input is left as it was.
    expect(base.comments).toHaveLength(1);

    // Importing the same file again adds nothing.
    const again = foldReview(folded.threads, review, docPath);
    expect(again.added).toEqual([]);
    expect(again.statusChanged).toEqual([]);
    expect(again.threads).toEqual(folded.threads);
  });

  it('keeps a status the author changed after an import of the same review', () => {
    const r = exportOf(fixture, { threads: [base] });
    const review = parseReview(JSON.stringify(pageReview(r.data.text)));
    const first = foldReview([base], review, docPath);
    expect(first.threads.find((t) => t.id === base.id)!.status).toBe('resolved');
    // The author reopens the thread in the canvas, then the same file is imported again.
    const reopened = first.threads.map((t) =>
      t.id === base.id
        ? {
            ...t,
            status: 'open' as const,
            comments: t.comments.map((c, i) => (i ? c : { ...c, status: 'open' as const })),
          }
        : t,
    );
    const again = foldReview(reopened, review, docPath, { applied: first.appliedStatus });
    expect(again.statusChanged).toEqual([]);
    expect(again.threads.find((t) => t.id === base.id)!.status).toBe('open');
    expect(again.appliedStatus).toEqual(first.appliedStatus);
  });

  it("keeps earlier reviews' keys when only the latest list is stored", () => {
    const r = exportOf(fixture, { threads: [base] });
    const a = parseReview(JSON.stringify(pageReview(r.data.text)));
    const b: ReviewFile = { ...a, exportId: 'other', comments: [], statusChanges: [] };
    const first = foldReview([base], a, docPath);
    const reopened = first.threads.map((t) =>
      t.id === base.id
        ? {
            ...t,
            status: 'open' as const,
            comments: t.comments.map((c, i) => (i ? c : { ...c, status: 'open' as const })),
          }
        : t,
    );
    // Review B is imported, and the caller stores only the list it returns.
    const second = foldReview(reopened, b, docPath, { applied: first.appliedStatus });
    expect(second.appliedStatus).toEqual(first.appliedStatus);
    // Review A comes in again: the author's reopen stands.
    const third = foldReview(second.threads, a, docPath, { applied: second.appliedStatus });
    expect(third.statusChanged).toEqual([]);
    expect(third.threads.find((t) => t.id === base.id)!.status).toBe('open');
  });

  it('leaves out only a comment that is too long, and imports the rest', () => {
    const good = pageReview('x nested italic y');
    const tooLong = {
      ...good,
      comments: [
        ...good.comments,
        {
          id: 'c_00000000zzeeee',
          threadId: base.id,
          author: { kind: 'person', name: 'Sam' },
          body: 'x'.repeat(REVIEW_LIMITS.body + 1),
          createdAt: '2026-12-20T09:05:00.000Z',
        },
        {
          id: 'c_00000000zzffff',
          threadId: 'c_00000000zzffff',
          author: { kind: 'person', name: 'Sam' },
          body: 'On a long passage.',
          createdAt: '2026-12-20T09:06:00.000Z',
          anchor: { quote: 'y'.repeat(REVIEW_LIMITS.quote + 1), prefix: '', suffix: '' },
          status: 'open',
        },
      ],
    };
    const review = parseReview(JSON.stringify(tooLong));
    expect(review.comments.map((c) => c.id)).toEqual(good.comments.map((c) => c.id));
    expect(review.skipped).toEqual([
      {
        id: 'c_00000000zzeeee',
        reason: `The comment is longer than ${REVIEW_LIMITS.body} characters.`,
      },
      {
        id: 'c_00000000zzffff',
        reason: `The text it is about is longer than ${REVIEW_LIMITS.quote} characters.`,
      },
    ]);
    const folded = foldReview([base], review, docPath);
    expect(folded.skipped.map((x) => x.id)).toContain('c_00000000zzeeee');
    expect(folded.added.map((c) => c.id)).not.toContain('c_00000000zzeeee');
  });

  it('refuses a review of another doc', () => {
    const review = parseReview(JSON.stringify(pageReview('x nested italic y')));
    expect(() => foldReview([], review, 'docs/other.md')).toThrow(
      'This review is for docs/expense.md, not docs/other.md.',
    );
  });

  it('forces the author to the reviewer and ignores unknown fields', () => {
    const file = pageReview('x nested italic y');
    (file.comments[1] as unknown as Record<string, unknown>).author = {
      kind: 'claude',
      name: 'Claude',
    };
    (file.comments[1] as unknown as Record<string, unknown>).extra = '<script>';
    const review = parseReview(JSON.stringify(file));
    expect(review.comments[1]!.author).toEqual({ kind: 'person', name: 'Sam' });
    expect(review.comments[1]).not.toHaveProperty('extra');
  });

  const broken: [string, (r: Record<string, unknown>) => unknown, string][] = [
    ['not JSON', () => '{', 'The review file is not valid JSON.'],
    ['another format', (r) => ({ ...r, format: 'x' }), 'This is not a doc-canvas review file.'],
    [
      'a newer version',
      (r) => ({ ...r, version: 2 }),
      'Review files of version 2 are not supported.',
    ],
    ['no reviewer', (r) => ({ ...r, reviewer: ' ' }), 'The review file has no reviewer name.'],
    [
      'comments not a list',
      (r) => ({ ...r, comments: {} }),
      "The review file's comments is not a list.",
    ],
    [
      'a bad id',
      (r) => ({ ...r, comments: [{ ...(r.comments as object[])[1], id: '../x' }] }),
      'The id of comment 1 is not a comment id.',
    ],
    [
      'an empty body',
      (r) => ({ ...r, comments: [{ ...(r.comments as object[])[1], body: '  ' }] }),
      'Comment 1 is empty.',
    ],
    [
      'a bad date',
      (r) => ({ ...r, comments: [{ ...(r.comments as object[])[1], createdAt: 'soon' }] }),
      "The review file's comment 1 createdAt is not a date.",
    ],
    [
      'a thread without its text',
      (r) => ({ ...r, comments: [{ ...(r.comments as object[])[1], anchor: { quote: '' } }] }),
      'Comment 1 does not say which text it is about.',
    ],
    [
      'a bad status',
      (r) => ({
        ...r,
        statusChanges: [{ threadId: 'c_aaaa1', status: 'gone', at: '2026-12-20T00:00:00Z' }],
      }),
      'Status change 1 must be "open" or "resolved".',
    ],
  ];
  for (const [name, change, message] of broken) {
    it(`rejects ${name}`, () => {
      const good = pageReview('x nested italic y') as unknown as Record<string, unknown>;
      const v = change(good);
      expect(() => parseReview(typeof v === 'string' ? v : JSON.stringify(v))).toThrow(message);
    });
  }
});

describe('review fixes', () => {
  it('keeps what a raw inline tag shows inside its one object character', () => {
    const r = exportOf('A <video src=x> B <img src="nope.png" alt="Logo"> C <!-- n --> D\n');
    const b = article(r.html);
    expect(b).toContain('<span data-atom>&lt;video src=x&gt;</span>');
    expect(b).toContain('<span data-atom><span class="dc-alt">Logo</span></span>');
    expect(b).toContain('C <span data-atom></span> D');
    // Text outside atoms and UI is exactly the block's text, with each atom one character.
    const p = b.match(/<p data-o="0">(.*?)<\/p>/s)![1]!;
    const shown = p
      .replace(/<span data-atom>(?:<span[^>]*>[^<]*<\/span>|[^<]*)<\/span>/g, '\uFFFC')
      .replace(/<[^>]*>/g, '');
    expect(shown).toBe(r.blocks[0]!.text);
    expect(r.data.text).toBe(
      indexText(
        parseMarkdown('A <video src=x> B <img src="nope.png" alt="Logo"> C <!-- n --> D\n').doc,
      ).text,
    );
  });

  it('gives HTML headings their slugs, and Markdown headings after them the right ones', () => {
    const b = article(exportOf('<h2>Intro</h2>\n\n## Next\n\n## Intro\n').html);
    expect(b).toContain('<h2 id="intro">Intro</h2>');
    expect(b).toContain('<h2 id="next" data-o="2">Next</h2>');
    expect(b).toContain('<h2 id="intro-1" data-o="7">Intro</h2>');
  });

  it('renders structural HTML with only safe attributes', () => {
    const out = sanitizeHtml(
      '<h3 onclick="x()" style="color:red">T</h3><ul><li>a</li></ul><ol start="3" type="i"><li>b</li></ol>' +
        '<table><thead><tr><th colspan="2" onmouseover="x()">H</th></tr></thead><tbody><tr><td rowspan="x">1</td></tr></tbody></table>' +
        '<pre><code>x &lt; y</code></pre><hr><blockquote>q</blockquote>' +
        '<details open><summary>S</summary>body</details>' +
        '<picture><source srcset="a.png 2x, b.png" media="(min-width: 1px)"><source srcset="javascript:x"><img src="a.png" alt="A"></picture>',
      { image: (s) => (s === 'a.png' ? 'data:image/png;base64,AA' : null) },
    );
    expect(out).toBe(
      '<h3>T</h3><ul><li>a</li></ul><ol start="3"><li>b</li></ol>' +
        '<table><thead><tr><th colspan="2">H</th></tr></thead><tbody><tr><td>1</td></tr></tbody></table>' +
        '<pre><code>x &lt; y</code></pre><hr><blockquote>q</blockquote>' +
        '<details open=""><summary>S</summary>body</details>' +
        '<picture><source srcset="data:image/png;base64,AA" media="(min-width: 1px)"><img src="data:image/png;base64,AA" alt="A"></picture>',
    );
    // Inside a line of text, block tags stay text.
    const b = article(exportOf('A <table> b\n').html);
    expect(b).toContain('<span data-atom>&lt;table&gt;</span>');
  });

  it('leaves no empty block where a whole block was suggested', () => {
    const ins = (text: string) => ({
      type: 'text',
      text,
      marks: [{ type: 'suggestionInsert', attrs: { id: 's9', author: 'Claude', reason: '' } }],
    });
    const del = (text: string) => ({
      type: 'text',
      text,
      marks: [{ type: 'suggestionDelete', attrs: { id: 's8', author: 'Claude', reason: '' } }],
    });
    const doc: PMNode = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 2 }, content: [ins('New part')] },
        { type: 'heading', attrs: { level: 2 }, content: [del('Old part')] },
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Kept' }] }],
            },
            { type: 'listItem', content: [{ type: 'paragraph', content: [ins('Added')] }] },
            { type: 'listItem', content: [{ type: 'paragraph', content: [del('Removed')] }] },
          ],
        },
        { type: 'paragraph', content: [ins('Whole new paragraph.')] },
        { type: 'paragraph', content: [{ type: 'text', text: 'End.' }] },
      ],
    };
    for (const mode of ['original', 'accepted'] as const) {
      const r = renderExport({ doc, path: 'a.md', suggestions: mode });
      const b = article(r.html);
      expect(b).not.toMatch(/<li[^>]*>\s*(?:<p[^>]*><\/p>)?\s*<\/li>/);
      expect(b).not.toMatch(/<h2[^>]*><\/h2>/);
      expect(b).not.toMatch(/<p[^>]*><\/p>/);
      expect(r.data.text).toBe(indexText(settleSuggestions(doc, mode)).text);
      expect(b.match(/<li/g)).toHaveLength(2);
      expect(b.match(/<h2/g)).toHaveLength(1);
    }
    const original = article(renderExport({ doc, path: 'a.md', suggestions: 'original' }).html);
    expect(original).toContain('Old part');
    expect(original).toContain('Removed');
    expect(original).not.toContain('Whole new paragraph.');
  });
});

describe('package wiring', () => {
  it('runs its browser tests with the rest of the end-to-end suite', () => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '../package.json'), 'utf8'));
    expect(pkg.scripts['test:e2e']).toBe('playwright test');
  });
});

describe('second review fixes', () => {
  it('writes a self-closing non-void tag opened and closed', () => {
    expect(sanitizeTag('<b/>')).toEqual({ kind: 'void', name: 'b', html: '<b></b>' });
    expect(sanitizeHtml('<div/><p>x</p>')).toBe('<div></div><p>x</p>');
    const b = article(exportOf('a <b/> plain text\n').html);
    expect(b).toContain('<span data-atom><b></b></span> plain text');
  });

  it('gives ids only to headings a reader sees, as heading slugs count them', () => {
    const md = '<!-- <h2>Old</h2> --><h2>New</h2>\n\n<h2>Open only\n\n## After\n';
    const { doc } = parseMarkdown(md);
    expect(headingSlugs(doc)).toEqual(['new', 'after']);
    const b = article(exportOf(md).html);
    expect(b).toContain('<h2 id="new">New</h2>');
    expect(b).not.toContain('id="old"');
    expect(b).toMatch(/<h2 id="after" data-o="\d+">After<\/h2>/);
  });

  it('closes tags opened inside a link inside it, and keeps links from nesting', () => {
    const link = { type: 'link', attrs: { href: 'u', title: null } };
    const para = (content: PMNode[]): PMNode => ({
      type: 'doc',
      content: [{ type: 'paragraph', content }],
    });
    const one = renderExport({
      path: 'a.md',
      doc: para([
        { type: 'text', text: 'see ', marks: [link] },
        { type: 'rawInline', attrs: { source: '<b>', format: 'html' }, marks: [link] },
        { type: 'text', text: 'this', marks: [link] },
        { type: 'text', text: ' and more' },
      ]),
    });
    expect(article(one.html)).toContain(
      '<a href="u">see <span data-atom></span><b>this</b></a> and more',
    );
    const inner = renderExport({
      path: 'a.md',
      doc: para([
        { type: 'text', text: 'see ', marks: [link] },
        { type: 'rawInline', attrs: { source: '<a href="v">', format: 'html' }, marks: [link] },
        { type: 'text', text: 'x', marks: [link] },
      ]),
    });
    expect(article(inner.html).match(/<a /g)).toHaveLength(1);
    const outer = article(exportOf('<a href="v">see [x](u)</a>\n').html);
    expect(outer.match(/<a /g)).toHaveLength(1);
    expect(outer).toContain('<span class="dc-link">x</span>');
  });
});

describe('third review fixes', () => {
  const link = { type: 'link', attrs: { href: 'u', title: null } };

  it('writes a footnote marker inside link text without a link of its own', () => {
    const r = renderExport({
      path: 'a.md',
      doc: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'see', marks: [link] },
              { type: 'footnoteRef', attrs: { label: 'n' }, marks: [link] },
              { type: 'text', text: ' after' },
            ],
          },
          {
            type: 'footnoteDef',
            attrs: { label: 'n' },
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Note.' }] }],
          },
        ],
      },
    });
    const b = article(r.html);
    const inLink = b.slice(b.indexOf('<a href="u">'), b.indexOf('</a>') + 4);
    expect(inLink.match(/<a /g)).toHaveLength(1);
    expect(inLink).toContain('<sup id="fnref:1" aria-label="Note 1">1</sup>');
    // The note's back link still lands on the marker.
    expect(b).toContain('href="#fnref:1"');
  });

  it('marks a block atom a comment covers, resolved or not', () => {
    const md = 'Before.\n\n![Plan](img.png)\n\n---\n\nAfter.\n';
    const r = exportOf(md, {
      threads: [
        thread('c_img01', '\uFFFC'),
        thread('c_all02', 'Before.\n\uFFFC\n\uFFFC', 'resolved'),
      ],
    });
    const b = article(r.html);
    expect(b).toMatch(
      /<figure class="dc-figure dc-image dc-comment-block" data-o="\d+" data-block-atom data-thread="c_img01 c_all02">/,
    );
    expect(b).toMatch(
      /<hr class="dc-comment-block dc-resolved" data-o="\d+" data-block-atom data-thread="c_all02">/,
    );
    expect(b).toContain(
      '<p data-o="0"><mark class="dc-comment dc-resolved" data-thread="c_all02">',
    );
  });

  it('leaves unknown named references for the browser and decodes the common ones', () => {
    expect(
      sanitizeHtml('<p><abbr title="&hearts; &copy;">a</abbr> &hearts; b &amp;hearts; &copy;</p>'),
    ).toBe('<p><abbr title="&hearts; ©">a</abbr> &hearts; b &amp;hearts; ©</p>');
    expect(sanitizeTag('<img alt="&hearts; x">')).toEqual({
      kind: 'void',
      name: 'img',
      html: '<span class="dc-alt">&hearts; x</span>',
    });
    // Markup is never let through as a reference.
    expect(sanitizeHtml('<p>&lt;b&gt; &#60;i&#62; &#0;</p>')).toBe(
      '<p>&lt;b&gt; &lt;i&gt; &amp;#0;</p>',
    );
    const md = '<h2>Terms &mdash; &copy; 2026</h2>\n';
    const { doc } = parseMarkdown(md);
    expect(headingSlugs(doc)).toEqual(['terms---2026']);
    expect(article(exportOf(md).html)).toContain('<h2 id="terms---2026">Terms — © 2026</h2>');
  });

  it('reads the browser path from the same variable as the other suites', async () => {
    const freshConfig = () => {
      vi.resetModules();
      return import('../playwright.config.js');
    };
    const was = { ...process.env };
    try {
      delete process.env.PW_CHROMIUM;
      process.env.PW_CHROMIUM_PATH = '/opt/chromium.example';
      const a = (await freshConfig()).default;
      expect(a.use?.launchOptions?.executablePath).toBe('/opt/chromium.example');
      delete process.env.PW_CHROMIUM_PATH;
      process.env.PW_CHROMIUM = '/opt/old.example';
      const b = (await freshConfig()).default;
      expect(b.use?.launchOptions?.executablePath).toBe('/opt/old.example');
    } finally {
      process.env = was;
    }
  });
});

describe('fifth review fixes', () => {
  it('refuses links with a backslash that would reach another host from a local file', () => {
    for (const href of [
      '\\\\evil.example\\share\\x',
      '/\\evil.example/x',
      '\\evil.example',
      'a\\b',
    ]) {
      expect(safeHref(href)).toBeNull();
    }
    expect(safeHref('/\x7f/evil.example')).toBeNull();
    expect(safeHref('docs/a.md?q=a\\b#x\\y')).toBe('docs/a.md?q=a\\b#x\\y');
    expect(safeHref('../other.md#part')).toBe('../other.md#part');

    const md = parseMarkdown(
      '[spec](\\\\evil.example\\share\\x) and <a href="/\\evil.example/x">raw</a>\n',
    );
    const html = article(exportHtml({ doc: md.doc, path: 'a.md' }));
    expect(html).not.toContain('evil.example');
    expect(html).toContain('spec');
    expect(html).toContain('raw');
  });
});

describe('tenth review fixes', () => {
  const sugg = (kind: 'insert' | 'delete') => ({ id: 's_1', kind, author: 'Claude' });

  it('marks a suggested list item or summary on the element itself', () => {
    const { doc } = parseMarkdown('- one\n- two\n\n1. [ ] task\n');
    const list = doc.content![0]!;
    list.content![1]!.attrs = { ...list.content![1]!.attrs, suggestion: sugg('insert') };
    const tasks = doc.content![1]!;
    tasks.content![0]!.attrs = { ...tasks.content![0]!.attrs, suggestion: sugg('delete') };
    const details: PMNode = {
      type: 'details',
      attrs: { open: true },
      content: [
        {
          type: 'detailsSummary',
          attrs: { suggestion: sugg('insert') },
          content: [{ type: 'text', text: 'More' }],
        },
        {
          type: 'detailsContent',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Body' }] }],
        },
      ],
    };
    doc.content!.push(details);
    const b = article(exportOf('x\n', { doc }).html);
    expect(b).not.toMatch(/<(?:ul|ol)[^>]*>(?:<li[^>]*>.*?<\/li>)*<div/s);
    expect(b).toContain('<li class="dc-sugg-block dc-ins" data-suggestion="s_1"');
    expect(b).toMatch(/<li class="dc-task dc-sugg-block dc-del" data-suggestion="s_1"/);
    expect(b).toMatch(/<details[^>]*><summary class="dc-sugg-block dc-ins" data-suggestion="s_1"/);
  });

  it('keeps raw HTML ids and anchor names so in-page links land', () => {
    const b = article(
      exportOf(
        '# Setup\n\n<a name="setup-steps"></a>\n\n<div id="extra">x</div>\n\n[see](#setup-steps) <span id="dc:doc">y</span> <span id="setup">z</span> <a name="fn:1"></a>\n',
      ).html,
    );
    expect(b).toContain('<a id="setup-steps">');
    expect(b).toContain('<div id="extra">');
    expect(b).toContain('href="#setup-steps"');
    // Ids the page or a heading already has are not taken again.
    expect(b.match(/id="setup"/g)).toHaveLength(1);
    expect(b).not.toMatch(/<span id="dc:doc"/);
    expect(b).not.toMatch(/<a id="fn:1"/);
    expect(sanitizeHtml('<p id="a b">x</p><p id="ok" id="again">y</p>', { ids: new Set() })).toBe(
      '<p>x</p><p id="ok">y</p>',
    );
    // Named references are read from their own table only.
    expect(sanitizeHtml('a &constructor; b')).toBe('a &constructor; b');
  });

  it('keeps a table header row whose own suggestion is settled away', () => {
    const { doc } = parseMarkdown('| a | b |\n| - | - |\n| 1 | 2 |\n');
    const table = doc.content![0]!;
    table.content![0]!.attrs = { ...table.content![0]!.attrs, suggestion: sugg('insert') };
    const settled = settleSuggestions(doc, 'original');
    expect(settled.content![0]!.content).toHaveLength(2);
    expect(settled.content![0]!.content![0]!.attrs?.suggestion).toBeNull();
    const b = article(exportOf('x\n', { doc, suggestions: 'original' }).html);
    expect(b).toMatch(/<thead><tr><th[^>]*><p[^>]*>a<\/p>/);
  });
});

describe('thirty-first review fixes', () => {
  it('keeps a suggested cell in its place when suggestions are settled', () => {
    const { doc } = parseMarkdown('| A | B | C |\n| - | - | - |\n| 1 | 2 | 3 |\n');
    const row = doc.content![0]!.content![1]!;
    row.content![1]!.attrs = {
      ...row.content![1]!.attrs,
      suggestion: { id: 's_1', kind: 'insert', author: 'Claude' },
    };
    for (const mode of ['original', 'accepted'] as const) {
      const cells = settleSuggestions(doc, mode).content![0]!.content![1]!.content!;
      expect(cells.map((c) => c.content?.[0]?.content?.[0]?.text)).toEqual(['1', '2', '3']);
      expect(cells[1]!.attrs?.suggestion).toBeNull();
      const b = article(exportOf('x\n', { doc, suggestions: mode }).html);
      expect(b.match(/<td/g)).toHaveLength(3);
    }
  });
});

describe('eleventh review fixes', () => {
  it('gives the page its own ids that no heading slug can take', () => {
    const r = exportOf('## DC data\n\n## FN 1\n\n## fnref 1\n\nA note.[^1]\n\n[^1]: The note.\n');
    const ids = [...r.html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(r.html).toContain('<h2 id="dc-data"');
    expect(r.html).toContain('<script type="application/json" id="dc:data">');
    expect(r.html).toContain('<li id="fn:1"');
    // Heading slugs never hold a colon, so they can never reach the page's own ids.
    expect(
      headingSlugs(parseMarkdown('# a:b\n\n# dc:data\n').doc).every((s) => !s.includes(':')),
    ).toBe(true);
  });

  it('marks a suggested table row or cell in place', () => {
    const { doc } = parseMarkdown('| a | b |\n| - | - |\n| c | d |\n| e | f |\n');
    const table = doc.content![0]!;
    const sugg = (kind: string) => ({ id: 's_1', kind, author: 'Claude', reason: 'Clearer' });
    table.content![1]!.attrs = { ...table.content![1]!.attrs, suggestion: sugg('insert') };
    const cell = table.content![2]!.content![1]!;
    cell.attrs = { ...cell.attrs, suggestion: sugg('delete') };
    const b = article(exportOf('x\n', { doc }).html);
    expect(b).toMatch(
      /<tr class="dc-sugg-block dc-ins" data-suggestion="s_1" title="Suggested addition by Claude: Clearer">/,
    );
    expect(b).toMatch(/<td class="dc-sugg-block dc-del" data-suggestion="s_1"[^>]*>/);
  });

  it('keeps a raw heading id on an anchor at the start of the heading', () => {
    const b = article(
      exportOf('<h2 id="install">Getting started</h2>\n\n[go](#install) [slug](#getting-started)\n')
        .html,
    );
    expect(b).toMatch(/<h2 id="getting-started"><a id="install"><\/a>Getting started<\/h2>/);
    expect(b).toContain('href="#install"');
    // An id the page already uses is still refused.
    const own = article(exportOf('<h2 id="dc:data">X</h2>\n').html);
    expect(own).not.toContain('id="dc:data"');
  });
});

describe('fourteenth review fixes', () => {
  it('reads `<` with a space after it as text, as browsers do', () => {
    expect(sanitizeHtml('<p>if a < b > c then swap</p>')).toBe(
      '<p>if a &lt; b &gt; c then swap</p>',
    );
    expect(sanitizeHtml('<p>x </ b> y</p>')).toBe('<p>x &lt;/ b&gt; y</p>');
    expect(sanitizeTag('< b>')).toBeNull();
    expect(sanitizeTag('</ b>')).toBeNull();
    // A spaced `< script>` is text too, so the words after it stay.
    expect(sanitizeHtml('<p>a < script> b</p>')).toBe('<p>a &lt; script&gt; b</p>');
  });
});

describe('settled copies keep anchors on the live doc', () => {
  const docWith = (kind: 'suggestionInsert' | 'suggestionDelete'): PMNode => ({
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'foo' },
          { type: 'text', text: ' baz', marks: [{ type: kind, attrs: { id: 's_1' } }] },
          { type: 'text', text: ' bar' },
        ],
      },
      { type: 'paragraph', content: [{ type: 'text', text: 'Second line.' }] },
    ],
  });
  const cases = [
    ['original', 'suggestionInsert'],
    ['accepted', 'suggestionDelete'],
  ] as const;

  for (const [mode, kind] of cases) {
    it(`draws live threads in a copy settled as ${mode}`, () => {
      const doc = docWith(kind);
      const live = indexText(doc).text;
      expect(live).toBe('foo baz bar\nSecond line.');
      const whole = thread('c_0000000001aaaa', 'foo baz bar');
      const onRemoved: CommentThread = {
        ...thread('c_0000000001bbbb', 'baz'),
        anchor: makeAnchor(live, 4, 7),
      };
      const later = thread('c_0000000001cccc', 'Second line.');
      const r = renderExport({
        doc,
        path: 'docs/a.md',
        threads: [whole, onRemoved, later],
        suggestions: mode,
        exportId: 'test',
        exportedAt: '2026-12-20T00:00:00.000Z',
      });
      expect(r.data.text).toBe('foo bar\nSecond line.');
      expect(r.data.view).toBe(mode);
      expect(r.data.positions[whole.id]).toBe(0);
      expect(r.data.positions[later.id]).toBe(8);
      expect(r.data.leftOut).toEqual([onRemoved.id]);
      const b = article(r.html);
      const marked = [
        ...b.matchAll(/<mark[^>]*data-thread="c_0000000001aaaa"[^>]*>([^<]*)<\/mark>/g),
      ];
      expect(marked.map((m) => m[1]).join('')).toBe('foo bar');
      expect(b).toMatch(/<mark[^>]*data-thread="c_0000000001cccc"[^>]*>Second line\.<\/mark>/);
    });

    it(`folds a review of a copy settled as ${mode} back onto the live text`, () => {
      const doc = docWith(kind);
      const settled = settledView(doc, mode);
      expect(settled.text).toBe(indexText(settleSuggestions(doc, mode)).text);
      const id = 'c_00000000zzdddd';
      const review: ReviewFile = {
        format: 'doc-canvas-review',
        version: 1,
        doc: 'docs/a.md',
        exportId: 'test',
        exportedAt: '2026-12-20T00:00:00.000Z',
        view: mode,
        reviewer: 'Sam',
        comments: [
          {
            id,
            threadId: id,
            author: { kind: 'person', name: 'Sam' },
            body: 'Shorter?',
            createdAt: '2026-12-20T09:00:00.000Z',
            anchor: makeAnchor(settled.text, 0, 7),
            status: 'open',
          },
        ],
        statusChanges: [],
      };
      const parsed = parseReview(JSON.stringify(review));
      expect(parsed.view).toBe(mode);
      const folded = foldReview([], parsed, 'docs/a.md', { doc });
      const t = folded.threads[0]!;
      expect(t.anchor.quote).toBe('foo baz bar');
      expect(t.comments[0]!.anchor!.quote).toBe('foo baz bar');
      const at = findAnchor(indexText(doc).text, t.anchor)!;
      expect(indexText(doc).text.slice(at.from, at.to)).toBe('foo baz bar');
      // Without the doc the anchor stays as the reviewer made it.
      expect(foldReview([], parsed, 'docs/a.md').threads[0]!.anchor.quote).toBe('foo bar');
    });
  }

  it('refuses a review whose view is unknown', () => {
    const bad = {
      format: 'doc-canvas-review',
      version: 1,
      doc: 'a',
      exportId: 'x',
      exportedAt: '2026-12-20T00:00:00.000Z',
      view: 'other',
      reviewer: 'Sam',
      comments: [],
      statusChanges: [],
    };
    expect(() => parseReview(JSON.stringify(bad))).toThrow('view');
  });
});

describe('parts of other files', () => {
  it('shows a part as a picture with its title', () => {
    const asked: unknown[] = [];
    const { html } = exportOf(PART, {
      renderPart: (attrs) => {
        asked.push(attrs.src, attrs.view);
        return { svg: '<svg xmlns="http://www.w3.org/2000/svg"/>', title: 'Costs & more' };
      },
    });
    expect(asked).toEqual(['../costs.sheet', 'Costs!A1:B2']);
    expect(article(html)).toContain('<img src="data:image/svg+xml');
    expect(article(html)).toContain('<figcaption>Costs &amp; more</figcaption>');
  });

  it('says so where one cannot be drawn', () => {
    expect(article(exportOf(PART).html)).toContain(
      'A part of ../costs.sheet could not be drawn in this copy.',
    );
  });
});
