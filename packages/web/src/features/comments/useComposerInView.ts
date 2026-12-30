import { useEffect } from 'react';

/**
 * Keeps the whole comment composer in sight, buttons too, once it is focused and as its text or its
 * thread grows. Someone who scrolls it out of sight to read is left there until they type again.
 */
export function useComposerInView(): void {
  useEffect(() => {
    let composer: Element | null = null;
    let card: Element | null = null;
    // Set only by scrolling, so a box that its growing thread pushes out of sight still counts.
    let away = false;
    let timer = 0;
    let frame = 0;
    const cancel = () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
    };
    // A moment later, once the rail has placed the card and, by the next frame, made room for it.
    const show = () => {
      cancel();
      timer = window.setTimeout(() => {
        frame = requestAnimationFrame(() => {
          if (!away) composer?.scrollIntoView({ block: 'nearest' });
        });
      }, 50);
    };
    const observer = new ResizeObserver(show);
    const release = () => {
      cancel();
      observer.disconnect();
      card?.removeEventListener('transitionend', onMoved);
      composer = card = null;
      away = false;
    };
    // The card glides to a new place in the rail.
    const onMoved = (e: Event) => {
      if (e.target === card && (e as TransitionEvent).propertyName === 'top') show();
    };
    const onFocus = (e: FocusEvent) => {
      const field = (e.target as Element).closest('textarea');
      const next = field?.closest('.dc-composer') ?? null;
      if (next === composer) return;
      release();
      composer = next;
      // One in a docked card is in sight already, and scrolling to it moves only the page under it.
      if (!next || next.closest('.dc-suggestion-dock')) return;
      // Observing reports the size once at the start, which shows it. The card grows with new replies.
      observer.observe(next);
      card = next.closest('.dc-thread');
      if (card) observer.observe(card);
      card?.addEventListener('transitionend', onMoved);
    };
    const onBlur = (e: FocusEvent) => {
      // Going to another window and back is not a new focus: the person may have scrolled away.
      if (document.activeElement !== e.target) release();
    };
    const onScroll = (e: Event) => {
      const scroller = e.target as Document | Element;
      if (!composer || !scroller.contains(composer) || composer.contains(scroller)) return;
      const { top, bottom } = composer.getBoundingClientRect();
      const seen = scroller instanceof Element ? scroller.getBoundingClientRect() : pageArea();
      away = bottom <= seen.top || top >= seen.bottom;
    };
    const onInput = (e: Event) => {
      if (!composer?.contains(e.target as Node)) return;
      away = false;
      show();
    };
    document.addEventListener('focusin', onFocus);
    document.addEventListener('focusout', onBlur);
    document.addEventListener('input', onInput, true);
    // Captured, since the comments panel scrolls on its own.
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => {
      release();
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('focusout', onBlur);
      document.removeEventListener('input', onInput, true);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, []);
}

/** The part of the window between the top bar and the status bar. */
function pageArea(): { top: number; bottom: number } {
  const edge = (bar: string) => document.querySelector(bar)?.getBoundingClientRect();
  return {
    top: edge('.dc-topbar')?.bottom ?? 0,
    bottom: edge('.dc-statusbar')?.top ?? window.innerHeight,
  };
}
