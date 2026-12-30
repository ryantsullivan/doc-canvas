import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { relativePositionToAbsolutePosition, ySyncPluginKey } from '@tiptap/y-tiptap';
import * as Y from 'yjs';
import type { Awareness } from 'y-protocols/awareness';
import { claudeWatcher } from './claude';

const key = new PluginKey<DecorationSet>('claudeWorking');

/** Resolves a Yjs relative position (JSON) to a position in the editor's document. */
export function resolveRelative(state: EditorState, json: unknown): number | null {
  const ystate = ySyncPluginKey.getState(state);
  if (!ystate?.binding || json == null) return null;
  try {
    const pos = relativePositionToAbsolutePosition(
      ystate.doc,
      ystate.type,
      Y.createRelativePositionFromJSON(json),
      ystate.binding.mapping,
    );
    return pos == null ? null : Math.max(0, Math.min(pos, state.doc.content.size));
  } catch {
    return null;
  }
}

function build(state: EditorState, awareness: Awareness): DecorationSet {
  const passages = claudeWatcher(awareness)
    .get()
    .flatMap(({ working }) => {
      if (!working) return [];
      const a = resolveRelative(state, working.anchor);
      const b = resolveRelative(state, working.head);
      if (a == null || b == null || a === b) return [];
      return Decoration.inline(Math.min(a, b), Math.max(a, b), {
        class: 'dc-claude-working',
        'data-claude-working': '',
      });
    });
  return passages.length ? DecorationSet.create(state.doc, passages) : DecorationSet.empty;
}

/**
 * The passage each Claude is working on, as a soft clay highlight. It follows the text as anyone edits,
 * because Claude publishes it as Yjs relative positions.
 */
export const ClaudeWorking = Extension.create<{ awareness: Awareness | null }>({
  name: 'claudeWorking',
  addOptions() {
    return { awareness: null };
  },
  addProseMirrorPlugins() {
    const awareness = this.options.awareness;
    if (!awareness) return [];
    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: () => DecorationSet.empty,
          apply(tr, old, _prev, next) {
            if (tr.getMeta(key)) return build(next, awareness);
            // Yjs catches up with a local edit only after this transaction, so map the highlight now
            // and resolve it again from the relative positions once the binding has synced.
            if (tr.docChanged) return old.map(tr.mapping, tr.doc);
            return old;
          },
        },
        props: { decorations: (state) => key.getState(state) },
        view(view) {
          const refresh = () => {
            if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(key, true));
          };
          const off = claudeWatcher(awareness).subscribe(refresh);
          // The binding may not be ready on the first state; resolve again once it is.
          let t = setTimeout(refresh, 0);
          return {
            update(_view, prev) {
              const isWorking = claudeWatcher(awareness)
                .get()
                .some((claude) => claude.working);
              if (prev.doc === view.state.doc || !isWorking) return;
              clearTimeout(t);
              t = setTimeout(refresh, 0);
            },
            destroy() {
              off();
              clearTimeout(t);
            },
          };
        },
      }),
    ];
  },
});
