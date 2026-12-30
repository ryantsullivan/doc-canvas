import { describe, expect, it } from 'vitest';
import type { Node } from '@tiptap/pm/model';
import { docSchema, listSuggestions, rangeReader, suggestionRanges } from '@doc-canvas/core';
import { allOf, commentedText, hasText } from '../src/lib/inDoc';

const schema = docSchema();
let seed = 11;
const upTo = (n: number) => (seed = (seed * 48271) % 2147483647) % n;

/** Text with marks of suggestions and comments here and there. */
function words(): Node[] {
  return Array.from({ length: upTo(4) }, () => {
    const id = `s_${String(upTo(4))}`;
    const marks = [
      [],
      [schema.marks.suggestionInsert!.create({ id })],
      [schema.marks.suggestionDelete!.create({ id })],
      [schema.marks.comment!.create({ id: `c_${String(upTo(3))}` })],
    ][upTo(4)]!;
    return schema.text(['one ', 'two', ' three'][upTo(3)]!, marks);
  });
}
const paragraph = () => schema.nodes.paragraph!.create(null, words());
function block(): Node {
  const of = (name: string, content?: Node[], attrs = {}) =>
    schema.nodes[name]!.create(attrs, content);
  const suggestion = { id: `s_${String(upTo(4))}`, kind: 'insert', author: 'claude', reason: '' };
  return [
    paragraph,
    paragraph,
    () => of('heading', words(), { level: 2 }),
    () => of('horizontalRule'),
    () => of('horizontalRule', undefined, { suggestion }),
    () => of('codeBlock', [schema.text('x')], { suggestion }),
    () => of('bulletList', [of('listItem', [paragraph()]), of('listItem', [paragraph()])]),
    () => of('blockquote', [paragraph(), of('heading', words(), { level: 3 })]),
  ][upTo(8)]!();
}
const docs = Array.from({ length: 300 }, () =>
  schema.nodes.doc!.create(null, Array.from({ length: 1 + upTo(9) }, block)),
);

describe('what is remembered of each block', () => {
  it('finds nodes and comments as a walk of the whole document does', () => {
    for (const doc of docs)
      for (const name of ['heading', 'bulletList', 'codeBlock'] as const) {
        const walked: { node: Node; pos: number }[] = [];
        doc.descendants((node, pos) => {
          if (node.type.name === name) walked.push({ node, pos });
        });
        expect(allOf(doc, name)).toEqual(walked);
      }
    for (const doc of docs) {
      const walked: { id: string; from: number; to: number }[] = [];
      doc.descendants((node, pos) => {
        for (const mark of node.marks)
          if (mark.type.name === 'comment')
            walked.push({ id: String(mark.attrs.id), from: pos, to: pos + node.nodeSize });
      });
      expect(commentedText(doc)).toEqual(walked);
      expect(hasText(doc)).toBe(doc.textContent !== '');
    }
  });

  it('reads ranges as the document itself does', () => {
    for (const doc of docs) {
      const ranges = suggestionRanges(doc);
      for (const r of ranges) {
        const near = doc.nodeAt(r.from)!;
        if (r.block) expect((near.attrs.suggestion as { id: string }).id).toBe(r.id);
        else expect(near.marks.some((m) => m.attrs.id === r.id)).toBe(true);
      }
      expect(ranges.map((r) => r.from)).toEqual(ranges.map((r) => r.from).sort((a, b) => a - b));
      const { text, inline } = rangeReader(doc);
      for (const r of ranges.filter((range) => !range.block))
        expect(text(r.from, r.to, '\n')).toBe(doc.textBetween(r.from, r.to, '\n', ' '));
      for (let i = 0; i < 10; i++) {
        const [from, to] = [upTo(doc.content.size + 1), upTo(doc.content.size + 1)].sort(
          (a, b) => a - b,
        ) as [number, number];
        expect(text(from, to, '')).toBe(doc.textBetween(from, to, '', ' '));
        const nodes: Node[] = [];
        doc.nodesBetween(from, to, (n) => void (n.isInline && nodes.push(n)));
        if (from < to) expect(inline(from, to)).toEqual(nodes);
      }
      expect(new Set(listSuggestions(doc).map((s) => s.id))).toEqual(
        new Set(ranges.map((r) => r.id)),
      );
    }
  });

  it('gives the same answer for the same document, and another after an edit', () => {
    const doc = schema.nodes.doc!.create(null, [
      schema.nodes.heading!.create({ level: 1 }, schema.text('A')),
      paragraph(),
    ]);
    expect(allOf(doc, 'heading')).toBe(allOf(doc, 'heading'));
    const longer = doc.copy(doc.content.addToStart(paragraph()));
    expect(allOf(longer, 'heading')[0]!.pos).toBe(longer.firstChild!.nodeSize);
  });
});
