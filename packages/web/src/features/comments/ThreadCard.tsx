import { forwardRef, useState, type CSSProperties } from 'react';
import {
  Check,
  Copy,
  MessageSquare,
  MoreHorizontal,
  PencilLine,
  RotateCcw,
  Trash2,
} from '@canvas/design/icons';
import { picture } from '../menus/icons';
import type { Editor } from '@tiptap/core';
import type * as Y from 'yjs';
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import {
  asksAi,
  needsClaude,
  OBJECT_CHAR,
  SKIP_TRACKING,
  type CommentFile,
  type CommentThread,
} from '@doc-canvas/core';
import {
  ASK_CLAUDE,
  Button,
  CommentHeader as CommentHeaderView,
  CommentItem,
  CommentList,
  Composer as ComposerView,
  IconButton,
  Menu,
  MenuItem,
  ResolvedSummary,
  ThreadCard as ThreadCardView,
  ThreadKicker,
  ThreadQuote,
  type ComposerProps,
  whoTalked,
} from '@canvas/design';
import { announce } from '../../lib/announce';
import { notify } from '../../lib/notice';
import { notifyStep } from '../../lib/stepNotice';
import { onContextMenu, type ContextMenuSpec } from '../../lib/contextMenu';
import { CommentBody } from './Body';
import { ClaudeDelivery, sentMessage, useClaudeHearing } from './claudeLink';
import { asOneStep } from '../../lib/pageSteps';
import { removeCommentMark, restoreCommentMark } from './marks';
import { whereOf } from './parts';
import type { ClaudeRequest } from './store';
import { hideToolbarOn } from '../menus/bubble';
import {
  addReply,
  deleteReply,
  deleteThread,
  editComment,
  isMine,
  nameOf,
  postFirst,
  putReply,
  putThread,
  sendToClaude,
  setStatus,
  threadsMap,
} from './threads';

interface Props {
  thread: CommentThread;
  editor: Editor;
  ydoc: Y.Doc;
  active: boolean;
  /** Set while this thread's first comment is being written. */
  composing: 'comment' | 'claude' | null;
  /** Words that were typed in the thread and not posted, by thread or edited comment. */
  drafts: Map<string, string>;
  /** What Claude is asked to make here, when the person picked that from a menu. */
  request?: ClaudeRequest;
  /** Show the quoted text (side panel, detached threads). */
  showQuote: boolean;
  detached?: boolean;
  style?: CSSProperties;
  onActivate: () => void;
  onComposed: () => void;
  onDeactivate: () => void;
}

/**
 * The design system's composer, told how this product spots a question for Claude. What is typed waits in
 * `drafts` under `draft` until it is sent or thrown away.
 */
function Composer({
  drafts,
  draft,
  ...props
}: Omit<ComposerProps, 'mentionsClaude' | 'kept' | 'onWords'> & {
  drafts: Map<string, string>;
  draft: string;
}) {
  return (
    <ComposerView
      mentionsClaude={asksAi}
      kept={drafts.get(draft)}
      onWords={(words) => {
        if (words) drafts.set(draft, words);
        else drafts.delete(draft);
      }}
      {...props}
    />
  );
}

/** One thread in the rail: its comments, replies, and the resolve and reopen controls. */
export const ThreadCard = forwardRef<HTMLElement, Props>(function ThreadCard(
  {
    thread,
    editor,
    ydoc,
    active,
    composing,
    drafts,
    request,
    showQuote,
    detached,
    style,
    onActivate,
    onComposed,
    onDeactivate,
  },
  ref,
) {
  const [editing, setEditing] = useState(
    () => thread.comments.find((c) => drafts.has(editOf(c)))?.id ?? null,
  );
  const hearing = useClaudeHearing();
  const resolved = thread.status === 'resolved';
  const first = thread.comments[0];
  // In the middle of a sentence.
  const talked = whoTalked(
    thread.comments.map((c) => (isMine(c.author) ? 'you' : nameOf(c.author))),
  );
  // Such as a footnote's number, which has no letters of its own.
  const quote = whereOf(thread) ?? thread.anchor.quote.replaceAll(OBJECT_CHAR, '');
  const collapsed = resolved && !active && !composing;
  const last = thread.comments[thread.comments.length - 1];
  const canSend =
    !resolved && !!last?.body.trim() && last.author.kind === 'person' && !needsClaude(thread);
  const toClaude = first?.toClaude || composing === 'claude';

  const toEditor = () => editor.commands.focus();
  /** What was to be done with the words is done: their toolbar does not come back over the page. */
  const doneWithWords = () => {
    hideToolbarOn(editor.state.selection);
    toEditor();
  };

  const cancelNew = () => {
    // A draft was never part of the document, so there is nothing to undo.
    deleteThread(ydoc, thread.id);
    editor.view.dispatch(
      removeCommentMark(editor.state.tr, thread.id).setMeta('addToHistory', false),
    );
    onComposed();
    toEditor();
  };
  const postNew = (body: string) => {
    const askClaude = composing === 'claude';
    postFirst(ydoc, thread.id, body, askClaude);
    onComposed();
    announce(askClaude || asksAi(body) ? sentMessage(hearing) : 'Comment added.');
    doneWithWords();
  };
  const send = () => {
    sendToClaude(ydoc, thread.id);
    announce(sentMessage(hearing));
    doneWithWords();
  };
  const resolve = () => {
    setStatus(ydoc, thread.id, 'resolved');
    onDeactivate();
    announce('Thread resolved.');
    toEditor();
  };
  const reopen = () => {
    setStatus(ydoc, thread.id, 'open');
    announce('Thread reopened.');
  };

  const remove = (c: CommentFile) => {
    const whole = c === first;
    const step = asOneStep(
      editor,
      () =>
        ydoc.transact(() => {
          if (!whole) return deleteReply(ydoc, thread.id, c.id);
          deleteThread(ydoc, thread.id);
          editor.view.dispatch(
            removeCommentMark(editor.state.tr, thread.id).setMeta(SKIP_TRACKING, true),
          );
        }, ySyncPluginKey),
      [threadsMap(ydoc)],
    );
    notifyStep(editor, whole ? 'Comment deleted.' : 'Reply deleted.', step, {
      otherwise: () => {
        // Something was typed since: that stays, and only the comment comes back.
        if (!whole) return putReply(ydoc, c);
        putThread(ydoc, thread);
        const tr = restoreCommentMark(editor.state.tr, thread.id, thread.anchor);
        editor.view.dispatch(tr.setMeta('addToHistory', false));
      },
    });
    if (whole) toEditor();
  };

  /** The thread's actions, and those of the comment that was right-clicked. */
  const menu = (c: CommentFile | undefined): ContextMenuSpec => ({
    label: 'Comment actions',
    sections: [
      [
        ...(canSend ? [{ label: 'Send to the AI', icon: picture(MessageSquare), run: send }] : []),
        resolved
          ? { label: 'Reopen', icon: picture(RotateCcw), run: reopen }
          : { label: 'Resolve', icon: picture(Check), run: resolve },
      ],
      c
        ? [
            {
              label: 'Copy the comment',
              icon: picture(Copy),
              run: () =>
                void navigator.clipboard.writeText(c.body).then(
                  () => notify('Comment copied.'),
                  () => notify('The comment could not be copied.'),
                ),
            },
          ]
        : [],
      c && isMine(c.author)
        ? [
            { label: 'Edit', icon: picture(PencilLine), run: () => setEditing(c.id) },
            {
              label: c === first ? 'Delete comment' : 'Delete reply',
              icon: picture(Trash2),
              run: () => remove(c),
            },
          ]
        : [],
    ],
  });

  return (
    <ThreadCardView
      ref={ref}
      data-thread={thread.id}
      active={active}
      status={thread.status}
      collapsed={collapsed}
      claude={!!toClaude}
      detached={detached}
      aria-label={`Comment on “${truncate(quote, 60)}”`}
      style={style}
      onMouseDown={(e) => {
        if (!(e.target as HTMLElement).closest('button, a, textarea')) onActivate();
      }}
      onContextMenu={(e) => {
        if (composing) return;
        const items = [...e.currentTarget.querySelectorAll('.dc-comment')];
        const at = items.findIndex((el) => el.contains(e.target as Node));
        onContextMenu(e, () => menu(thread.comments[at]));
      }}
      onFocusCapture={() => {
        // A collapsed card opens only when asked, so its Reopen button stays where it was pressed.
        if (!collapsed) onActivate();
      }}
    >
      {composing === 'claude' && <ThreadKicker>Ask AI about this</ThreadKicker>}
      {(showQuote || composing === 'claude' || collapsed) && quote && (
        <ThreadQuote>{quote}</ThreadQuote>
      )}

      {collapsed && first ? (
        <ResolvedSummary onExpand={onActivate} onReopen={reopen}>
          Resolved, with {talked}: “{truncate(first.body, 32)}”
        </ResolvedSummary>
      ) : composing && first ? (
        <Composer
          key="new"
          drafts={drafts}
          draft={thread.id}
          label={composing === 'claude' ? 'Question for the AI' : 'Comment'}
          placeholder={
            composing === 'claude'
              ? (request?.placeholder ?? ASK_CLAUDE.placeholder)
              : 'Add a comment'
          }
          initial={request?.initial}
          submitLabel={composing === 'claude' ? ASK_CLAUDE.submit : 'Comment'}
          toClaude={composing === 'claude'}
          autoFocus
          onSubmit={postNew}
          onCancel={cancelNew}
        />
      ) : (
        <>
          <CommentList>
            {thread.comments.map((c, i) => (
              <CommentItem key={c.id} kind={c.author.kind}>
                <CommentHeader
                  comment={c}
                  isFirst={i === 0}
                  resolved={resolved}
                  onResolve={resolve}
                  onReopen={reopen}
                  // After the menu has closed and handed focus back, so the field can take it.
                  onEdit={() => setTimeout(() => setEditing(c.id), 0)}
                  onDelete={() => remove(c)}
                />
                {editing === c.id ? (
                  <Composer
                    drafts={drafts}
                    draft={editOf(c)}
                    label="Edit comment"
                    placeholder="Comment"
                    submitLabel="Save"
                    initial={c.body}
                    autoFocus
                    onSubmit={(body) => {
                      editComment(ydoc, thread.id, c.id, body);
                      setEditing(null);
                      announce('Comment saved.');
                    }}
                    onCancel={() => setEditing(null)}
                  />
                ) : (
                  <CommentBody source={c.body} />
                )}
                <ClaudeDelivery thread={thread} comment={c} />
              </CommentItem>
            ))}
          </CommentList>
          {(active || detached) && canSend && (
            <Button size="sm" variant="ghost" className="dc-send-to-claude" onClick={send}>
              Send to the AI
            </Button>
          )}
          {(active || detached || drafts.has(thread.id)) && !resolved && (
            <Composer
              drafts={drafts}
              draft={thread.id}
              compact
              label="Reply"
              placeholder="Reply"
              submitLabel="Reply"
              onSubmit={(body) => {
                addReply(ydoc, thread.id, body);
                announce(
                  goesToClaude(thread) || asksAi(body) ? sentMessage(hearing) : 'Reply added.',
                );
              }}
              onCancel={toEditor}
            />
          )}
        </>
      )}
    </ThreadCardView>
  );
});

/** Where the words of an edit wait. */
const editOf = (c: CommentFile) => `edit:${c.id}`;

/** Whether a plain reply here goes to Claude: it was asked, or has already taken part. */
function goesToClaude(thread: CommentThread): boolean {
  return !!thread.comments[0]?.toClaude || thread.comments.some((c) => c.author.kind === 'claude');
}

function CommentHeader({
  comment,
  isFirst,
  resolved,
  onResolve,
  onReopen,
  onEdit,
  onDelete,
}: {
  comment: CommentFile;
  isFirst: boolean;
  resolved: boolean;
  onResolve: () => void;
  onReopen: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const mine = isMine(comment.author);
  return (
    <CommentHeaderView
      name={nameOf(comment.author)}
      kind={comment.author.kind}
      dateTime={comment.editedAt ?? comment.createdAt}
      time={
        <>
          {when(comment.createdAt)}
          {comment.editedAt && ', edited'}
        </>
      }
      actions={
        <>
          {isFirst &&
            (resolved ? (
              <IconButton label="Reopen" size="sm" onClick={onReopen}>
                <RotateCcw size={15} aria-hidden="true" />
              </IconButton>
            ) : (
              <IconButton label="Resolve" size="sm" onClick={onResolve}>
                <Check size={16} aria-hidden="true" />
              </IconButton>
            ))}
          {mine && (
            <Menu
              label="Comment actions"
              trigger={
                <IconButton label="More actions" size="sm">
                  <MoreHorizontal size={16} aria-hidden="true" />
                </IconButton>
              }
            >
              <MenuItem onSelect={onEdit}>Edit</MenuItem>
              <MenuItem onSelect={onDelete}>{isFirst ? 'Delete comment' : 'Delete reply'}</MenuItem>
            </Menu>
          )}
        </>
      }
    />
  );
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

/** "Just now", "5 min ago", "3:40 PM", or a date. */
export function when(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const s = Math.round((now - t) / 1000);
  if (s < 60) return 'Just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  const d = new Date(t);
  if (new Date(now).toDateString() === d.toDateString())
    return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
