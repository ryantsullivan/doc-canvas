import { CursorPlace } from '../lib/cursorPlace';
import { SharedCopies } from '../lib/copies';
import { UndoSteps } from '../lib/undoSteps';
import { yCursorPluginKey, ySyncPluginKey } from '@tiptap/y-tiptap';
import { Extension, type AnyExtension } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';
import type { DecorationSet } from '@tiptap/pm/view';
import Collaboration from '@tiptap/extension-collaboration';
import CollaborationCaret from '@tiptap/extension-collaboration-caret';
import { Dropcursor, Gapcursor } from '@tiptap/extensions';
import { coreExtensions, Y_KEYS, type AuthorKind } from '@doc-canvas/core';
import { caretColors, caretElement, placeCaretLabels, type CaretOwner } from '@canvas/design';
import { Placeholder } from './placeholder';
import type { DocSession } from '../lib/session';
import { DEFAULT_COLOR, safeColor, type LocalUser } from '../lib/user';
import { DockKeys } from '../features/rail/dockKeys';
import { QuietFocus } from './focus';
import { StayPut } from './stayPut';

interface CaretUser {
  name?: string;
  color?: string;
  kind?: AuthorKind;
}

/** The person's own colour, or none (the accent) when it is the default. Claude is always clay. */
function owner(user: CaretUser): Omit<CaretOwner, 'name'> {
  const kind = user.kind === 'claude' ? 'claude' : 'person';
  const color = safeColor(user.color);
  return { kind, color: kind === 'person' && color !== DEFAULT_COLOR ? color : undefined };
}

/** A remote caret: a thin bar in the author's colour with their name above it. */
export function renderCaret(user: CaretUser): HTMLElement {
  const caret = caretElement({ name: user.name ?? 'Someone', ...owner(user) });
  caret.dataset.kind = user.kind ?? 'person';
  return caret;
}

function renderSelection(user: CaretUser) {
  return {
    nodeName: 'span',
    class: 'dc-remote-selection',
    'data-kind': user.kind ?? 'person',
    style: `--caret-color: ${caretColors(owner(user)).color}`,
  };
}

/**
 * The carets of others. y-tiptap 3.3.3 looks up each step of a change in the document before the whole
 * change, and throws when a step lies past its end. That dropped what the slash menu does in the last
 * paragraph while suggesting. Such a change only moves the carets along.
 */
const Carets = CollaborationCaret.extend({
  addProseMirrorPlugins() {
    return (this.parent?.() ?? []).map((plugin: Plugin) => {
      const state = plugin.spec.state;
      if (plugin.spec.key !== yCursorPluginKey || !state) return plugin;
      return new Plugin({
        ...plugin.spec,
        state: {
          ...state,
          apply(tr, carets: DecorationSet, before, after) {
            try {
              return state.apply.call(plugin, tr, carets, before, after);
            } catch (error) {
              if (error instanceof RangeError) return carets.map(tr.mapping, tr.doc);
              throw error;
            }
          },
        },
      });
    });
  },
});

/** Keeps the names on carets off the words, as those come in. */
const CaretLabels = Extension.create({
  name: 'dcCaretLabels',
  addProseMirrorPlugins: () => [
    new Plugin({
      view: (view) => ({ update: () => placeCaretLabels(view.dom) }),
    }),
  ],
});

/**
 * Refuses what the person changes before the document has come, also from the command menu: it would
 * stand before the document.
 */
const waitForDocument = (session: DocSession) =>
  Extension.create({
    name: 'dcWaitForDocument',
    addProseMirrorPlugins: () => [
      new Plugin({
        filterTransaction: (tr) =>
          !tr.docChanged ||
          session.getSnapshot().synced ||
          !!tr.getMeta(ySyncPluginKey) ||
          !!tr.getMeta('appendedTransaction'),
      }),
    ],
  });

/**
 * The editor's extensions: the shared schema from core, bound to the live document, plus behaviour
 * that adds no schema (placeholder, drop cursor). Feature extensions are added by the caller.
 */
export function canvasExtensions(session: DocSession, user: LocalUser): AnyExtension[] {
  return [
    ...coreExtensions(),
    Collaboration.configure({ document: session.ydoc, field: Y_KEYS.FRAGMENT }),
    Carets.configure({
      provider: session.provider,
      user: { name: user.name, color: user.color, kind: 'person' },
      render: renderCaret,
      selectionRender: renderSelection,
    }),
    CaretLabels,
    waitForDocument(session),
    Placeholder,
    Dropcursor.configure({ color: 'var(--color-accent)', width: 2 }),
    Gapcursor,
    QuietFocus,
    StayPut,
    DockKeys,
    UndoSteps,
    SharedCopies,
    CursorPlace,
  ];
}

/**
 * Adds feature extensions to the base list. A feature extension named like a core one (a node
 * extended with a node view, keeping its name, attributes and content) takes its place, so the schema
 * keeps its order; the others are appended.
 */
export function withFeatures(base: AnyExtension[], features: AnyExtension[]): AnyExtension[] {
  const byName = new Map<string, AnyExtension>();
  for (const e of features) {
    // Two features with one name would silently drop one of them; fail loudly instead.
    if (byName.has(e.name)) throw new Error(`Two editor features are named "${e.name}"`);
    byName.set(e.name, e);
  }
  const out = base.map((e) => {
    const f = byName.get(e.name);
    if (!f) return e;
    byName.delete(e.name);
    return f;
  });
  return [...out, ...byName.values()];
}
