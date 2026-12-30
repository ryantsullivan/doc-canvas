import { describe, expect, it } from 'vitest';
import { getSchema } from '@tiptap/core';
import { AllSelection, EditorState, NodeSelection, TextSelection } from '@tiptap/pm/state';
import type { Node as PMNode } from '@tiptap/pm/model';
import { coreExtensions, parseMarkdown } from '@doc-canvas/core';
import {
  commentableBlock,
  inSelection,
  sectionRange,
  sectionSelection,
  selectionAt,
} from '../src/features/contextMenu/place';

const schema = getSchema(coreExtensions());

function open(markdown: string): EditorState {
  return EditorState.create({ schema, doc: schema.nodeFromJSON(parseMarkdown(markdown).doc) });
}

function posOf(doc: PMNode, text: string): number {
  let at = -1;
  doc.descendants((node, pos) => {
    const i = node.isText ? node.text!.indexOf(text) : -1;
    if (at < 0 && i >= 0) at = pos + i;
  });
  if (at < 0) throw new Error(`no text "${text}"`);
  return at;
}

const at = (state: EditorState, text: string) => {
  const pos = posOf(state.doc, text);
  return state.apply(state.tr.setSelection(TextSelection.create(state.doc, pos)));
};

describe('what a right-click selects', () => {
  it('puts the cursor there, and keeps a selection it lands in', () => {
    const state = open('One two three.\n');
    const two = posOf(state.doc, 'two');
    expect(selectionAt(state, two, 0).from).toBe(two);
    expect(selectionAt(state, two, 0).empty).toBe(true);
    const picked = state.apply(
      state.tr.setSelection(TextSelection.create(state.doc, two, two + 3)),
    );
    expect(selectionAt(picked, two + 1, 0)).toBe(picked.selection);
    expect(selectionAt(picked, two + 6, 0).empty).toBe(true);
  });

  it('selects the whole of a picture', () => {
    const state = open('Text.\n\n![A cat](cat.png)\n');
    let pos = -1;
    state.doc.descendants((n, p) => void (n.type.name === 'image' && (pos = p)));
    expect(selectionAt(state, pos, pos)).toBeInstanceOf(NodeSelection);
    const all = state.apply(state.tr.setSelection(new AllSelection(state.doc)));
    expect(selectionAt(all, pos, pos)).toBe(all.selection);
  });

  it('counts no place as in an empty selection', () => {
    const state = open('One.\n');
    expect(inSelection(state.selection, state.selection.from)).toBe(false);
  });
});

describe('the block a comment can go on', () => {
  const doc =
    '# Title\n\nWords.\n\n- An item\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n```\ncode\n```\n';
  it.each([
    ['Title', 'heading'],
    ['Words', 'paragraph'],
    ['An item', 'item'],
    ['1', 'cell'],
  ])('calls %s a %s', (text, noun) => {
    const state = at(open(doc), text);
    const block = commentableBlock(state)!;
    expect(block.noun).toBe(noun);
    expect(state.doc.textBetween(block.from, block.to)).toMatch(text);
  });

  it('leaves out code and empty paragraphs', () => {
    expect(commentableBlock(at(open(doc), 'code'))).toBeNull();
    expect(commentableBlock(open(''))).toBeNull();
  });
});

describe('a section', () => {
  const state = open('# A\n\nIntro.\n\n## B\n\nInside.\n\n### C\n\nMore.\n\n## D\n\nAfter.\n');
  const words = (heading: string) => {
    const s = sectionSelection(state.doc, posOf(state.doc, heading) - 1)!;
    return state.doc.textBetween(s.from, s.to, ' ');
  };
  it('runs to the next heading at its level or above', () => {
    expect(words('B')).toBe('B Inside. C More.');
    expect(words('D')).toBe('D After.');
    expect(words('A')).toBe('A Intro. B Inside. C More. D After.');
  });
  it('takes in a picture at its end', () => {
    const doc = open('## A\n\nIntro.\n\n![A cat](cat.png)\n\n## B\n').doc;
    const range = sectionRange(doc, 0)!;
    expect(doc.cut(range.from, range.to).lastChild!.type.name).toBe('image');
  });
  it('is nothing where there is no heading', () => {
    expect(sectionSelection(state.doc, posOf(state.doc, 'Intro') - 1)).toBeNull();
  });
});
