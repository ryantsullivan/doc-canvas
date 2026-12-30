import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import Suggestion, { exitSuggestion, type SuggestionProps } from '@tiptap/suggestion';
import { ROUTES, type DocSummary } from '@doc-canvas/core';
import { fuzzyFilter } from '../../workspace/fuzzy';
import { relativeDocPath } from '../paths';
import { openLink } from './openLink';

/** What the doc picker shows; the React picker subscribes to it. */
export interface PickerState {
  open: boolean;
  items: DocSummary[];
  active: number;
  loading: boolean;
  rect: DOMRect | null;
  choose: (doc: DocSummary) => void;
}

const closed: PickerState = {
  open: false,
  items: [],
  active: 0,
  loading: false,
  rect: null,
  choose: () => {},
};
let picker: PickerState = closed;
const listeners = new Set<() => void>();
function setPicker(next: Partial<PickerState>) {
  picker = { ...picker, ...next };
  for (const fn of listeners) fn();
}
export const pickerStore = {
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  get: () => picker,
  setActive: (i: number) => setPicker({ active: i }),
};

let cache: { at: number; docs: Promise<DocSummary[]> } | null = null;
function workspaceDocs(): Promise<DocSummary[]> {
  if (!cache || Date.now() - cache.at > 5000) {
    cache = {
      at: Date.now(),
      docs: fetch(ROUTES.workspace)
        .then((r) => (r.ok ? (r.json() as Promise<{ docs: DocSummary[] }>) : { docs: [] }))
        .then((w) => w.docs)
        .catch(() => []),
    };
  }
  return cache.docs;
}

const pickerKey = new PluginKey('dcDocPicker');

export interface DocLinkOptions {
  /** The open doc's repo path, so inserted links are relative to it. */
  path: string;
}

/**
 * `@` opens a picker of the workspace's docs; choosing one inserts an ordinary Markdown link to the
 * doc's relative path, with its title as the text. Mod-click on a link to a doc opens it here.
 */
export const DocLinks = Extension.create<DocLinkOptions>({
  name: 'dcDocLinks',
  addOptions: () => ({ path: '' }),
  addProseMirrorPlugins() {
    const { editor } = this;
    const from = this.options.path;
    return [
      Suggestion<DocSummary, DocSummary>({
        editor,
        pluginKey: pickerKey,
        char: '@',
        decorationClass: 'dc-doc-query',
        items: async ({ query }) => {
          const docs = (await workspaceDocs()).filter((d) => d.path !== from);
          return fuzzyFilter(docs, query).slice(0, 8);
        },
        command: ({ editor, range, props }) => {
          const href = relativeDocPath(from, props.path);
          editor
            .chain()
            .focus()
            .insertContentAt(range, [
              { type: 'text', text: props.title, marks: [{ type: 'link', attrs: { href } }] },
              { type: 'text', text: ' ' },
            ])
            .run();
        },
        render: () => {
          let props: SuggestionProps<DocSummary, DocSummary> | null = null;
          const sync = (p: SuggestionProps<DocSummary, DocSummary>) => {
            props = p;
            const keepActive = picker.open
              ? Math.min(picker.active, Math.max(0, p.items.length - 1))
              : 0;
            setPicker({
              open: true,
              items: p.items,
              loading: p.loading,
              active: keepActive,
              rect: p.clientRect?.() ?? null,
              choose: (doc) => p.command(doc),
            });
            const dom = p.editor.view.dom;
            dom.setAttribute('aria-controls', 'dc-doc-picker');
            dom.setAttribute('aria-autocomplete', 'list');
            const id = p.items[picker.active] ? `dc-doc-option-${picker.active}` : '';
            if (id) dom.setAttribute('aria-activedescendant', id);
            else dom.removeAttribute('aria-activedescendant');
          };
          return {
            onStart: (p) => {
              picker = { ...closed };
              sync(p);
            },
            onUpdate: (p) => sync(p),
            onKeyDown: ({ event, view }) => {
              const n = picker.items.length;
              if (event.key === 'Escape') {
                exitSuggestion(view, pickerKey);
                return true;
              }
              if (!n) return false;
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                const d = event.key === 'ArrowDown' ? 1 : -1;
                setPicker({ active: (picker.active + d + n) % n });
                if (props) sync(props);
                return true;
              }
              if (event.key === 'Enter' || event.key === 'Tab') {
                const doc = picker.items[picker.active];
                if (doc) picker.choose(doc);
                return true;
              }
              return false;
            },
            onExit: (p) => {
              const dom = p.editor.view.dom;
              dom.removeAttribute('aria-autocomplete');
              dom.removeAttribute('aria-controls');
              dom.removeAttribute('aria-activedescendant');
              props = null;
              setPicker({ ...closed });
            },
          };
        },
      }),
      new Plugin({
        key: new PluginKey('dcLinkOpen'),
        props: {
          handleClick: (_view, _pos, event) => {
            if (!(event.metaKey || event.ctrlKey) || event.button !== 0) return false;
            const a = (event.target as HTMLElement | null)?.closest?.('a[href]');
            const href = a?.getAttribute('href');
            return !!href && openLink(from, href);
          },
        },
      }),
    ];
  },
});
