import { useEffect, useState, useSyncExternalStore } from 'react';
import { useCurrentEditor } from '@tiptap/react';
import type { Editor } from '@tiptap/core';
import { AI, needsClaude } from '@doc-canvas/core';
import { ClaudeStatus, StatusGroup, Tooltip } from '@canvas/design';
import { useSession } from '../../editor/Editor';
import { useHistoryUi } from '../history/store';
import { useConnection } from '../../lib/useSession';
import { registerCommands } from '../../lib/commands';
import { claudeStatus, useClaudeEditAnnouncements, useClaudePresence } from '../presence';
import { isSeen, useClaudeHearing } from '../comments/claudeLink';
import { isDeaf } from '../suggestions/listening';
import { useThreads } from '../comments/threads';
import { CommentsStatus } from '../comments/CommentsStatus';
import { FactsStatus } from '../facts';
import { useDocMeta } from '../suggestions/hooks';
import { countText, formatCharacters, formatReadingTime, formatWords, type Counts } from './counts';

type CountsView = 'all' | 'words';
const VIEW_KEY = 'doc-canvas:counts';

const viewListeners = new Set<() => void>();
function readView(): CountsView {
  try {
    return localStorage.getItem(VIEW_KEY) === 'words' ? 'words' : 'all';
  } catch {
    return 'all';
  }
}
let view: CountsView = typeof localStorage === 'undefined' ? 'all' : readView();

/** Switches the status bar between the word count alone and all counts. */
export function toggleCountsView(): void {
  view = view === 'all' ? 'words' : 'all';
  try {
    localStorage.setItem(VIEW_KEY, view);
  } catch {
    // Storage may be unavailable; the choice then lasts for this page only.
  }
  for (const fn of viewListeners) fn();
}

function useCountsView(): CountsView {
  return useSyncExternalStore(
    (fn) => {
      viewListeners.add(fn);
      return () => viewListeners.delete(fn);
    },
    () => view,
  );
}

interface Measured extends Counts {
  selection: boolean;
}

function measure(editor: Editor): Measured {
  const { doc, selection } = editor.state;
  const text = (from: number, to: number) => {
    let out = '';
    doc.nodesBetween(from, to, (node, pos) => {
      if (node.isTextblock || (node.isBlock && node.isLeaf)) out += out && '\n';
      if (node.isText) {
        // Words that a suggestion takes out are not counted, or a replaced word would count twice.
        if (node.marks.some((m) => m.type.name === 'suggestionDelete')) return;
        out += node.text!.slice(Math.max(0, from - pos), to - pos);
      } else if (node.isInline) out += '\n';
    });
    return out;
  };
  // A selection of table cells has a range for each.
  const selected = selection.ranges.map((r) => text(r.$from.pos, r.$to.pos)).join('\n');
  // A selected image, diagram or empty line has nothing to count: the doc's own counts stay.
  const has = selected.trim() !== '';
  return { ...countText(has ? selected : text(0, doc.content.size)), selection: has };
}

/** Counts for the doc, or for the selection when there is one, recomputed a moment after changes. */
function useCounts(editor: Editor | null): Measured | null {
  const [counts, setCounts] = useState<Measured | null>(() => (editor ? measure(editor) : null));
  useEffect(() => {
    if (!editor) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      clearTimeout(timer);
      timer = setTimeout(() => setCounts(measure(editor)), 200);
    };
    update();
    editor.on('transaction', update);
    return () => {
      editor.off('transaction', update);
      clearTimeout(timer);
    };
  }, [editor]);
  return counts;
}

/** The file this document is saved in. Where there is no room, the folders are cut and not its name. */
function FilePath({ path }: { path: string }) {
  const name = path.lastIndexOf('/') + 1;
  return (
    <Tooltip side="top" content={`Saved in ${path}`}>
      <span className="dc-status-path">
        <span className="dc-status-folder">{path.slice(0, name)}</span>
        <span className="dc-status-file">{path.slice(name)}</span>
      </span>
    </Tooltip>
  );
}

/**
 * The status bar: what Claude is doing, the doc's (or the selection's) counts, and whether the page is
 * linked to the studio.
 */
export function StatusBar() {
  const { editor } = useCurrentEditor();
  const session = useSession();
  const busy = claudeStatus(useClaudePresence(session.provider.awareness));
  const [seen] = useDocMeta('claudeSeen', undefined);
  // From the moment Claude has a question until it does something that it says itself.
  const threads = useThreads(session.ydoc);
  const hasQuestion = threads.some((t) => isSeen(t, seen));
  // Only while something waits for Claude. Not in the top bar: words that come and go there move the buttons beside them.
  const deaf = isDeaf(useClaudeHearing()) && threads.some(needsClaude);
  const status =
    busy || (hasQuestion ? 'Has seen your question' : deaf ? 'Not listening' : undefined);
  const { synced } = useConnection();
  const counts = useCounts(editor);
  const countsView = useCountsView();
  // They are of the document as it is now, which a git conflict hides like an earlier version does.
  const [conflict] = useDocMeta('conflict', false);
  const isHidden = !!useHistoryUi().viewing || conflict === true;
  useClaudeEditAnnouncements(editor, session);

  useEffect(
    () =>
      registerCommands([
        {
          id: 'view.toggleCounts',
          title: 'Show or hide character count and reading time',
          group: 'View',
          keywords: ['word count', 'characters', 'reading time', 'status bar'],
          run: toggleCountsView,
        },
      ]),
    [],
  );

  return (
    <>
      <ClaudeStatus name={AI} status={status} />
      <CommentsStatus />
      <FactsStatus />
      <StatusGroup>
        <FilePath path={session.path} />
        {synced && counts && !isHidden && (
          <Tooltip
            side="top"
            content={countsView === 'all' ? 'Show the word count only' : 'Show all counts'}
          >
            <button
              type="button"
              className="dc-status-counts"
              aria-pressed={countsView === 'all'}
              onClick={toggleCountsView}
            >
              {counts.selection && <span className="dc-status-scope">Selection</span>}
              <span data-count="words">{formatWords(counts.words)}</span>
              {countsView === 'all' && (
                <>
                  <span data-count="characters">{formatCharacters(counts.characters)}</span>
                  <span data-count="reading">{formatReadingTime(counts.minutes)}</span>
                </>
              )}
            </button>
          </Tooltip>
        )}
      </StatusGroup>
    </>
  );
}
