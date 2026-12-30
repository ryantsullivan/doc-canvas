export interface Place {
  top: number;
  left: number;
}

const GAP = 6;

/**
 * Where a toolbar goes beside a block: above it or else below it, at its right end, where the line above
 * most often has no words, or in the middle: the first of these that is in the window, clear of the bars
 * there, and lies over no words. Where none is, over the words that are above it, and within the block when
 * neither its top nor its foot is in sight. Null when the block is out of sight.
 */
export function placeBar(block: HTMLElement, bar: HTMLElement): Place | null {
  const r = block.getBoundingClientRect();
  const [w, h] = [bar.offsetWidth, bar.offsetHeight];
  const ceiling = (document.querySelector('.dc-topbar')?.getBoundingClientRect().bottom ?? 0) + 4;
  const foot = document.querySelector('.dc-statusbar')?.getBoundingClientRect().top ?? innerHeight;
  const review = document.querySelector('.dc-review-bar');
  const reviewTop = review?.checkVisibility() ? review.getBoundingClientRect().top : innerHeight;
  const floor = Math.min(foot, reviewTop, innerHeight) - 4;
  if (r.bottom < ceiling || r.top > floor) return null;

  // Beside the comments panel where that lies over the page.
  const panel = document.querySelector('.dc-side-panel[data-mode="panel"]:not([hidden])');
  const right = panel?.getBoundingClientRect().left ?? document.documentElement.clientWidth;
  const into = (left: number) => Math.max(8, Math.min(left, right - 8 - w));
  const [middle, end] = [into(r.left + (r.width - w) / 2), into(r.right - w)];
  const [above, below] = [r.top - GAP - h, r.bottom + GAP];

  const words = [block, block.closest('.react-renderer')].flatMap((el) =>
    [el?.previousElementSibling, el?.nextElementSibling].flatMap((next) => linesOf(next)),
  );
  const isClear = ({ top, left }: Place) =>
    !words.some(
      (l) => l.left < left + w && l.right > left && l.top + 3 < top + h && l.bottom - 3 > top,
    );
  const places = [above, below]
    .filter((top) => top >= ceiling && top + h <= floor)
    .flatMap((top) => [
      { top, left: end },
      { top, left: middle },
    ]);
  return places.find(isClear) ?? places[0] ?? { top: Math.max(ceiling, r.top + GAP), left: middle };
}

/** The lines of words in an element, as boxes. */
function linesOf(el: Element | null | undefined): DOMRect[] {
  if (!el) return [];
  const range = document.createRange();
  range.selectNodeContents(el);
  return [...range.getClientRects()].filter((box) => box.width > 1);
}
