import { describe, expect, it } from 'vitest';
import { EditorState, type Plugin } from '@tiptap/pm/state';
import { BlockIds, SKIP_TRACKING, docSchema } from '../src/index.js';

// Naming new blocks happens in an appended transaction. y-tiptap lets the last doc-changing
// transaction of a dispatch decide whether the batch goes into undo history, so that appended
// transaction must follow the edit it names: Enter then Mod-Z has to take the new paragraph away.

function state() {
  const schema = docSchema();
  const plugins = (BlockIds.config.addProseMirrorPlugins as () => Plugin[]).call({});
  const doc = schema.node('doc', null, [
    schema.node('paragraph', { bid: 'b_first' }, [schema.text('First line.')]),
  ]);
  return EditorState.create({ schema, doc, plugins });
}

function split(s: EditorState) {
  return s.tr.split(s.doc.content.size - 1);
}

describe('block ids and undo history', () => {
  it('keeps the ids of a person’s new block in history with the edit', () => {
    const s = state();
    const { transactions } = s.applyTransaction(split(s));
    expect(transactions).toHaveLength(2);
    expect(transactions[1]!.getMeta('addToHistory')).not.toBe(false);
    // Suggesting mode never turns the naming into a proposal.
    expect(transactions[1]!.getMeta(SKIP_TRACKING)).toBe(true);
  });

  it('keeps the ids out of history when the edit itself is kept out (a load)', () => {
    const s = state();
    const { transactions } = s.applyTransaction(split(s).setMeta('addToHistory', false));
    expect(transactions).toHaveLength(2);
    expect(transactions[1]!.getMeta('addToHistory')).toBe(false);
  });

  it('names the new block', () => {
    const s = state();
    const { state: next } = s.applyTransaction(split(s));
    const bids: unknown[] = [];
    next.doc.forEach((n) => bids.push(n.attrs.bid));
    expect(bids[0]).toBe('b_first');
    expect(bids[1]).toEqual(expect.any(String));
    expect(bids[1]).not.toBe('b_first');
  });
});
