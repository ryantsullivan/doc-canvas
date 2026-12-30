import { Extension } from '@tiptap/core';
import { type EditorState, Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Mark, Node } from '@tiptap/pm/model';
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import type * as Y from 'yjs';
import { Y_KEYS, suggestionRanges, type SuggestionMeta } from '@doc-canvas/core';
import { REVIEW_KEYS } from '@canvas/design';
import { localUser } from '../../lib/user';
import { notify } from '../../lib/notice';
import { fileVersionPlugin } from './fileVersion';
import { readingPlugin } from './reading';
import { refusal, trackingPlugin } from './tracking';
import { activeSuggestion, editMode, hoveredSuggestion } from './store';
import { rangeAt, settleAndStep, step, suggestionAtCursor } from './actions';

export const SHORTCUTS = {
  /** Bound on the window (see SuggestionsRail), so it works outside the page too. */
  toggle: 'Mod-Alt-Shift-S',
  next: REVIEW_KEYS.next,
  previous: REVIEW_KEYS.previous,
  accept: REVIEW_KEYS.accept,
  reject: REVIEW_KEYS.reject,
} as const;

const activeKey = new PluginKey<DecorationSet>('dc-suggestion-active');

/** The suggestion id under a DOM node: an inline `ins`/`del` mark, or a tracked block. */
function idAt(target: EventTarget | null): string | null {
  const el = target instanceof Element ? target : null;
  return el?.closest('[data-suggestion-id]')?.getAttribute('data-suggestion-id') ?? null;
}

function renderMark(tag: 'ins' | 'del', mark: Mark): HTMLElement {
  const el = document.createElement(tag);
  el.dataset.suggestion = '';
  el.dataset.suggestionId = String(mark.attrs.id);
  el.dataset.author = mark.attrs.author === 'claude' ? 'claude' : 'person';
  return el;
}

/**
 * The active suggestion, and every block that is proposed or proposed for deletion as a whole: a view
 * of its own, such as a picture's, does not draw the attribute that says so.
 */
function draw(doc: Node): DecorationSet {
  const active = new Set([activeSuggestion.get(), hoveredSuggestion.get()]);
  const decos = suggestionRanges(doc).flatMap((r) => {
    const cls = active.has(r.id) ? { class: 'dc-suggestion-active' } : {};
    if (!r.block) return cls.class ? [Decoration.inline(r.from, r.to, cls)] : [];
    const kind = { 'data-suggestion-id': r.id, 'data-suggestion-kind': r.kind };
    return [Decoration.node(r.from, r.to, { ...kind, ...cls })];
  });
  return decos.length ? DecorationSet.create(doc, decos) : DecorationSet.empty;
}

/**
 * Highlights the active suggestion's text, follows the cursor and the pointer into suggestions, and
 * re-draws when the active card changes.
 */
function activePlugin(): Plugin {
  return new Plugin<DecorationSet>({
    key: activeKey,
    state: {
      init: (_, state) => draw(state.doc),
      apply(tr, old, _prev, state) {
        if (!tr.docChanged && tr.getMeta(activeKey) === undefined) return old;
        return draw(state.doc);
      },
    },
    props: {
      decorations: (state) => activeKey.getState(state),
      // Core renders every mark attribute, `id` included, which repeats one DOM id across the
      // insert and delete halves of a change. The canvas draws them with data attributes instead.
      markViews: {
        suggestionInsert: (mark) => ({ dom: renderMark('ins', mark) }),
        suggestionDelete: (mark) => ({ dom: renderMark('del', mark) }),
      },
      handleDOMEvents: {
        mouseover(_view, event) {
          hoveredSuggestion.set(idAt(event.target));
          return false;
        },
        mouseleave(_view, event) {
          // Moving onto a card: the card has already said which suggestion is under the pointer.
          const to = (event as MouseEvent).relatedTarget;
          if (!(to instanceof Element && to.closest('[data-suggestion-card]')))
            hoveredSuggestion.set(null);
          return false;
        },
      },
    },
    view(view) {
      const redraw = () => {
        if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(activeKey, true));
      };
      const offActive = activeSuggestion.subscribe(redraw);
      const offHover = hoveredSuggestion.subscribe(redraw);
      return {
        update(v, prev) {
          if (v.state.selection.eq(prev.selection) || !v.hasFocus()) return;
          const { from, to } = v.state.selection;
          const hit = rangeAt(suggestionRanges(v.state.doc), from, to);
          // Outside the dispatch that is running now. Moving out of every suggestion lets go of
          // the active one, which also closes the docked card on narrow screens.
          const next = hit?.id ?? null;
          if (next !== activeSuggestion.get()) queueMicrotask(() => activeSuggestion.set(next));
        },
        destroy() {
          offActive();
          offHover();
        },
      };
    },
  });
}

const ydocOf = (state: EditorState): Y.Doc | undefined =>
  (ySyncPluginKey.getState(state) as { doc?: Y.Doc } | undefined)?.doc;

/** Writes metadata for the person's new suggestions into the live doc's `suggestions` map. */
function recordMetas(state: EditorState, metas: SuggestionMeta[]) {
  const ydoc = ydocOf(state);
  if (!ydoc) return;
  const map = ydoc.getMap<SuggestionMeta>(Y_KEYS.SUGGESTIONS);
  ydoc.transact(() => {
    for (const m of metas) if (!map.has(m.id)) map.set(m.id, m);
  });
}

/**
 * Signs such as `## ` and `**bold**` while suggesting. The editor makes nothing of them when typed words
 * come out other than they went in, as they do once they are marked as proposed, so it is asked again.
 */
export const SuggestedSigns = Extension.create({
  name: 'dcSuggestedSigns',
  // Before the rules themselves, which stop at the first that fits.
  priority: 1000,
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          handleTextInput(view, _from, _to, text) {
            if (!text || editMode.get() !== 'suggesting' || /[\p{L}\p{N}]$/u.test(text))
              return false;
            queueMicrotask(() => {
              if (view.isDestroyed || view.composing) return;
              const { $from, empty } = view.state.selection;
              if (!empty || !$from.nodeBefore?.text?.endsWith(text)) return;
              // At once: the `applyInputRules` meta waits, and the next key would come first.
              const at = $from.pos;
              const nothing = () => view.state.tr;
              view.someProp('handleTextInput', (typed) => typed(view, at, at, '', nothing));
            });
            return false;
          },
        },
      }),
    ];
  },
});

/** Suggesting mode, review keys and the active-suggestion highlight. Adds no schema. */
export const Suggestions = Extension.create({
  name: 'dcSuggestions',

  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      trackingPlugin({
        isSuggesting: () => editMode.get() === 'suggesting',
        authorName: () => localUser().name,
        onCreate: (metas) => recordMetas(editor.state, metas),
      }),
      fileVersionPlugin(
        (state, id) =>
          ydocOf(state)?.getMap<SuggestionMeta>(Y_KEYS.SUGGESTIONS).get(id)?.author.kind === 'disk',
      ),
      new Plugin({
        filterTransaction(tr) {
          const suggesting = editMode.get() === 'suggesting' ? localUser().name : null;
          const why = refusal(tr, suggesting);
          if (why) notify(why);
          return !why;
        },
      }),
      activePlugin(),
      readingPlugin(),
    ];
  },

  addKeyboardShortcuts() {
    const editor = this.editor;
    const current = () => suggestionAtCursor(editor);
    return {
      [SHORTCUTS.next]: () => {
        step(editor, 1);
        return true;
      },
      [SHORTCUTS.previous]: () => {
        step(editor, -1);
        return true;
      },
      [SHORTCUTS.accept]: () => {
        const s = current();
        if (s) settleAndStep(editor, 'accept', s.id);
        return !!s;
      },
      [SHORTCUTS.reject]: () => {
        const s = current();
        if (s) settleAndStep(editor, 'reject', s.id);
        return !!s;
      },
    };
  },
});
