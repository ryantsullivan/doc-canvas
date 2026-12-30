import type { Editor } from '@tiptap/core';
import { notify } from '../../lib/notice';

/** Cut or copy, through the page's own handlers: suggestions stay tracked, and text goes as Markdown. */
export function cutOrCopy(editor: Editor, how: 'cut' | 'copy'): void {
  editor.view.focus();
  if (!document.execCommand(how))
    notify(`The browser did not allow that. Press the ${how} keys instead.`);
}

/** Set once the browser has said no, so the menu can say so before the person tries again. */
let blocked = false;
/** Whether the browser says how things stand; if not, a refusal is all there is to go by. */
let known = false;

export function pasteBlocked(): boolean {
  return blocked;
}

/** Learns whether the browser lets the page read the clipboard, and follows changes to that. */
export function watchPastePermission(): void {
  // Not every browser knows this permission by name; those ask, or say no, when a paste is tried.
  navigator.permissions
    ?.query({ name: 'clipboard-read' as PermissionName })
    .then((status) => {
      const read = () => (blocked = status.state === 'denied');
      known = true;
      read();
      status.addEventListener('change', read);
    })
    .catch(() => {});
}

/**
 * Pastes what is on the clipboard as the paste keys do: the page's paste handlers get the same event,
 * with the same HTML, text and pictures in it.
 */
export async function paste(editor: Editor, plain: boolean): Promise<void> {
  const data = new DataTransfer();
  try {
    if (plain) data.setData('text/plain', await navigator.clipboard.readText());
    else {
      for (const item of await navigator.clipboard.read()) {
        for (const type of item.types) {
          const blob = await item.getType(type);
          if (type.startsWith('image/'))
            data.items.add(new File([blob], `image.${type.slice(6).split('+')[0]}`, { type }));
          else if (type.startsWith('text/')) data.setData(type, await blob.text());
        }
      }
    }
  } catch (err) {
    if (!known && err instanceof DOMException && err.name === 'NotAllowedError') blocked = true;
    if (editor.isDestroyed) return;
    notify('The browser did not allow pasting. Press the paste keys instead.');
    return;
  }
  if (editor.isDestroyed) return;
  // A file copied from a folder is one thing the paste keys can read and a menu cannot.
  if (!data.items.length || (plain && !data.getData('text/plain'))) {
    notify('There is nothing here a menu can paste. Try the paste keys.');
    return;
  }
  if (plain) {
    editor.view.pasteText(data.getData('text/plain'));
    return;
  }
  // Opened with Shift-F10, the menu took the release of Shift, and with Shift held a paste is plain.
  editor.view.dom.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', keyCode: 16 }));
  editor.view.dom.dispatchEvent(
    new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
  );
}
