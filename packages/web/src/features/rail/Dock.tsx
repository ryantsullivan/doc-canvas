import { useEffect, useLayoutEffect, useRef, type ComponentPropsWithoutRef } from 'react';
import type { Editor } from '@tiptap/core';
import { IconButton } from '@canvas/design';
import { X } from '@canvas/design/icons';
import { onEscapeInPage } from './dockKeys';

/** The space between the card and the words that it is about. */
const GAP = 8;
/** What the bar at the top of the window takes. */
const BAR = 56;
/** How long after a card opens a scroll still belongs to going to its words. */
const GOING_MS = 1500;

/**
 * Holds the card of the suggestion or comment in use where the window is too narrow for the rail. It
 * stands at the foot of the page, or right above its words where it would cover them there. Where neither has
 * room it stands at the top, and the page moves. Escape closes it, from the card and from the page.
 */
export function Dock({
  editor,
  about,
  from,
  to,
  onClose,
  children,
  ...props
}: {
  editor: Editor;
  /** The id of what the card is about: another one is placed afresh. */
  about: string;
  from: number;
  to: number;
  onClose: () => void;
} & ComponentPropsWithoutRef<'div'>) {
  const ref = useRef<HTMLDivElement>(null);
  const range = useRef({ from, to });
  range.current = { from, to };

  useLayoutEffect(() => {
    const el = ref.current!;
    const words = () => placeOf(editor, range.current);
    const clear = () => {
      const at = words();
      if (!at || at.bottom < 0 || at.top > innerHeight) return;
      const card = el.getBoundingClientRect();
      if (at.bottom + GAP <= card.top || at.top - GAP >= card.bottom) return;
      const by =
        el.dataset.side === 'top' ? at.top - GAP - card.bottom : at.bottom + GAP - card.top;
      scrollBy({ top: by, behavior: 'instant' });
    };
    const place = () => {
      const at = words();
      el.style.bottom = '';
      el.dataset.side = 'bottom';
      const { top, height } = el.getBoundingClientRect();
      if (at && at.bottom + GAP > top && at.top < innerHeight) {
        if (at.top - GAP - height > BAR) el.style.bottom = `${innerHeight - at.top + GAP}px`;
        else el.dataset.side = 'top';
      }
      clear();
    };
    place();
    // The page may still be on its way to the words.
    addEventListener('scrollend', place, { once: true });
    const arrived = setTimeout(() => removeEventListener('scrollend', place), GOING_MS);
    // An answer that is being written makes the card longer.
    const grown = new ResizeObserver(() => {
      // Over its words it grows upwards, and no further than the bar.
      if (el.getBoundingClientRect().top < BAR) place();
      else clear();
    });
    grown.observe(el);
    return () => {
      clearTimeout(arrived);
      removeEventListener('scrollend', place);
      grown.disconnect();
    };
  }, [editor, about]);

  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => onEscapeInPage(editor, () => close.current()), [editor]);

  return (
    <div
      ref={ref}
      role="region"
      {...props}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented) return;
        e.preventDefault();
        editor.view.focus();
        onClose();
      }}
    >
      {children}
      <IconButton
        label="Close"
        size="sm"
        className="dc-dock-close"
        onClick={() => {
          editor.view.focus();
          onClose();
        }}
      >
        <X size={14} aria-hidden="true" />
      </IconButton>
    </div>
  );
}

function placeOf(
  { view, state }: Editor,
  { from, to }: { from: number; to: number },
): { top: number; bottom: number } | null {
  const end = state.doc.content.size;
  try {
    const dom = view.nodeDOM(Math.min(from, end));
    if (dom instanceof Element) return dom.getBoundingClientRect();
    const { top, bottom } = view.coordsAtPos(Math.min(from, end));
    const last = view.coordsAtPos(Math.min(to, end), -1).bottom;
    // Of a long passage, its start is what has to be in sight.
    return { top, bottom: last - top < innerHeight / 3 ? last : bottom };
  } catch {
    return null;
  }
}
