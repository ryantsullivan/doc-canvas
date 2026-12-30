import type { KeyboardEvent } from 'react';
import type { Editor } from '@tiptap/core';

/** Arrow keys move between the toolbar's buttons; Escape goes back to the page. */
export function rovingKeys(e: KeyboardEvent, bar: HTMLElement | null, editor: Editor) {
  if (!bar) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    editor.view.focus();
    return;
  }
  const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
  if (!keys.includes(e.key)) return;
  const buttons = [...bar.querySelectorAll<HTMLElement>(':scope > button')];
  const i = buttons.indexOf(document.activeElement as HTMLElement);
  if (i < 0) return;
  e.preventDefault();
  const next =
    e.key === 'Home'
      ? 0
      : e.key === 'End'
        ? buttons.length - 1
        : (i + (e.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
  buttons[next]?.focus();
}
