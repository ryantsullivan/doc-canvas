import { useEffect } from 'react';
import type { Editor } from '@tiptap/core';
import * as Y from 'yjs';
import { announce } from '../../lib/announce';
import type { DocSession } from '../../lib/session';
import { claudeWatcher } from './claude';
import { resolveRelative } from './working';

/** Quiet time after Claude's last change before it is announced. */
export const ANNOUNCE_DEBOUNCE_MS = 1200;
/** The least time between two announcements, so a long stream of edits is not read out word by word. */
export const ANNOUNCE_MIN_GAP_MS = 6000;
/**
 * How long a remote edit from a client not yet known to be Claude is kept, in case Claude's
 * awareness state arrives just after its first edit.
 */
export const UNATTRIBUTED_KEEP_MS = 5000;

/** What to say for the sections Claude changed, in document order. */
export function claudeEditMessage(sections: (string | null)[]): string {
  const named = [...new Set(sections.filter((s): s is string => !!s))];
  if (named.length === 0) return 'The AI edited the document.';
  if (named.length === 1) return `The AI edited “${named[0]}”.`;
  if (named.length === 2) return `The AI edited “${named[0]}” and “${named[1]}”.`;
  return `The AI edited ${String(named.length)} sections.`;
}

/** The text of the last heading at or before `pos`, or null when there is none. */
function sectionAt(editor: Editor, pos: number): string | null {
  let heading: string | null = null;
  editor.state.doc.descendants((node, at) => {
    if (at > pos) return false;
    if (node.type.name === 'heading') {
      heading = node.textContent.trim() || null;
      return false;
    }
    return true;
  });
  return heading;
}

/**
 * Tells screen-reader users when Claude edits the doc, naming the section, through the polite live
 * region. Edits are recognised by their Yjs client id, which Claude's awareness state names.
 */
export function useClaudeEditAnnouncements(editor: Editor | null, session: DocSession): void {
  useEffect(() => {
    if (!editor) return;
    const watcher = claudeWatcher(session.provider.awareness);
    let changed: (Y.XmlText | Y.XmlElement)[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last = 0;
    /** Recent remote edits from clients not (yet) known to be Claude. */
    let unattributed: { at: number; ids: number[]; types: (Y.XmlText | Y.XmlElement)[] }[] = [];

    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(flush, ANNOUNCE_DEBOUNCE_MS);
    };

    const flush = () => {
      timer = undefined;
      const wait = last + ANNOUNCE_MIN_GAP_MS - Date.now();
      if (wait > 0) {
        timer = setTimeout(flush, wait);
        return;
      }
      const sections = changed.map((type) => {
        if (type.doc == null) return null;
        const pos = resolveRelative(
          editor.state,
          Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(type, 0)),
        );
        return pos == null ? null : sectionAt(editor, pos);
      });
      changed = [];
      last = Date.now();
      announce(claudeEditMessage(sections));
    };

    const onTransaction = (tr: Y.Transaction) => {
      if (tr.local) return;
      const types: (Y.XmlText | Y.XmlElement)[] = [];
      for (const type of tr.changed.keys()) {
        if (type instanceof Y.XmlText || type instanceof Y.XmlElement) types.push(type);
      }
      if (types.length === 0) return;
      const ids: number[] = [];
      for (const [id, clock] of tr.afterState) {
        if (clock > (tr.beforeState.get(id) ?? 0)) ids.push(id);
      }
      if (!ids.some((id) => watcher.clientIds.has(id))) {
        const now = Date.now();
        unattributed = unattributed.filter((u) => now - u.at < UNATTRIBUTED_KEEP_MS);
        unattributed.push({ at: now, ids, types });
        return;
      }
      changed.push(...types);
      schedule();
    };

    // Claude's awareness can arrive after its first edit: claim the edits it made just before.
    const onPresence = () => {
      const now = Date.now();
      const claimed = unattributed.filter(
        (u) => now - u.at < UNATTRIBUTED_KEEP_MS && u.ids.some((id) => watcher.clientIds.has(id)),
      );
      unattributed = unattributed.filter(
        (u) => !claimed.includes(u) && now - u.at < UNATTRIBUTED_KEEP_MS,
      );
      if (claimed.length === 0) return;
      for (const u of claimed) changed.push(...u.types);
      schedule();
    };
    const unsubscribe = watcher.subscribe(onPresence);

    session.ydoc.on('afterTransaction', onTransaction);
    return () => {
      session.ydoc.off('afterTransaction', onTransaction);
      unsubscribe();
      clearTimeout(timer);
    };
  }, [editor, session]);
}
