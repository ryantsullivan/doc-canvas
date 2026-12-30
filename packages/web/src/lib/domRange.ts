import type { EditorView } from '@tiptap/pm/view';

/** A stretch of the doc as the browser has it, to mark it on the screen without a change to the doc. */
export function domRange(view: EditorView, from: number, to: number): Range {
  const range = new Range();
  const [start, end] = [view.domAtPos(from, 1), view.domAtPos(to, -1)];
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return range;
}
