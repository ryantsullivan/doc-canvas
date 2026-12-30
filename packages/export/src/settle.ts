import { OBJECT_CHAR, type PMNode } from '@doc-canvas/core';
import { INLINE_LEAVES, wholeBlockHidden } from './nodes.js';
import { isTextBlock } from './walk.js';

/** How a copy shows open suggestions: marked (`show`), or settled one way. */
export type SuggestionView = 'show' | 'original' | 'accepted';

/**
 * The doc with open suggestions settled one way: `original` drops proposed insertions and keeps
 * proposed deletions (the file on disk); `accepted` does the reverse; `show` keeps both, marked.
 */
export function settleSuggestions(
  doc: PMNode,
  mode: SuggestionView,
  origin?: Map<PMNode, PMNode>,
): PMNode {
  if (mode === 'show') return doc;
  const drop = mode === 'original' ? 'suggestionInsert' : 'suggestionDelete';
  const keepKind = mode === 'original' ? 'delete' : 'insert';
  const attrHidden = (n: PMNode) => {
    const s = n.attrs?.suggestion as { kind?: string } | null | undefined;
    return !!s && s.kind !== keepKind;
  };
  const hidden = (n: PMNode) => !!n.marks?.some((m) => m.type === drop);
  const blockHidden = wholeBlockHidden(attrHidden, hidden);
  // `keep`: the node stays and only loses its mark. So does a table's first row, so the table
  // keeps its header, and any block outside a list of blocks (a cell of a row, a summary), which
  // core's serializer always writes.
  const visit = (node: PMNode, keep = false): PMNode | null => {
    if (hidden(node)) return null;
    const s = node.attrs?.suggestion as { kind?: string } | null | undefined;
    if (s && s.kind !== keepKind && !keep) return null;
    const out: PMNode = { ...node };
    origin?.set(out, node);
    if (node.marks) {
      const marks = node.marks.filter(
        (m) => m.type !== 'suggestionInsert' && m.type !== 'suggestionDelete',
      );
      if (marks.length) out.marks = marks;
      else delete out.marks;
    }
    if (s) out.attrs = { ...node.attrs, suggestion: null };
    if (node.content) {
      // Only where core's serializer drops whole blocks: not cells of a row, nor a summary.
      const prune = BLOCK_LISTS.has(node.type);
      out.content = node.content
        .filter((c, i) => !prune || (node.type === 'table' && i === 0) || !blockHidden(c))
        .map((c, i) => visit(c, !prune || (node.type === 'table' && i === 0)))
        .filter((n): n is PMNode => n !== null);
    }
    return out;
  };
  return visit(doc) ?? { type: 'doc', content: [] };
}

const BLOCK_LISTS = new Set([
  'doc',
  'blockquote',
  'callout',
  'footnoteDef',
  'bulletList',
  'orderedList',
  'taskList',
  'listItem',
  'taskItem',
  'detailsContent',
  'table',
]);

/**
 * A doc as a copy shows it, with a map between its text and the live doc's text (both as core's
 * `indexText` gives them). Settling only drops content, never reorders it, so each character the
 * copy shows is one character of the live doc. Anchors are always kept on the live text: a thread
 * is found there and drawn in the copy, and a reviewer's selection in the copy is found back there.
 */
export interface SettledView {
  doc: PMNode;
  /** The copy's text. */
  text: string;
  /** The live doc's text. */
  liveText: string;
  /** A live range in the copy's text. `removed`: it had text and the copy shows none of it. */
  toSettled(from: number, to: number): { from: number; to: number; removed: boolean };
  /** A range of the copy's text in the live text. */
  toLive(from: number, to: number): { from: number; to: number };
}

export function settledView(live: PMNode, mode: SuggestionView): SettledView {
  if (mode === 'show') {
    const text = charSources(live).text;
    return {
      doc: live,
      text,
      liveText: text,
      toSettled: (from, to) => ({ from, to, removed: false }),
      toLive: (from, to) => ({ from, to }),
    };
  }
  const liveSrc = charSources(live, true);
  const origin = new Map<PMNode, PMNode>();
  const doc = settleSuggestions(live, mode, origin);
  const settledSrc = charSources(doc, true);
  // Where each live node's characters start: its separator, and its first character.
  const at = new Map<PMNode, { sep: number; first: number }>();
  for (const span of liveSrc.spans) {
    const e = at.get(span.node) ?? { sep: -1, first: -1 };
    if (span.sep) e.sep = span.at;
    else if (e.first < 0) e.first = span.at;
    at.set(span.node, e);
  }
  const n = settledSrc.text.length;
  const toLiveAt = new Int32Array(n);
  for (const span of settledSrc.spans) {
    const e = at.get(origin.get(span.node) ?? span.node);
    for (let k = 0; k < span.length; k++) {
      const i = e ? (span.sep ? e.sep : e.first + k) : -1;
      if (i < 0) throw new Error('A settled character has no place in the live text.');
      toLiveAt[span.at + k] = i;
    }
  }
  // keptBefore[i]: how many of the live characters before i the copy shows, which is where live
  // offset i falls in the copy's text.
  const kept = new Uint8Array(liveSrc.text.length);
  for (const i of toLiveAt) kept[i] = 1;
  const keptBefore = new Int32Array(liveSrc.text.length + 1);
  for (let i = 0; i < kept.length; i++) keptBefore[i + 1] = keptBefore[i]! + kept[i]!;
  const clampLive = (n: number) => Math.max(0, Math.min(liveSrc.text.length, n));
  const liveOf = (i: number) => (i < n ? toLiveAt[i]! : n > 0 ? toLiveAt[n - 1]! + 1 : 0);
  return {
    doc,
    text: settledSrc.text,
    liveText: liveSrc.text,
    toSettled(from, to) {
      const f = keptBefore[clampLive(from)]!;
      const t = keptBefore[clampLive(to)]!;
      return { from: f, to: t, removed: to > from && t === f };
    },
    toLive(from, to) {
      const f = liveOf(Math.max(0, Math.min(n, from)));
      const t = to > from ? toLiveAt[Math.min(n, to) - 1]! + 1 : f;
      return { from: f, to: t };
    },
  };
}

/**
 * A run of characters of `indexText`'s text that one node gives: from `at`, `length` of them, its
 * characters in order (a text node's text, an atom's object character), or the line break that
 * opens it (`sep`).
 */
interface Span {
  node: PMNode;
  at: number;
  length: number;
  sep: boolean;
}

/**
 * The text core's `indexText` gives a doc, and with `spans` the nodes its characters come from.
 */
function charSources(doc: PMNode, spans = false): { text: string; spans: Span[] } {
  let text = '';
  const out: Span[] = [];
  const add = (node: PMNode, chars: string, sep: boolean) => {
    if (spans) out.push({ node, at: text.length, length: chars.length, sep });
    text += chars;
  };
  const walk = (node: PMNode) => {
    if (node.type === 'text') {
      const t = node.text ?? '';
      if (t) add(node, t, false);
      return;
    }
    if (!node.content && !isTextBlock(node.type)) {
      if (!INLINE_LEAVES.has(node.type) && text.length > 0) add(node, '\n', true);
      add(node, OBJECT_CHAR, false);
      return;
    }
    if (isTextBlock(node.type) && text.length > 0) add(node, '\n', true);
    for (const c of node.content ?? []) walk(c);
  };
  walk(doc);
  return { text, spans: out };
}
