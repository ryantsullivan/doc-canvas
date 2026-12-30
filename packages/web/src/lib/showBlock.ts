import type { EditorView } from '@tiptap/pm/view';

/** What stays free above and below, for the bars that lie over the page. */
const ROOM = { top: 72, bottom: 56 };

/**
 * Scrolls as far as it takes to show a block that was just put in, once a picture in it has its size.
 * `from` is where the page was when the person asked for it: if it is elsewhere by now, it stays there.
 */
export function showBlock(view: EditorView, pos: number, from = scrollY): void {
  requestAnimationFrame(() => {
    if (view.isDestroyed) return;
    const block = view.nodeDOM(pos);
    if (!(block instanceof HTMLElement)) return;
    const show = () => {
      // The person has gone on elsewhere.
      if (!block.isConnected || Math.abs(scrollY - from) > 1) return;
      const { top, bottom } = block.getBoundingClientRect();
      const over = Math.min(bottom - (innerHeight - ROOM.bottom), top - ROOM.top);
      if (over <= 0) return;
      const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
      scrollBy({ top: over, behavior: still ? 'instant' : 'smooth' });
    };
    const picture = block.querySelector('img');
    if (picture && !picture.complete) picture.addEventListener('load', show, { once: true });
    else show();
  });
}
