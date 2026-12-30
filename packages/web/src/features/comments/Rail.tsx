import { ResolvedButton } from './CommentsStatus';
import { commentableBlock } from '../contextMenu/place';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { MessageSquare } from '@canvas/design/icons';
import { useCurrentEditor } from '@tiptap/react';
import type { Editor } from '@tiptap/core';
import { NodeSelection, type Selection } from '@tiptap/pm/state';
import type * as Y from 'yjs';
import { commentedBlock, newId, type CommentThread } from '@doc-canvas/core';
import { Kbd, PanelToggle, SidePanel } from '@canvas/design';
import { useSession } from '../../editor/Editor';
import { notify } from '../../lib/notice';
import { WIDE, useMediaQuery } from '../../lib/useMediaQuery';
import { registerCommands } from '../../lib/commands';
import { ADD_COMMENT_KEY, ASK_CLAUDE_KEY, commentHighlightKey } from './extension';
import { sameAnchors, useRailLayout, type RailAnchor } from '../rail/useRailLayout';
import {
  anchorFor,
  commentsAt,
  removeCommentMark,
  isWordless,
  spotBefore,
  type Range,
} from './marks';
import {
  COMMENTS_PANEL,
  commentsUi,
  returnToDraft,
  useCommentsUi,
  type ClaudeRequest,
  type CommentsUiStore,
} from './store';
import { createThread, deleteThread, threadsMap, useThreads } from './threads';
import { isUnwritten } from '../firstSteps/blank';
import { Dock } from '../rail/Dock';
import { partOf, startBlockThread } from './parts';
import { stepComment, threadRanges, toggleResolved } from './step';
import { useActiveSuggestion } from '../suggestions/store';
import { ThreadCard } from './ThreadCard';
import { useComposerInView } from './useComposerInView';

/** The place in the rail of the comments whose text is gone: together, above the others. */
const DETACHED = 'detached';

/** Starts a thread on the selection: the mark goes on the text and the composer opens in the rail. */
export function startThread(
  editor: Editor,
  ydoc: Y.Doc,
  store: CommentsUiStore,
  kind: 'comment' | 'claude',
): void {
  // With nothing selected it is about the paragraph at the cursor, as in the right-click menu.
  const { from, to } = commentableBlock(editor.state) ?? wholeRange(editor.state.selection);
  if (from === to) {
    notify(
      kind === 'claude'
        ? 'Select the text you want to ask the AI about first.'
        : 'Select the text you want to comment on first.',
    );
    return;
  }
  const block = editor.state.selection instanceof NodeSelection && editor.state.selection.node;
  if (block && isWordless(block)) startBlockThread(editor, ydoc, store, from, kind);
  else threadOn(editor, ydoc, store, { from, to }, kind);
}

/** All that is selected. For cells it is from the first to the last one, as they are read. */
function wholeRange({ ranges }: Selection): Range {
  return {
    from: Math.min(...ranges.map(({ $from }) => $from.pos)),
    to: Math.max(...ranges.map(({ $to }) => $to.pos)),
  };
}

function threadOn(
  editor: Editor,
  ydoc: Y.Doc,
  store: CommentsUiStore,
  { from, to }: Range,
  kind: 'comment' | 'claude',
  request?: ClaudeRequest,
): void {
  const type = editor.schema.marks.comment;
  if (!type || returnToDraft(store)) return;
  const id = newId('c');
  const anchor = anchorFor(editor.state.doc, from, to);
  // Not an edit of the text: undo goes past it, to the last thing that was typed.
  editor.view.dispatch(
    editor.state.tr.addMark(from, to, type.create({ id })).setMeta('addToHistory', false),
  );
  createThread(ydoc, { id, anchor, status: 'open', toClaude: kind === 'claude' });
  store.set({ active: id, composing: { id, kind, request }, panelOpen: true });
}

/** Asks Claude to fill in a template that nobody has written in. The request sits on its first words. */
export function askToFillIn(editor: Editor, ydoc: Y.Doc): void {
  let words: Range | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (!words && node.isTextblock && node.textContent.trim())
      words = { from: pos + 1, to: pos + 1 + node.content.size };
    return !words;
  });
  if (words) threadOn(editor, ydoc, commentsUi(editor), words, 'claude', FILL_IN);
}

/** What the slash menu offers Claude to make. The request sits on what is just before the cursor. */
const REQUESTS: {
  id: string;
  title: string;
  keywords: string[];
  request: ClaudeRequest;
}[] = [
  {
    id: 'claude.askHere',
    title: 'Ask AI to write here',
    keywords: ['ai', 'draft', 'generate', 'help', 'continue'],
    request: {
      initial: 'After this, write ',
      placeholder: 'What should the AI write here?',
    },
  },
  {
    id: 'claude.diagram',
    title: 'Diagram drawn by the AI',
    keywords: ['claude', 'draw', 'flow', 'flowchart', 'drawing', 'architecture'],
    request: {
      initial: 'Draw a diagram after this, showing ',
      placeholder: 'What should the diagram show?',
    },
  },
  {
    id: 'claude.chart',
    title: 'Chart drawn by the AI',
    keywords: ['claude', 'graph', 'plot', 'bar', 'line', 'pie', 'data'],
    request: {
      initial: 'Make a chart after this, from ',
      placeholder: 'What should the chart show, and where are its numbers?',
    },
  },
];

/** The request while there is nothing but a title: there is no text yet to go on after. */
const FIRST: ClaudeRequest = {
  initial: 'Write a first draft. ',
  placeholder: 'What should the draft say?',
};
const FILL_IN: ClaudeRequest = {
  initial: 'Fill in this template. ',
  placeholder: 'What should it say?',
};

export function CommentsRail() {
  const { editor } = useCurrentEditor();
  const session = useSession();
  if (!editor) return null;
  return <Rail editor={editor} ydoc={session.ydoc} />;
}

function Rail({ editor, ydoc }: { editor: Editor; ydoc: Y.Doc }) {
  const store = commentsUi(editor);
  const ui = useCommentsUi(store);
  const threads = useThreads(ydoc);
  const wide = useMediaQuery(WIDE);
  const ranges = useCommentRanges(editor, threads);
  useMinuteTick();

  useEffect(
    () =>
      registerCommands([
        ...REQUESTS.map(({ request, ...command }) => ({
          ...command,
          group: 'AI' as const,
          when: (ed: Editor) => !!spotBefore(ed.state),
          run: (ed: Editor) => {
            const spot = spotBefore(ed.state);
            if (!spot) return;
            if (spot.block) startBlockThread(ed, ydoc, store, spot.from, 'claude', request);
            else
              threadOn(
                ed,
                ydoc,
                store,
                spot,
                'claude',
                isUnwritten(ed.state.doc) ? FIRST : request,
              );
          },
        })),
        {
          id: 'comment.add',
          title: 'Comment',
          group: 'Review',
          shortcut: ADD_COMMENT_KEY,
          keywords: ['comment', 'note', 'annotate', 'thread'],
          run: (ed) => startThread(ed, ydoc, store, 'comment'),
        },
        {
          id: 'claude.ask',
          title: 'Ask AI about this',
          group: 'AI',
          shortcut: ASK_CLAUDE_KEY,
          keywords: ['claude', 'ask', 'question', 'comment'],
          run: (ed) => startThread(ed, ydoc, store, 'claude'),
        },
        {
          id: 'comments.toggleResolved',
          title: 'Show or hide resolved comments',
          group: 'View',
          keywords: ['resolved', 'comments'],
          run: (ed) => toggleResolved(ed, ydoc, store),
        },
        {
          id: 'comments.next',
          title: 'Next comment',
          group: 'Review',
          keywords: ['comments', 'go to', 'find'],
          run: (ed) => stepComment(ed, ydoc, store, 1),
        },
        {
          id: 'comments.previous',
          title: 'Previous comment',
          group: 'Review',
          keywords: ['comments', 'go to', 'find'],
          run: (ed) => stepComment(ed, ydoc, store, -1),
        },
        {
          id: 'comments.panel',
          title: 'Show or hide comments',
          group: 'View',
          keywords: ['comments', 'panel', 'rail'],
          run: () => store.set({ panelOpen: !store.get().panelOpen }),
        },
      ]),
    [ydoc, store],
  );

  // The active thread follows the cursor while the person works in the page.
  useEffect(() => {
    const onSelection = () => {
      if (!editor.view.hasFocus()) return;
      const known = new Set(threads.filter((t) => t.status === 'open').map((t) => t.id));
      const { doc, selection } = editor.state;
      const at = [
        ...commentsAt(doc, selection.from),
        ...(selection instanceof NodeSelection
          ? threads
              .filter((t) => commentedBlock(t.anchor) && ranges.get(t.id)?.from === selection.from)
              .map((t) => t.id)
          : []),
      ];
      const ids = at.filter((id) => known.has(id));
      const current = store.get().active;
      store.set({ active: ids.includes(current ?? '') ? current : (ids.at(-1) ?? null) });
    };
    editor.on('selectionUpdate', onSelection);
    editor.on('focus', onSelection);
    return () => {
      editor.off('selectionUpdate', onSelection);
      editor.off('focus', onSelection);
    };
  }, [editor, store, threads, ranges]);

  useComposerInView();

  // A composer whose thread went away (deleted elsewhere) closes.
  useEffect(() => {
    if (ui.composing && !threads.some((t) => t.id === ui.composing?.id))
      store.set({ composing: null });
  }, [threads, ui.composing, store]);

  const composingId = ui.composing?.id ?? null;
  const shownIds = useMemo(
    () =>
      threads
        .filter((t) => t.status === 'open' && (t.comments[0]?.body || t.id === composingId))
        .map((t) => t.id),
    [threads, composingId],
  );
  // As text, so the highlights are drawn again only when a block has moved.
  const onBlocks = JSON.stringify(
    threads.flatMap((t) => {
      const range = commentedBlock(t.anchor) && ranges.get(t.id);
      return range ? [{ id: t.id, from: range.from }] : [];
    }),
  );
  useEffect(() => {
    const view = editor.view;
    if (view.isDestroyed) return;
    const blocks = onBlocks ? (JSON.parse(onBlocks) as { id: string; from: number }[]) : [];
    view.dispatch(
      view.state.tr
        .setMeta(commentHighlightKey, { active: ui.active, shown: shownIds, blocks })
        .setMeta('addToHistory', false),
    );
  }, [editor, ui.active, shownIds, onBlocks]);

  // Words in a closed card are not sent either, so the browser asks before the page closes on them.
  useEffect(() => {
    const ask = (e: BeforeUnloadEvent) => {
      const waits = threads.some((t) =>
        [t.id, ...t.comments.map((c) => `edit:${c.id}`)].some((id) => store.drafts.get(id)?.trim()),
      );
      if (waits) e.preventDefault();
    };
    addEventListener('beforeunload', ask);
    return () => removeEventListener('beforeunload', ask);
  }, [threads, store]);

  // A draft left without posting (focus moved on, the page closed) is removed with its mark, so the
  // file never keeps an empty thread.
  const draft = useRef<string | null>(null);
  useEffect(() => {
    const discard = (id: string | null) => {
      if (!id) return;
      const t = threadsMap(ydoc).get(id);
      if (!t || t.comments[0]?.body) return;
      deleteThread(ydoc, id);
      if (!editor.view.isDestroyed)
        editor.view.dispatch(removeCommentMark(editor.state.tr, id).setMeta('addToHistory', false));
    };
    if (draft.current !== composingId) discard(draft.current);
    draft.current = composingId;
    const onHide = () => discard(draft.current);
    window.addEventListener('pagehide', onHide);
    return () => window.removeEventListener('pagehide', onHide);
  }, [composingId, ydoc, editor]);
  useEffect(
    () => () => {
      const id = draft.current;
      const t = id ? threadsMap(ydoc).get(id) : undefined;
      if (id && t && !t.comments[0]?.body) {
        deleteThread(ydoc, id);
        if (!editor.view.isDestroyed)
          editor.view.dispatch(
            removeCommentMark(editor.state.tr, id).setMeta('addToHistory', false),
          );
      }
    },
    [ydoc, editor],
  );

  const { anchored, detached } = useMemo(() => {
    const composingId = ui.composing?.id;
    // A thread someone else is still writing has no text yet; it shows once posted.
    const visible = threads.filter(
      (t) =>
        (t.comments[0]?.body || t.id === composingId) &&
        (t.status === 'open' || ui.showResolved || t.id === ui.active),
    );
    const anchored: { thread: CommentThread; range: Range }[] = [];
    const detached: CommentThread[] = [];
    for (const t of visible) {
      const range = ranges.get(t.id);
      if (range) anchored.push({ thread: t, range });
      // A new comment has its place a moment later. One whose words are gone keeps what was typed in it.
      else if (t.id !== composingId || store.drafts.has(t.id)) detached.push(t);
    }
    anchored.sort((a, b) => a.range.from - b.range.from);
    return { anchored, detached };
  }, [threads, ranges, ui.showResolved, ui.active, ui.composing, store]);

  const openCount = threads.filter((t) => t.status === 'open' && t.comments[0]?.body).length;
  const resolvedCount = threads.filter((t) => t.status === 'resolved').length;

  // Layout: each card level with its text. The cards share one layout with every other feature in
  // the right rail (suggestions), so cards never overlap. Tops there are relative to the rail
  // itself; this stack may start lower, so its offset is added to anchors and taken off positions.
  const stackRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef(new Map<string, HTMLElement>());
  const [anchors, setAnchors] = useState<RailAnchor[]>([]);
  const [offset, setOffset] = useState(0);
  const [tick, remeasure] = useReducerTick();

  useLayoutEffect(() => {
    const stack = stackRef.current;
    // No cards, nothing to measure: reading layout here would force it while a long doc first renders.
    if (!wide || !stack || editor.view.isDestroyed || !(anchored.length || detached.length)) {
      setAnchors((prev) => (prev.length ? [] : prev));
      return;
    }
    const rail = stack.closest('.dc-rail') ?? stack;
    const railTop = rail.getBoundingClientRect().top;
    const nextOffset = Math.round(stack.getBoundingClientRect().top - railTop);
    const next = anchored.flatMap(({ thread, range }) => {
      let top: number;
      let left: number;
      try {
        ({ top, left } = editor.view.coordsAtPos(
          Math.min(range.from, editor.state.doc.content.size),
        ));
      } catch {
        return [];
      }
      // A thread on a part of a diagram sits level with that part.
      const part = partOf(thread);
      if (part) {
        const figure = editor.view.nodeDOM(range.from);
        const el =
          figure instanceof Element
            ? [...figure.querySelectorAll('[data-anchor]')].find(
                (e) => e.getAttribute('data-anchor') === part.name,
              )
            : undefined;
        if (el) top = el.getBoundingClientRect().top;
      }
      return [
        {
          key: thread.id,
          top: Math.round(Math.max(nextOffset, top - railTop)),
          left: Math.round(left),
        },
      ];
    });
    if (detached.length) next.unshift({ key: DETACHED, top: nextOffset, left: 0 });
    setOffset(nextOffset);
    setAnchors((prev) => (sameAnchors(prev, next) ? prev : next));
  }, [wide, editor, anchored, detached, tick]);

  const { top: sharedTop, measure: measureCard } = useRailLayout(
    'comments',
    anchors,
    !wide ? null : detached.some((t) => t.id === ui.active) ? DETACHED : ui.active,
  );
  const topOf = (id: string) => Math.max(0, sharedTop(id) - offset);

  useEffect(() => {
    for (const { key } of anchors) {
      const el = cardRefs.current.get(key);
      if (el && !el.dataset.settled) requestAnimationFrame(() => (el.dataset.settled = ''));
    }
  }, [anchors]);

  // Re-measure when the page changes size; card heights are observed by the shared layout.
  useEffect(() => {
    if (!wide) return;
    const ro = new ResizeObserver(remeasure);
    ro.observe(editor.view.dom);
    addEventListener('resize', remeasure);
    void document.fonts?.ready.then(remeasure);
    return () => {
      ro.disconnect();
      removeEventListener('resize', remeasure);
    };
  }, [wide, editor, remeasure]);

  const stackHeight = Math.max(
    0,
    ...anchors.map(({ key }) => topOf(key) + (cardRefs.current.get(key)?.offsetHeight ?? 0)),
  );

  const cardRef = useRef(new Map<string, (el: HTMLElement | null) => void>());
  const setCardRef = useCallback(
    (id: string) => {
      let ref = cardRef.current.get(id);
      if (!ref) {
        const measured = measureCard(id);
        ref = (el: HTMLElement | null) => {
          if (el) cardRefs.current.set(id, el);
          else cardRefs.current.delete(id);
          measured(el);
        };
        cardRef.current.set(id, ref);
      }
      return ref;
    },
    [measureCard],
  );

  const activate = (thread: CommentThread, range?: Range) => {
    store.set({ active: thread.id });
    // A docked card is there because its words were pressed.
    if (!wide && store.get().panelOpen && range) {
      // A thread on a block or a part of a diagram has the block's range: scroll to the block itself.
      const dom = thread.anchor.part
        ? (editor.view.nodeDOM(range.from) ?? editor.view.domAtPos(range.from).node)
        : editor.view.domAtPos(range.from).node;
      (dom instanceof Element ? dom : dom.parentElement)?.scrollIntoView({
        block: 'center',
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      });
    }
  };

  const card = (thread: CommentThread, range: Range | undefined, isDetached = false) => (
    <ThreadCard
      key={thread.id}
      ref={isDetached ? undefined : setCardRef(thread.id)}
      thread={thread}
      editor={editor}
      ydoc={ydoc}
      active={ui.active === thread.id}
      composing={ui.composing?.id === thread.id ? ui.composing.kind : null}
      drafts={store.drafts}
      request={ui.composing?.id === thread.id ? ui.composing.request : undefined}
      showQuote={!wide || isDetached}
      detached={isDetached}
      style={wide && !isDetached ? { position: 'absolute', top: topOf(thread.id) } : undefined}
      onActivate={() => activate(thread, range)}
      onComposed={() => store.set({ composing: null })}
      onDeactivate={() => store.set({ active: null })}
    />
  );

  const panelOpen = !wide && ui.panelOpen;
  // Too narrow for the rail: the open comment's card stands at the foot of the page, where a suggestion's
  // does. That one goes first where both are on the same words.
  const suggestion = useActiveSuggestion();
  const docked =
    wide || panelOpen || suggestion || ui.composing
      ? undefined
      : anchored.find((a) => a.thread.id === ui.active);
  return (
    <>
      {!wide && !panelOpen && (
        <PanelToggle
          label="Comments"
          icon={<MessageSquare size={16} aria-hidden="true" />}
          count={openCount}
          expanded={panelOpen}
          controls={COMMENTS_PANEL}
          onClick={() => store.set({ panelOpen: !ui.panelOpen })}
        />
      )}
      {docked && (
        <Dock
          editor={editor}
          about={docked.thread.id}
          {...docked.range}
          className="dc-suggestion-dock"
          aria-label="Comment"
          onClose={() => store.set({ active: null })}
        >
          {card(docked.thread, docked.range)}
        </Dock>
      )}
      <SidePanel
        id={COMMENTS_PANEL}
        data-rail="comments"
        className="dc-comments-rail"
        mode={wide ? 'rail' : 'panel'}
        open={panelOpen}
        title="Comments"
        closeLabel="Close comments"
        onClose={() => store.set({ panelOpen: false })}
      >
        {!wide && anchored.length === 0 && detached.length === 0 && (
          <p className="dc-comments-empty">
            No comments yet. Select some text and press <Kbd keys={ADD_COMMENT_KEY} /> to add one.
          </p>
        )}
        <div
          ref={stackRef}
          className="dc-comments-stack"
          style={wide ? { height: stackHeight } : undefined}
        >
          {(wide || panelOpen) && anchored.map(({ thread, range }) => card(thread, range))}
          {(wide || panelOpen) && detached.length > 0 && (
            <section
              ref={wide ? setCardRef(DETACHED) : undefined}
              className="dc-comments-detached"
              aria-labelledby="dc-detached-heading"
              style={wide ? { top: topOf(DETACHED) } : undefined}
            >
              <h3 id="dc-detached-heading">Detached</h3>
              <p>The text these comments were on has changed or been removed.</p>
              {detached.map((t) => card(t, undefined, true))}
            </section>
          )}
        </div>
        {!wide && resolvedCount > 0 && (
          <div className="dc-comments-footer">
            <ResolvedButton count={resolvedCount} />
          </div>
        )}
      </SidePanel>
    </>
  );
}

/**
 * Comment ranges in the current doc. Read from the editor on every render, so a new mark and its new
 * thread always arrive together; edits re-render the rail at most once a frame.
 */
function useCommentRanges(editor: Editor, threads: readonly CommentThread[]): Map<string, Range> {
  const [, setTick] = useState(0);
  const memo = useRef<{ doc: unknown; threads: unknown; ranges: Map<string, Range> } | null>(null);
  useEffect(() => {
    let frame = 0;
    const onTx = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setTick((n) => n + 1));
    };
    editor.on('transaction', onTx);
    return () => {
      cancelAnimationFrame(frame);
      editor.off('transaction', onTx);
    };
  }, [editor]);
  const doc = editor.state.doc;
  if (memo.current?.doc !== doc || memo.current.threads !== threads) {
    memo.current = { doc, threads, ranges: threadRanges(doc, threads) };
  }
  return memo.current.ranges;
}

function useReducerTick(): [number, () => void] {
  const [n, setN] = useState(0);
  const bump = useCallback(() => setN((x) => x + 1), []);
  return [n, bump];
}

/** Re-renders once a minute so "5 min ago" stays true. */
function useMinuteTick(): void {
  const [, setN] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setN((x) => x + 1), 60_000);
    return () => clearInterval(t);
  }, []);
}
