import { describe, expect, it } from 'vitest';
import { Node } from '@tiptap/pm/model';
import { Transform } from '@tiptap/pm/transform';
import {
  acceptSuggestion,
  CLAUDE,
  docSchema,
  listSuggestions,
  parseMarkdown,
  rejectSuggestion,
  serializeMarkdown,
  settleAll,
  suggestInsertBlocks,
  suggestReplace,
  suggestionRanges,
  type SuggestionMeta,
} from '../src/index.js';

const schema = docSchema();
const load = (md: string) => Node.fromJSON(schema, parseMarkdown(md).doc);
const md = (doc: Node, mode: 'original' | 'accepted' = 'original') =>
  serializeMarkdown(doc.toJSON(), { suggestions: mode });
const meta = (id: string, reason = 'Tighter'): SuggestionMeta => ({
  id,
  author: CLAUDE,
  reason,
  createdAt: '2026-12-20T00:00:00Z',
});

/** Position of a substring in the doc's first textblock. */
function find(doc: Node, text: string): [number, number] {
  let found: [number, number] | null = null;
  doc.descendants((node, pos) => {
    if (found || !node.isText) return;
    const i = node.text!.indexOf(text);
    if (i >= 0) found = [pos + i, pos + i + text.length];
  });
  if (!found) throw new Error(`not found: ${text}`);
  return found;
}

describe('suggestions', () => {
  it('proposes a replacement without changing the original text on disk', () => {
    const doc = load('The quick brown fox.\n');
    const [from, to] = find(doc, 'quick');
    const tr = suggestReplace(new Transform(doc), from, to, 'slow', meta('s1'));
    expect(md(tr.doc)).toBe('The quick brown fox.\n');
    expect(md(tr.doc, 'accepted')).toBe('The slow brown fox.\n');
    expect(listSuggestions(tr.doc)).toEqual([
      expect.objectContaining({ id: 's1', inserted: 'slow', deleted: 'quick', reason: 'Tighter' }),
    ]);
  });

  it('shows that words were left out between the parts of one suggestion', () => {
    let tr = new Transform(load('The quick brown fox jumps over the lazy dog.\n'));
    tr = suggestReplace(tr, ...find(tr.doc, 'quick'), 'slow', meta('s1'));
    tr = suggestReplace(tr, ...find(tr.doc, 'lazy'), 'busy', meta('s1'));
    expect(listSuggestions(tr.doc)).toEqual([
      expect.objectContaining({ id: 's1', inserted: 'slow … busy', deleted: 'quick … lazy' }),
    ]);
  });

  it('accepts and rejects', () => {
    const doc = load('The quick brown fox.\n');
    const [from, to] = find(doc, 'quick');
    const proposed = suggestReplace(new Transform(doc), from, to, 'slow', meta('s1')).doc;
    expect(md(acceptSuggestion(new Transform(proposed), 's1').doc)).toBe('The slow brown fox.\n');
    expect(md(rejectSuggestion(new Transform(proposed), 's1').doc)).toBe('The quick brown fox.\n');
    expect(listSuggestions(acceptSuggestion(new Transform(proposed), 's1').doc)).toEqual([]);
  });

  it('proposes and accepts whole new blocks', () => {
    const doc = load('# Plan\n\nIntro.\n');
    const end = doc.content.size;
    const blocks = load('## Risks\n\nThe launch may slip.\n').content.content;
    const tr = suggestInsertBlocks(new Transform(doc), end, blocks, meta('s2', 'Add risks'));
    expect(md(tr.doc)).toBe('# Plan\n\nIntro.\n');
    expect(md(acceptSuggestion(new Transform(tr.doc), 's2').doc)).toBe(
      '# Plan\n\nIntro.\n\n## Risks\n\nThe launch may slip.\n',
    );
    const rejected = rejectSuggestion(new Transform(tr.doc), 's2').doc;
    expect(md(rejected)).toBe('# Plan\n\nIntro.\n');
    expect(rejected.childCount).toBe(2);
  });

  it('settles all suggestions at once', () => {
    let doc = load('One two three.\n');
    const [a, b] = find(doc, 'One');
    doc = suggestReplace(new Transform(doc), a, b, '1', meta('s1')).doc;
    const [c, d] = find(doc, 'three');
    doc = suggestReplace(new Transform(doc), c, d, '3', meta('s2')).doc;
    expect(listSuggestions(doc)).toHaveLength(2);
    expect(md(settleAll(new Transform(doc), 'accept').doc)).toBe('1 two 3.\n');
    expect(md(settleAll(new Transform(doc), 'reject').doc)).toBe('One two three.\n');
  });

  it('settles a suggestion in a list item that has no paragraph', () => {
    // Clearing the first block gives the item the paragraph it lacks, which moves what comes after.
    const text = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
    const suggestion = { ...meta('s1'), author: 'claude', kind: 'insert' };
    const rule = { type: 'horizontalRule', attrs: { suggestion } };
    const list = { type: 'bulletList', content: [{ type: 'listItem', content: [rule] }] };
    const json = { type: 'doc', content: [text('One'), list, text('Two'), rule] };
    const doc = Node.fromJSON(schema, json);
    const accepted = settleAll(new Transform(doc), 'accept').doc;
    expect(suggestionRanges(accepted)).toEqual([]);
    expect(accepted.child(3).type.name).toBe('horizontalRule');
    expect(md(settleAll(new Transform(doc), 'reject').doc)).toBe('One\n\nTwo\n');
  });

  it('replaces its own pending insertion instead of striking it', () => {
    let doc = load('A b c.\n');
    const [a, b] = find(doc, 'b');
    doc = suggestReplace(new Transform(doc), a, b, 'bee', meta('s1')).doc;
    const [c, d] = find(doc, 'bee');
    doc = suggestReplace(new Transform(doc), c, d, 'B', meta('s2')).doc;
    expect(md(doc, 'accepted')).toBe('A B c.\n');
    expect(md(doc)).toBe('A b c.\n');
  });
});

describe('suggestion review regressions', () => {
  const person: SuggestionMeta = {
    id: 'p1',
    author: { kind: 'person', name: 'Nora' },
    reason: '',
    createdAt: '2026-12-20T00:00:00Z',
  };

  it('proposes a code block and a rule, and keeps them out of the file until accepted', () => {
    const doc = load('Intro.\n');
    const blocks = load('## Example\n\n```js\nx()\n```\n\n---\n').content.content;
    const tr = suggestInsertBlocks(new Transform(doc), doc.content.size, blocks, meta('s1'));
    expect(md(tr.doc)).toBe('Intro.\n');
    expect(listSuggestions(tr.doc)[0]?.inserted).toContain('x()');
    expect(md(acceptSuggestion(new Transform(tr.doc), 's1').doc)).toBe(
      'Intro.\n\n## Example\n\n```js\nx()\n```\n\n---\n',
    );
    expect(md(rejectSuggestion(new Transform(tr.doc), 's1').doc)).toBe('Intro.\n');
  });

  it('removes a rejected list entirely', () => {
    const doc = load('Intro.\n');
    const blocks = load('- a\n- b\n').content.content;
    const tr = suggestInsertBlocks(new Transform(doc), doc.content.size, blocks, meta('s1'));
    const rejected = rejectSuggestion(new Transform(tr.doc), 's1').doc;
    expect(md(rejected)).toBe('Intro.\n');
    expect(rejected.childCount).toBe(1);
  });

  it('proposes deleting a section with a code block in it', () => {
    const doc = load('Keep.\n\n## Old\n\nText.\n\n```\ncode\n```\n');
    const from = doc.child(0).nodeSize;
    const tr = suggestReplace(new Transform(doc), from, doc.content.size, '', meta('s1'));
    expect(md(tr.doc)).toBe(md(doc));
    expect(md(acceptSuggestion(new Transform(tr.doc), 's1').doc)).toBe('Keep.\n');
  });

  it("leaves another author's open insertion alone", () => {
    let doc = load('A b c.\n');
    const [a, b] = find(doc, 'b');
    doc = suggestReplace(new Transform(doc), b, b, 'very ', person).doc;
    expect(md(doc, 'accepted')).toBe('A bvery  c.\n');
    const end = find(doc, ' c.')[1];
    doc = suggestReplace(new Transform(doc), a, end, 'Z.', meta('s2')).doc;
    expect(
      listSuggestions(doc)
        .map((s) => s.id)
        .sort(),
    ).toEqual(['p1', 's2']);
  });

  it('does not take over an earlier deletion', () => {
    let doc = load('The quick brown fox.\n');
    const [a, b] = find(doc, 'quick');
    doc = suggestReplace(new Transform(doc), a, b, 'slow', meta('s1')).doc;
    const [c] = find(doc, 'The');
    const [, d] = find(doc, 'brown');
    doc = suggestReplace(new Transform(doc), c, d, '', { ...person, id: 's2' }).doc;
    const accepted = acceptSuggestion(new Transform(doc), 's1').doc;
    expect(md(accepted)).toBe('The slow brown fox.\n');
  });

  it('cleans up proposed blocks when the same author deletes them', () => {
    const doc = load('Intro.\n');
    const blocks = load('## Risks\n\nSlip.\n').content.content;
    const proposed = suggestInsertBlocks(
      new Transform(doc),
      doc.content.size,
      blocks,
      meta('s1'),
    ).doc;
    const start = proposed.child(0).nodeSize;
    const tr = suggestReplace(
      new Transform(proposed),
      start,
      proposed.content.size,
      '',
      meta('s2'),
    );
    expect(tr.doc.childCount).toBe(1);
    expect(md(tr.doc, 'accepted')).toBe('Intro.\n');
  });
});
