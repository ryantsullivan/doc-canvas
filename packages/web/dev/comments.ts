// Comment hooks for the dev server, loaded through Vite's SSR loader so they can use core directly.
// They stand in for the studio's MCP tools in end-to-end tests.
import type * as Y from 'yjs';
import { CLAUDE, Y_KEYS, newId, type CommentFile, type CommentThread } from '@doc-canvas/core';

/** The doc's threads map as plain JSON, keyed by thread id. */
export function threadsOf(ydoc: Y.Doc): Record<string, CommentThread> {
  return ydoc.getMap<CommentThread>(Y_KEYS.THREADS).toJSON() as Record<string, CommentThread>;
}

/** Appends a comment by Claude to a thread, as the studio's reply tool would. */
export function claudeReply(ydoc: Y.Doc, threadId: string, body: string): CommentFile | null {
  const map = ydoc.getMap<CommentThread>(Y_KEYS.THREADS);
  const thread = map.get(threadId);
  if (!thread) return null;
  const comment: CommentFile = {
    id: newId('c'),
    threadId,
    author: { ...CLAUDE },
    body,
    createdAt: new Date().toISOString(),
  };
  map.set(threadId, { ...thread, comments: [...thread.comments, comment] });
  return comment;
}
