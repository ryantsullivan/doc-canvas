import { useMemo } from 'react';
import { Button, IconButton } from '@canvas/design';
import { ChevronDown, ChevronUp } from '@canvas/design/icons';
import { useCurrentEditor } from '@tiptap/react';
import type { Editor } from '@tiptap/core';
import { useSession } from '../../editor/Editor';
import { WIDE, useMediaQuery } from '../../lib/useMediaQuery';
import { commentsUi, useCommentsUi } from './store';
import { inOrder, stepComment, toggleResolved } from './step';
import { useThreads } from './threads';

export function ResolvedButton({ count }: { count: number }) {
  const { editor } = useCurrentEditor();
  return editor && <Toggle editor={editor} count={count} />;
}

function Toggle({ editor, count }: { editor: Editor; count: number }) {
  const { ydoc } = useSession();
  const store = commentsUi(editor);
  const { showResolved } = useCommentsUi(store);
  return (
    <Button
      size="sm"
      variant="ghost"
      className="dc-resolved-toggle"
      aria-pressed={showResolved}
      onClick={() => toggleResolved(editor, ydoc, store)}
    >
      {showResolved ? 'Hide resolved' : `Show resolved (${count})`}
    </Button>
  );
}

/**
 * In the status bar while the comments are beside the page: how many there are, a way to go from one to
 * the next, since most can be out of sight, and the resolved ones.
 */
export function CommentsStatus() {
  const { editor } = useCurrentEditor();
  const wide = useMediaQuery(WIDE);
  if (!wide || !editor) return null;
  return <Comments editor={editor} />;
}

function Comments({ editor }: { editor: Editor }) {
  const { ydoc } = useSession();
  const threads = useThreads(ydoc);
  const store = commentsUi(editor);
  const { active, showResolved } = useCommentsUi(store);
  const open = threads.filter((t) => t.comments[0]?.body && (showResolved || t.status === 'open'));
  // The order is read again as another becomes the open one, and not on every letter.
  const at = useMemo(
    () =>
      active
        ? inOrder(editor.state.doc, threads, showResolved).findIndex((p) => p.thread.id === active)
        : -1,
    [editor, threads, showResolved, active],
  );
  const resolved = threads.filter((t) => t.status === 'resolved').length;
  if (!open.length && !resolved) return null;
  const count = open.length === 1 ? '1 comment' : `${open.length} comments`;
  return (
    <div className="dc-comments-status" role="group" aria-label="Comments">
      {open.length > 0 && (
        <>
          <span>{at >= 0 && open.length > 1 ? `${at + 1} of ${count}` : count}</span>
          <IconButton
            size="sm"
            label="Previous comment"
            onClick={() => stepComment(editor, ydoc, store, -1)}
          >
            <ChevronUp size={14} aria-hidden="true" />
          </IconButton>
          <IconButton
            size="sm"
            label="Next comment"
            onClick={() => stepComment(editor, ydoc, store, 1)}
          >
            <ChevronDown size={14} aria-hidden="true" />
          </IconButton>
        </>
      )}
      {resolved > 0 && <Toggle editor={editor} count={resolved} />}
    </div>
  );
}
