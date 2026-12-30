import type { Editor } from '@tiptap/core';

/**
 * Scrolls a position of the page to a third of the window's height, unless it is well in view: clear
 * of the bars at the top and at the foot. The editor scrolls only to a cursor that has the keys.
 */
export function scrollToPos(editor: Editor, pos: number): void {
  requestAnimationFrame(() => {
    if (editor.isDestroyed) return;
    const at = editor.view.coordsAtPos(Math.min(pos, editor.state.doc.content.size));
    if (at.top >= 140 && at.bottom <= innerHeight - 120) return;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    scrollTo({ top: scrollY + at.top - innerHeight / 3, behavior: still ? 'auto' : 'smooth' });
  });
}
