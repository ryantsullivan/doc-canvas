import { describe, expect, it } from 'vitest';
import { getSchema } from '@tiptap/core';
import { coreExtensions, docSchema, parseMarkdown } from '@doc-canvas/core';
import { Node as PMNode } from '@tiptap/pm/model';
import { withFeatures } from '../src/editor/extensions';
import { blockExtensions } from '../src/features/blocks';
import { fileUrl } from '../src/features/blocks/paths';
import {
  fenceLanguage,
  languageLabel,
  searchLanguages,
  withLanguage,
} from '../src/features/blocks/languages';
import { grammarFor, highlightTokens, loadHighlighter } from '../src/features/blocks/highlight';
import { footnoteNumbers, nextFootnoteLabel } from '../src/features/blocks/footnoteModel';

const doc = (md: string) => PMNode.fromJSON(docSchema(), parseMarkdown(md).doc);

describe('blocks keep the core schema', () => {
  it('every node and mark has the same spec with the node views in place', () => {
    const core = docSchema();
    const ours = getSchema(withFeatures(coreExtensions(), blockExtensions('docs/a.md')));
    expect([...Object.keys(ours.nodes)]).toEqual([...Object.keys(core.nodes)]);
    expect([...Object.keys(ours.marks)]).toEqual([...Object.keys(core.marks)]);
    for (const [name, type] of Object.entries(core.nodes)) {
      const mine = ours.nodes[name]!;
      const pick = (t: typeof type) => ({
        content: t.spec.content,
        group: t.spec.group,
        inline: t.spec.inline,
        atom: t.spec.atom,
        marks: t.spec.marks,
        attrs: Object.fromEntries(
          Object.entries(t.spec.attrs ?? {}).map(([k, a]) => [k, a.default as unknown]),
        ),
      });
      expect(pick(mine), name).toEqual(pick(type));
    }
  });
});

describe('file URLs', () => {
  it('resolves paths relative to the doc onto the files route', () => {
    expect(fileUrl('docs/plan.md', 'assets/a b.png')).toBe('/api/doc/files/docs/assets/a%20b.png');
    expect(fileUrl('docs/plan.md', './img/x.png')).toBe('/api/doc/files/docs/img/x.png');
    expect(fileUrl('docs/sub/plan.md', '../shared/x%20y.png')).toBe(
      '/api/doc/files/docs/shared/x%20y.png',
    );
    expect(fileUrl('plan.md', 'x.png')).toBe('/api/doc/files/x.png');
  });
  it('leaves absolute URLs and data alone', () => {
    expect(fileUrl('a.md', 'https://example.com/x.png')).toBe('https://example.com/x.png');
    expect(fileUrl('a.md', '/api/doc/files/x.png')).toBe('/api/doc/files/x.png');
    expect(fileUrl('a.md', '')).toBe('');
  });
});

describe('code languages', () => {
  it('reads and rewrites the fence info, keeping metadata', () => {
    expect(fenceLanguage('ts title="a.ts"')).toBe('ts');
    expect(fenceLanguage(null)).toBeNull();
    expect(withLanguage('ts title="a.ts"', 'rust')).toBe('rust title="a.ts"');
    expect(withLanguage('ts', null)).toBeNull();
    expect(languageLabel('ts')).toBe('TypeScript');
    expect(languageLabel('mermaid')).toBe('Mermaid');
    expect(languageLabel('plantuml')).toBe('plantuml');
    expect(languageLabel(null)).toBe('Plain text');
  });
  it('searches by label, name and alias', () => {
    expect(searchLanguages('py')[0]?.id).toBe('python');
    expect(searchLanguages('yml')[0]?.id).toBe('yaml');
    expect(searchLanguages('script').map((l) => l.id)).toEqual(['javascript', 'typescript']);
  });
  it('highlights with the bundled grammars only', async () => {
    await loadHighlighter();
    expect(grammarFor('ts')).toBe('typescript');
    expect(grammarFor('plaintext')).toBeNull();
    expect(grammarFor('nonsense')).toBeNull();
    const tokens = highlightTokens('const a = 1;', 'javascript');
    expect(tokens[0]).toEqual({ from: 0, to: 5, className: 'hljs-keyword' });
  });
});

describe('footnotes', () => {
  it('numbers labels by their first reference and finds the next free label', () => {
    const d = doc('B.[^b] A.[^a] B again.[^b]\n\n[^a]: a\n\n[^b]: b\n\n[^1]: one\n');
    expect([...footnoteNumbers(d)]).toEqual([
      ['b', 1],
      ['a', 2],
    ]);
    expect(nextFootnoteLabel(d)).toBe('2');
  });
});
