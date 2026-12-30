import { useSyncExternalStore } from 'react';
import type * as Y from 'yjs';
import {
  Y_KEYS,
  authorName,
  asksAi,
  newId,
  type Author,
  type CommentFile,
  type CommentThread,
} from '@doc-canvas/core';
import { isMyName, localUser, shownName } from '../../lib/user';

/** The live threads of a doc: a Y.Map from thread id to plain-JSON {@link CommentThread}. */
export function threadsMap(ydoc: Y.Doc): Y.Map<CommentThread> {
  return ydoc.getMap<CommentThread>(Y_KEYS.THREADS);
}

export function me(): Author {
  return { kind: 'person', name: localUser().name };
}

export function isMine(author: Author): boolean {
  return author.kind === 'person' && isMyName(author.name);
}

/** An author's name as this page shows it. */
export function nameOf(author: Author): string {
  return author.kind === 'person' ? shownName(author.name) : authorName(author);
}

/** Values in the map are shared JSON; never mutate one in place. */
function update(
  ydoc: Y.Doc,
  id: string,
  fn: (t: CommentThread) => CommentThread | null,
): CommentThread | null {
  const map = threadsMap(ydoc);
  const current = map.get(id);
  if (!current) return null;
  const next = fn(structuredClone(current));
  ydoc.transact(() => (next ? map.set(id, next) : map.delete(id)));
  return next;
}

export function createThread(
  ydoc: Y.Doc,
  thread: Omit<CommentThread, 'comments'> & { toClaude?: boolean },
): CommentThread {
  const first: CommentFile = {
    id: thread.id,
    threadId: thread.id,
    author: me(),
    body: '',
    createdAt: new Date().toISOString(),
    anchor: thread.anchor,
    status: thread.status,
    ...(thread.toClaude ? { toClaude: true } : {}),
  };
  const value: CommentThread = {
    id: thread.id,
    anchor: thread.anchor,
    status: thread.status,
    comments: [first],
  };
  threadsMap(ydoc).set(thread.id, value);
  return value;
}

/** Sets the first comment's text once its composer is posted. */
export function postFirst(ydoc: Y.Doc, id: string, body: string, askClaude: boolean): void {
  update(ydoc, id, (t) => {
    const first = t.comments[0];
    if (!first) return t;
    first.body = body;
    first.createdAt = new Date().toISOString();
    if (askClaude || asksAi(body)) first.toClaude = true;
    else delete first.toClaude;
    return t;
  });
}

export function addReply(ydoc: Y.Doc, threadId: string, body: string): CommentFile | null {
  const reply: CommentFile = {
    id: newId('c'),
    threadId,
    author: me(),
    body,
    createdAt: new Date().toISOString(),
    ...(asksAi(body) ? { toClaude: true } : {}),
  };
  return update(ydoc, threadId, (t) => ({ ...t, comments: [...t.comments, reply] })) ? reply : null;
}

/** Addresses the newest comment of a thread to Claude. */
export function sendToClaude(ydoc: Y.Doc, threadId: string): void {
  update(ydoc, threadId, (t) => {
    const last = t.comments[t.comments.length - 1];
    if (last) last.toClaude = true;
    return t;
  });
}

export function editComment(ydoc: Y.Doc, threadId: string, commentId: string, body: string): void {
  update(ydoc, threadId, (t) => {
    const c = t.comments.find((x) => x.id === commentId);
    if (!c) return t;
    c.body = body;
    c.editedAt = new Date().toISOString();
    if (asksAi(body)) c.toClaude = true;
    return t;
  });
}

/** Removes a reply. Removing the first comment removes the whole thread; see {@link deleteThread}. */
export function deleteReply(ydoc: Y.Doc, threadId: string, commentId: string): void {
  update(ydoc, threadId, (t) => ({ ...t, comments: t.comments.filter((c) => c.id !== commentId) }));
}

export function deleteThread(ydoc: Y.Doc, threadId: string): void {
  threadsMap(ydoc).delete(threadId);
}

/** Puts back a reply that was deleted, among those that are there now. */
export function putReply(ydoc: Y.Doc, reply: CommentFile): void {
  update(ydoc, reply.threadId, (t) => ({
    ...t,
    comments: [...t.comments, reply].sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
  }));
}

/** Puts back a thread that was deleted. */
export function putThread(ydoc: Y.Doc, thread: CommentThread): void {
  threadsMap(ydoc).set(thread.id, thread);
}

export function setStatus(ydoc: Y.Doc, threadId: string, status: CommentThread['status']): void {
  update(ydoc, threadId, (t) => {
    t.status = status;
    if (t.comments[0]) t.comments[0].status = status;
    return t;
  });
}

const cache = new WeakMap<Y.Map<CommentThread>, CommentThread[]>();

/** Every thread of the doc, re-rendering when any changes. */
export function useThreads(ydoc: Y.Doc): CommentThread[] {
  const map = threadsMap(ydoc);
  return useSyncExternalStore(
    (fn) => {
      const handler = () => {
        cache.delete(map);
        fn();
      };
      map.observe(handler);
      return () => map.unobserve(handler);
    },
    () => {
      let list = cache.get(map);
      if (!list) {
        list = [...map.values()];
        cache.set(map, list);
      }
      return list;
    },
  );
}
