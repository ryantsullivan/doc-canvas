import type { Editor } from '@tiptap/core';

/**
 * Requests from node views and keys to what edits a block (a formula, alt text, a chart, the rows of a diagram), so a
 * node view does not have to host its own popover. A chart at -1 is a new one, for the cursor.
 */
export type BlockRequest = { kind: 'math' | 'alt' | 'chart' | 'rows'; pos: number };

const targets = new WeakMap<Editor, EventTarget>();

function target(editor: Editor): EventTarget {
  let t = targets.get(editor);
  if (!t) targets.set(editor, (t = new EventTarget()));
  return t;
}

export function requestEdit(editor: Editor, request: BlockRequest): void {
  target(editor).dispatchEvent(new CustomEvent('request', { detail: request }));
}

export function onEditRequest(editor: Editor, fn: (r: BlockRequest) => void): () => void {
  const listener = (e: Event) => fn((e as CustomEvent<BlockRequest>).detail);
  target(editor).addEventListener('request', listener);
  return () => target(editor).removeEventListener('request', listener);
}
