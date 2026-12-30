import { AI_COMMANDS } from '@canvas/design';
import { useEffect, useSyncExternalStore } from 'react';
import { useSession } from '../../editor/Editor';
import { notify } from '../../lib/notice';
import { registerCommands } from '../../lib/commands';
import type { DocSession } from '../../lib/session';
import { addPageStep } from '../../lib/pageSteps';
import { notifyStep } from '../../lib/stepNotice';
import { acceptedOf, useAccepted } from '../suggestions/accepted';
import { historyApi } from './api';

/** How many of Claude's edits to this doc can be undone, from the studio (meta `claudeUndo`). */
function useClaudeUndoCount(session: DocSession): number {
  return useSyncExternalStore(
    (fn) => {
      const observer = () => fn();
      session.meta.observe(observer);
      return () => session.meta.unobserve(observer);
    },
    () => {
      const n = session.meta.get('claudeUndo');
      return typeof n === 'number' && n > 0 ? n : 0;
    },
  );
}

// Option types letters on a Mac.
const UNDO_CLAUDE_KEY = /Mac|iPhone|iPad/.test(navigator.platform) ? 'Mod-Alt-Z' : 'Alt-Z';

let busy = false;

/**
 * Undoes Claude's last edit in the doc, and only Claude's: the person's own edits stay. Undo brings it
 * back, in its turn with what the person did.
 */
export async function undoClaude({ path, ydoc, editor }: DocSession): Promise<void> {
  if (busy) return;
  const accepted = acceptedOf(editor);
  if (editor && accepted === 'next') {
    editor.commands.undo();
    return notify('Took back what you accepted. The AI suggestion is open again.');
  }
  busy = true;
  try {
    const { undone, stays } = await historyApi.undoClaude(path);
    if (stays) return notify('You have changed what the AI did last, so it stays as you left it.');
    if (!undone) return notify('The AI has no change to undo here.');
    const bringBack = () => void again(path, true);
    const step =
      editor && addPageStep(editor, ydoc, { undo: bringBack, redo: () => void again(path, false) });
    const what =
      accepted === 'stays'
        ? 'Undid an earlier AI change, and what you accepted in it.'
        : 'Undid the last AI change.';
    notifyStep(editor, what, step, {
      label: 'Bring it back',
      otherwise: bringBack,
    });
  } catch {
    notify('The AI change could not be undone. Try again in a moment.');
  } finally {
    busy = false;
  }
}

/** Undo and redo of an Undo Claude. */
async function again(path: string, redo: boolean): Promise<void> {
  const answer = await historyApi.undoClaude(path, redo).catch(() => null);
  if (answer?.undone) notify(redo ? 'Brought back the AI change.' : 'Undid the last AI change.');
  else if (redo) notify('The AI change could not be brought back. The text has changed since.');
}

/** Undoing Claude's last change as a command. Returns whether there is one to undo. */
export function useUndoClaude(): boolean {
  const session = useSession();
  const count = useClaudeUndoCount(session);
  const accepted = useAccepted(session.editor, session.ydoc) === 'next';
  useEffect(
    () =>
      registerCommands([
        {
          id: 'claude.undo',
          title: AI_COMMANDS.undo,
          group: 'AI',
          shortcut: UNDO_CLAUDE_KEY,
          keywords: ['undo', 'revert', 'claude', 'edit'],
          when: () =>
            Number(session.meta.get('claudeUndo')) > 0 || acceptedOf(session.editor) === 'next',
          run: () => void undoClaude(session),
        },
      ]),
    [session],
  );
  return count > 0 || accepted;
}
