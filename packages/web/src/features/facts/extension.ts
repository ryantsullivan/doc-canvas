import { Extension } from '@tiptap/core';
import type { Node } from '@tiptap/pm/model';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import {
  findAnchor,
  indexText,
  suggestionRanges,
  type FactView,
  type PMNode,
} from '@doc-canvas/core';
import type { DocSession } from '../../lib/session';

/** A fact and where its words are now. */
export interface PlacedFact extends FactView {
  from: number;
  to: number;
}

interface FactsState {
  facts: readonly FactView[];
  placed: PlacedFact[];
}

const factsKey = new PluginKey<FactsState>('dc-facts');
/** How long after the last change to the text the facts are looked for again. */
const SETTLE_MS = 300;

/** The text as the file has it, so that a fact is found while a suggestion is open inside its words. */
function withoutSuggested(doc: Node): { text: string; positions: number[] } {
  const all = indexText(doc.toJSON() as PMNode);
  const added = suggestionRanges(doc).filter((r) => r.kind === 'insert');
  if (!added.length) return all;
  let text = '';
  const positions: number[] = [];
  for (let i = 0; i < all.text.length; i++) {
    const at = all.positions[i]!;
    if (added.some((r) => r.from <= at && at < r.to)) continue;
    text += all.text[i];
    positions.push(at);
  }
  return { text, positions };
}

/** Finds the words of each fact. Those that are not in the text any more are left out. */
export function placeFacts(doc: Node, facts: readonly FactView[]): PlacedFact[] {
  if (!facts.length) return [];
  const { text, positions } = withoutSuggested(doc);
  return facts.flatMap((fact) => {
    const found = fact.quote ? findAnchor(text, fact) : null;
    if (!found) return [];
    return [{ ...fact, from: positions[found.from]!, to: positions[found.to - 1]! + 1 }];
  });
}

export const factsIn = (state: EditorState): PlacedFact[] => factsKey.getState(state)?.placed ?? [];

/** The fact that the cursor is in, or beside. */
export function factAt(state: EditorState): PlacedFact | undefined {
  const { from, empty } = state.selection;
  if (!empty) return undefined;
  const near = factsIn(state).filter((fact) => fact.from <= from && from <= fact.to);
  return near.find((fact) => fact.from < from && from < fact.to) ?? near[0];
}

/**
 * Quiet marks on the words whose source is known, missing or changed. They are drawn over the text and are
 * not in it, so nothing of them is copied, saved or exported.
 */
export const factsExtension = (session: DocSession) =>
  Extension.create({
    name: 'dcFacts',
    addProseMirrorPlugins: () => [
      new Plugin<FactsState>({
        key: factsKey,
        state: {
          init: () => ({ facts: [], placed: [] }),
          apply(tr, value) {
            const facts = tr.getMeta(factsKey) as readonly FactView[] | undefined;
            if (facts) return { facts, placed: placeFacts(tr.doc, facts) };
            if (!tr.docChanged || !value.placed.length) return value;
            // Until they are looked for again, they move with the text around them.
            const placed = value.placed
              .map((fact) => ({
                ...fact,
                from: tr.mapping.map(fact.from, 1),
                to: tr.mapping.map(fact.to, -1),
              }))
              .filter((fact) => fact.to > fact.from);
            return { ...value, placed };
          },
        },
        props: {
          decorations(state) {
            const marks = factsIn(state).map((fact) =>
              Decoration.inline(fact.from, fact.to, {
                class: 'dc-fact',
                'data-source': fact.state,
              }),
            );
            return marks.length ? DecorationSet.create(state.doc, marks) : DecorationSet.empty;
          },
        },
        view(view) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const show = () => {
            const facts = (session.meta.get('facts') as FactView[] | undefined) ?? [];
            if (view.isDestroyed || (!facts.length && !factsKey.getState(view.state)?.facts.length))
              return;
            view.dispatch(view.state.tr.setMeta(factsKey, facts).setMeta('addToHistory', false));
          };
          const later = () => {
            clearTimeout(timer);
            timer = setTimeout(show, SETTLE_MS);
          };
          const observe = (event: { keysChanged: Set<string> }) =>
            event.keysChanged.has('facts') && later();
          session.meta.observe(observe);
          later();
          return {
            update(_view, before) {
              if (before.doc !== view.state.doc && factsKey.getState(view.state)?.facts.length)
                later();
            },
            destroy() {
              clearTimeout(timer);
              session.meta.unobserve(observe);
            },
          };
        },
      }),
    ],
  });
