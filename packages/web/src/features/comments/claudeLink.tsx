import { needsClaude, type CommentFile, type CommentThread } from '@doc-canvas/core';
import { QuestionStatus, SentToClaude } from '@canvas/design';
import { useConnection } from '../../lib/useSession';
import { useDocMeta } from '../suggestions/hooks';
import { isDeaf, type Hearing } from '../suggestions/listening';

/** Where a comment to Claude stands, in the words that every canvas has for it. */
type Delivery = 'waiting' | 'seen' | 'away';

const NONE: string[] = [];

/**
 * Whether Claude hears comments at once, or why not. Undefined until the studio has said, and then the
 * page makes no claim either way. While the page is cut off from the studio, what it last said is old.
 */
export function useClaudeHearing(): Hearing | undefined {
  const [listening] = useDocMeta('claudeListening', undefined);
  const [deaf] = useDocMeta('claudeDeaf', undefined);
  if (useConnection().status === 'offline') return 'offline';
  if (listening === undefined) return undefined;
  return listening ? 'yes' : (deaf ?? 'busy');
}

/** What to say to a screen reader when a comment to Claude is posted. */
export function sentMessage(hearing: Hearing | undefined): string {
  return isDeaf(hearing) ? 'The AI is not listening now.' : 'Waiting for the AI.';
}

/** Whether the comment that waits for Claude's answer in a thread has reached Claude. */
export function isSeen(thread: CommentThread, seen: readonly string[] = NONE): boolean {
  const last = thread.comments.at(-1);
  return !!last && needsClaude(thread) && seen.includes(last.id);
}

/** Under a comment to Claude. The one waiting for an answer says where it stands. */
export function ClaudeDelivery({
  thread,
  comment,
}: {
  thread: CommentThread;
  comment: CommentFile;
}) {
  const hearing = useClaudeHearing();
  const [seen = NONE] = useDocMeta('claudeSeen', undefined);
  const waiting = comment === thread.comments[thread.comments.length - 1] && needsClaude(thread);
  if (!waiting && !(comment.toClaude && comment.author.kind !== 'claude')) return null;
  // Claude's answer right below says it better.
  const next = thread.comments[thread.comments.indexOf(comment) + 1];
  if (next?.author.kind === 'claude') return null;
  if (!waiting) return <SentToClaude>Sent to the AI</SentToClaude>;
  const state: Delivery = isSeen(thread, seen) ? 'seen' : isDeaf(hearing) ? 'away' : 'waiting';
  return <QuestionStatus state={state} />;
}
