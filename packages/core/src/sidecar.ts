import { asksAi } from './ai.js';
import type { Author } from './protocol.js';

/**
 * Where a comment or suggestion sits in the text, robust to edits elsewhere: the quoted text plus a few
 * words on either side. Positions are not stored; they are found again on load.
 */
export interface Anchor {
  /** The exact text the anchor covers. Empty for a pure insertion point. */
  quote: string;
  /** Up to 32 characters of text right before the quote. */
  prefix: string;
  /** Up to 32 characters of text right after the quote. */
  suffix: string;
  /**
   * Set when the thread is on a named part of a diagram (the quote is then empty), or on a whole
   * block that takes no marks, such as an image.
   */
  part?: AnchorPart;
}

/** A named part of a diagram (its `data-anchor`), the target of a comment on a drawing. */
export interface AnchorPart {
  /** The diagram's id (the `:::diagram` block's id); empty for a comment on a whole block. */
  diagram: string;
  /** The part's `data-anchor` name, or the kind of block: `image`, `code block`. */
  name: string;
  /** The part's label words when the comment was made. */
  text?: string;
}

/** One file in `<name>.canvas/comments/<id>.json`: a thread's first comment, or a reply to it. */
export interface CommentFile {
  id: string;
  /** The id of the thread's first comment; equal to `id` for the first comment itself. */
  threadId: string;
  author: Author;
  /** Markdown. */
  body: string;
  createdAt: string;
  editedAt?: string;
  /** Only on a thread's first comment. */
  anchor?: Anchor;
  /** Only on a thread's first comment. */
  status?: 'open' | 'resolved';
  /** True when the comment asks Claude (`@ai`, or Ask AI on a selection). */
  toClaude?: boolean;
}

/** A thread as the live document holds it, assembled from its comment files. */
export interface CommentThread {
  id: string;
  anchor: Anchor;
  status: 'open' | 'resolved';
  /** Oldest first; `comments[0].id === id`. */
  comments: CommentFile[];
}

/** Whether a comment asks Claude: marked by the canvas, or it mentions @claude. */
function asksClaude(c: CommentFile): boolean {
  return c.toClaude === true || (typeof c.body === 'string' && asksAi(c.body));
}

/**
 * Whether a thread waits on Claude: it is open, a person had the last word, and the thread is
 * addressed to Claude, because that comment or the first one asks, or Claude has already taken part.
 * The hooks carry a copy of this rule (`hooks/lib.mjs`); a test compares the two.
 */
export function needsClaude(thread: CommentThread): boolean {
  if (thread.status !== 'open') return false;
  const last = thread.comments[thread.comments.length - 1];
  // A comment file written by hand may lack its author.
  if (!last || (last.author as Author | undefined)?.kind === 'claude') return false;
  // A comment still being written (Ask Claude opens the composer with an empty first comment).
  if (typeof last.body !== 'string' || !last.body.trim()) return false;
  const claudeIn = thread.comments.some((c) => (c.author as Author | undefined)?.kind === 'claude');
  return asksClaude(last) || claudeIn || asksClaude(thread.comments[0]!);
}

/** The live metadata of a suggestion, keyed by the id its marks carry. */
export interface SuggestionMeta {
  id: string;
  author: Author;
  reason: string;
  createdAt: string;
}

/** A stable, sortable, collision-safe id for sidecar files: time first, then randomness. */
export function newId(prefix: 'c' | 's' | 'r' | 'd'): string {
  const time = Date.now().toString(36).padStart(9, '0');
  const rand = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) =>
    (b % 36).toString(36),
  ).join('');
  return `${prefix}_${time}${rand}`;
}
