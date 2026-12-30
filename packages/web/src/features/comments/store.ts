import { useSyncExternalStore } from 'react';
import type { Editor } from '@tiptap/core';
import { notify } from '../../lib/notice';

/** Something for Claude to make at the cursor: how its composer starts. */
export interface ClaudeRequest {
  /** Words already in the composer, for the person to finish. */
  initial: string;
  placeholder?: string;
}

/** The id of the comments rail, for its button and for what stands beside it. */
export const COMMENTS_PANEL = 'dc-comments-rail';

/** The rail's view state for one editor: which thread is active and which composer is open. */
export interface CommentsUiState {
  active: string | null;
  /** A new thread whose first comment is being written. */
  composing: { id: string; kind: 'comment' | 'claude'; request?: ClaudeRequest } | null;
  showResolved: boolean;
  /** On narrow screens the rail is a side panel. */
  panelOpen: boolean;
}

export class CommentsUiStore {
  private state: CommentsUiState = {
    active: null,
    composing: null,
    showResolved: false,
    panelOpen: false,
  };
  private listeners = new Set<() => void>();
  /**
   * Words that were typed and not posted yet: of a new comment or a reply by the id of its thread, of an
   * edit by `edit:` and that of its comment. They wait here while their card is closed.
   */
  readonly drafts = new Map<string, string>();

  get = (): CommentsUiState => this.state;

  set(patch: Partial<CommentsUiState>): void {
    if (Object.entries(patch).every(([k, v]) => this.state[k as keyof CommentsUiState] === v))
      return;
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn();
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
}

const stores = new WeakMap<Editor, CommentsUiStore>();

export function commentsUi(editor: Editor): CommentsUiStore {
  let s = stores.get(editor);
  if (!s) {
    s = new CommentsUiStore();
    stores.set(editor, s);
  }
  return s;
}

export function useCommentsUi(store: CommentsUiStore): CommentsUiState {
  return useSyncExternalStore(store.subscribe, store.get);
}

/**
 * Whether a new comment has words that were not posted. A second one would take its place, so the person
 * goes back to it instead.
 */
export function returnToDraft(store: CommentsUiStore): boolean {
  const { composing } = store.get();
  if (!composing) return false;
  const words = store.drafts.get(composing.id)?.trim();
  if (!words || words === composing.request?.initial.trim()) return false;
  store.set({ active: composing.id, panelOpen: true });
  // After the panel has come in, and after a menu gave the keys back.
  setTimeout(() => {
    const card = `.dc-thread[data-thread="${CSS.escape(composing.id)}"]`;
    document.querySelector<HTMLElement>(`${card} textarea`)?.focus();
  }, 50);
  notify('Post or cancel this comment before you start another.');
  return true;
}
