import type { Editor } from '@tiptap/core';
import { clearNotice, currentNotice, notify } from './notice';
import type { OwnStep } from './pageSteps';

/**
 * Says what `step` did, with a button that takes it back: by undo while it is the last thing done, and
 * by `otherwise` when the person has gone on since. Undo from the keyboard takes the notice away too.
 */
export function notifyStep(
  editor: Editor | null,
  message: string,
  step: OwnStep | null,
  { label = 'Undo', otherwise }: { label?: string; otherwise: () => void },
): void {
  notify(message, {
    label,
    run: () => (editor && step?.isNext() ? void editor.commands.undo() : otherwise()),
  });
  const shown = currentNotice();
  step?.onUndone(() => {
    if (currentNotice() === shown) clearNotice();
  });
}
