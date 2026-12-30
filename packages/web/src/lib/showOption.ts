/**
 * Scrolls a list as far as it takes to show one of its options. `scrollIntoView` scrolls the page too,
 * where the list is still being placed and is partly out of the window.
 */
export function showOption(list: HTMLElement, option: Element | null): void {
  if (!option) return;
  const box = list.getBoundingClientRect();
  const { top, bottom } = option.getBoundingClientRect();
  const room = getComputedStyle(list);
  const edge = box.top + list.clientTop;
  const start = edge + (parseFloat(room.scrollPaddingTop) || 0);
  const end = edge + list.clientHeight - (parseFloat(room.scrollPaddingBottom) || 0);
  if (top < start) list.scrollTop -= start - top;
  else if (bottom > end) list.scrollTop += bottom - end;
}
