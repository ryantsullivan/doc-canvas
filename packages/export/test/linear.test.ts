import { describe, expect, it } from 'vitest';
import type { PMNode } from '@doc-canvas/core';
import {
  check,
  docAnchors,
  docTitle,
  findLocalPaths,
  findSecrets,
  headingSlugs,
  renderExport,
  sanitizeHtml,
  sanitizeTag,
} from '../src/index.js';

// Every scan of doc text must take time in proportion to its length: a doc is untrusted input, and
// one slow regex would hold the single process that serves both the tools and the canvas. Each
// input here took seconds or more before its fix; now each finishes in a few milliseconds.

const BUDGET_MS = 200;
const SIZE = 60_000;

function within(f: () => unknown) {
  const t = performance.now();
  f();
  expect(performance.now() - t).toBeLessThan(BUDGET_MS);
}

/** `token` repeated to about `SIZE` characters, with a character at the end that no rule accepts. */
const run = (token: string) => token.repeat(Math.ceil(SIZE / token.length)) + '\u0001';

const docOf = (...content: PMNode[]): PMNode => ({ type: 'doc', content });
const rawBlock = (format: 'html' | 'markdown', source: string): PMNode => ({
  type: 'rawBlock',
  attrs: { format, source },
});
const checkOf = (doc: PMNode) => check({ doc, path: 'docs/a.md' });

describe('scans stay linear', () => {
  it('reads a tag with many quoted attributes that fails at its end', () => {
    const tag = '<a' + ' x="a b"'.repeat(40) + ' / / >';
    within(() => sanitizeTag(tag));
    within(() => sanitizeHtml(`<p>${tag}</p>`));
    within(() => checkOf(docOf(rawBlock('html', tag))));
    // The tag is still read as before when it is well formed.
    expect(sanitizeTag('<a title="a b" href="#x">')?.html).toBe('<a title="a b" href="#x">');
  });

  it('reads many unclosed tags and headings in raw HTML', () => {
    for (const token of ['<a ', '<a "', '<h1>', '<h1 ', '<script', '<img ']) {
      const s = run(token);
      within(() => sanitizeHtml(s));
      within(() => checkOf(docOf(rawBlock('html', s))));
      within(() => docAnchors(docOf(rawBlock('html', s))));
      within(() => headingSlugs(docOf(rawBlock('html', s))));
    }
  });

  it('reads long runs of code marks and fences in raw Markdown', () => {
    for (const token of ['`', '``', '~~~', '[', '![', '![](', '[a]: x\n[']) {
      within(() => checkOf(docOf(rawBlock('markdown', run(token)))));
    }
  });

  it('reads raw Markdown in a heading', () => {
    for (const token of ['![', '![](', '<', '[']) {
      const doc = docOf({
        type: 'heading',
        attrs: { level: 2 },
        content: [
          { type: 'rawInline', attrs: { format: 'markdown', source: run(token) } },
          { type: 'rawInline', attrs: { format: 'html', source: run(token) } },
        ],
      });
      within(() => headingSlugs(doc));
    }
  });

  it('looks for secrets and local paths in long runs', () => {
    for (const token of [
      'token=',
      'token_a',
      'token_',
      'a_token=',
      'token = ',
      '?token=1234567890ab&',
      'password=x',
      'sk-proj-',
      '-----BEGIN PRIVATE KEY-----',
      'a.',
      'file://${',
      '/home/a.',
    ]) {
      const s = run(token);
      within(() => findSecrets(s));
      within(() => findLocalPaths(s));
    }
    // The rules still find what they are for.
    expect(findSecrets('API_TOKEN=abc123def456ghi').map((h) => h.name)).toEqual(['credential']);
    expect(findSecrets('API_TOKEN=abcdefghijklmnop')).toEqual([]);
    expect(findLocalPaths('see /home/ana/notes.txt.').map((h) => h.path)).toEqual([
      '/home/ana/notes.txt',
    ]);
  });

  it('reads a long frontmatter title', () => {
    within(() => docTitle(docOf(), `title: a${' '.repeat(SIZE)}b`, 'a.md'));
    expect(docTitle(docOf(), 'title:   Plan  \n', 'a.md')).toBe('Plan');
  });

  it('reads an SVG file that opens with many comments', () => {
    const svg = Buffer.from('<!---->'.repeat(40) + 'not an svg');
    within(() =>
      renderExport({
        doc: docOf({
          type: 'paragraph',
          content: [{ type: 'rawInline', attrs: { format: 'markdown', source: '![x](a.svg)' } }],
        }),
        path: 'docs/a.md',
        readAsset: () => svg,
        exportId: 'x',
        exportedAt: '2026-12-20T00:00:00.000Z',
      }),
    );
  });
});

describe('linear time: closing tags', () => {
  it('drops many stray close tags without scanning the open stack each time', () => {
    within(() => sanitizeHtml('<b>'.repeat(15000) + '</i>'.repeat(15000)));
  });
});

describe('linear time: quote-aware tags', () => {
  it('reads many tags whose quoted values never close', () => {
    for (const unit of ['<a title="', "<h2 title='", '<img alt="x" src="']) {
      const source = unit.repeat(20000);
      within(() => sanitizeHtml(source));
      within(() => headingSlugs(docOf(rawBlock('html', source))));
      within(() => checkOf(docOf(rawBlock('html', source))));
      within(() => checkOf(docOf(rawBlock('markdown', source))));
    }
  });

  it('reads many tags that never end and many nested headings', () => {
    within(() => sanitizeHtml('<a x=1 '.repeat(20000)));
    within(() =>
      headingSlugs(docOf(rawBlock('html', '<h2>a'.repeat(20000) + '</h2>'.repeat(20000)))),
    );
  });
});

describe('reference definitions in the HTML copy', () => {
  it('reads many unclosed titles in linear time', () => {
    const source = '[a]: x (\n'.repeat(30000);
    const t = performance.now();
    renderExport({
      doc: { type: 'doc', content: [{ type: 'rawBlock', attrs: { format: 'markdown', source } }] },
      path: 'docs/a.md',
      exportedAt: '2026-12-20T00:00:00.000Z',
      exportId: 'linear',
    });
    expect(performance.now() - t).toBeLessThan(500);
  });
});

describe('tags read whole in check', () => {
  it('stays linear on many tags that never end', () => {
    for (const [source, format] of [
      ['<a title="x '.repeat(20000), 'html'],
      ['<a title="x\n'.repeat(20000), 'markdown'],
      ['<b x=1>'.repeat(20000) + '<!--', 'html'],
    ] as const) {
      const doc: PMNode = {
        type: 'doc',
        content: [{ type: 'rawBlock', attrs: { format, source } }],
      };
      const t = performance.now();
      check({ doc, path: 'docs/a.md' });
      expect(performance.now() - t).toBeLessThan(500);
    }
  });

  it('checks the tags after many that never close their quote', () => {
    const opener = '<a title="';
    within(() => checkOf(docOf(rawBlock('html', run(opener)))));
    within(() => checkOf(docOf(rawBlock('markdown', run(opener)))));
    within(() => checkOf(docOf(rawBlock('markdown', run('<a title="x\n\n')))));
  });

  it('finds where many comments end', () => {
    within(() => checkOf(docOf(rawBlock('html', run('<!--a-->')))));
    within(() => sanitizeHtml(run('<!--a-->'), { image: () => null }));
  });
});
