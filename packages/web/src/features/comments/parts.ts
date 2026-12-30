import type { Node as PMNode } from '@tiptap/pm/model';
import type { Editor } from '@tiptap/core';
import type * as Y from 'yjs';
import {
  blockAnchor,
  commentedBlock,
  findCommentedBlock,
  indexText,
  newId,
  type Anchor,
  type AnchorPart,
  type CommentThread,
  type PMNode as CoreNode,
} from '@doc-canvas/core';
import { anchorFor, type Range } from './marks';
import { returnToDraft, type ClaudeRequest, type CommentsUiStore } from './store';
import { createThread } from './threads';

/**
 * A thread on a named part of a diagram has no mark (a diagram is one object, it cannot carry one):
 * its anchor's quote is empty, its context is the text around the diagram, and `anchor.part` names
 * the diagram and the part, so the studio keeps the anchor as it is and never places a mark.
 */
export type DiagramPart = AnchorPart;

export function partOf(thread: CommentThread): DiagramPart | null {
  const part = thread.anchor.part;
  return part && typeof part.diagram === 'string' && part.diagram && typeof part.name === 'string'
    ? part
    : null;
}

/** Where each diagram of the doc is, by diagram id (the first one, if two share an id). */
export function diagramPositions(doc: PMNode): Map<string, Range> {
  const out = new Map<string, Range>();
  doc.descendants((node, pos) => {
    if (node.type.name === 'diagram') {
      const id = String(node.attrs.id ?? '');
      if (id && !out.has(id)) out.set(id, { from: pos, to: pos + node.nodeSize });
      return false;
    }
    return true;
  });
  return out;
}

/** The range of the block each thread without a mark is on, by thread id. */
export function partRanges(doc: PMNode, threads: readonly CommentThread[]): Map<string, Range> {
  const out = new Map<string, Range>();
  const onBlocks = threads.filter((t) => commentedBlock(t.anchor));
  if (onBlocks.length) {
    const json = doc.toJSON() as CoreNode;
    const text = indexText(json);
    for (const t of onBlocks) {
      const pos = findCommentedBlock(json, t.anchor, text)?.pos;
      const node = pos === undefined ? null : doc.nodeAt(pos);
      if (node) out.set(t.id, { from: pos!, to: pos! + node.nodeSize });
    }
  }
  if (!threads.some(partOf)) return out;
  const diagrams = diagramPositions(doc);
  for (const t of threads) {
    const part = partOf(t);
    const range = part && diagrams.get(part.diagram);
    if (range) out.set(t.id, range);
  }
  return out;
}

/** Starts a thread on one part of the diagram at `pos` and opens its composer in the rail. */
export function startPartThread(
  editor: Editor,
  ydoc: Y.Doc,
  store: CommentsUiStore,
  pos: number,
  part: DiagramPart,
  kind: 'comment' | 'claude',
): void {
  if (returnToDraft(store)) return;
  const id = newId('c');
  const around = anchorFor(editor.state.doc, pos, pos);
  const anchor: Anchor = { ...around, quote: '', part };
  createThread(ydoc, { id, anchor, status: 'open', toClaude: kind === 'claude' });
  store.set({ active: id, composing: { id, kind }, panelOpen: true });
}

/** Starts a thread on the whole block at `pos`, one that takes no marks. */
export function startBlockThread(
  editor: Editor,
  ydoc: Y.Doc,
  store: CommentsUiStore,
  pos: number,
  kind: 'comment' | 'claude',
  request?: ClaudeRequest,
): void {
  if (returnToDraft(store)) return;
  const { doc } = editor.state;
  const anchor = blockAnchor(doc.toJSON() as CoreNode, pos, doc.nodeAt(pos)?.type.name ?? '');
  if (!anchor) return;
  const id = newId('c');
  createThread(ydoc, { id, anchor, status: 'open', toClaude: kind === 'claude' });
  store.set({ active: id, composing: { id, kind, request }, panelOpen: true });
}

/** What a thread's card says it is on, when that is not words: the block, or the part of a diagram. */
export function whereOf(thread: CommentThread): string | null {
  const part = partOf(thread);
  if (part) return partQuote(part);
  const kind = commentedBlock(thread.anchor);
  if (!kind) return null;
  const words = thread.anchor.part?.text;
  return `The ${kind}${words ? `: ${words}` : ''}`;
}

/** What a part thread's card says it is on. */
export function partQuote(part: DiagramPart): string {
  return part.text ? `${part.text} (in the diagram)` : `${part.name} (in the diagram)`;
}
