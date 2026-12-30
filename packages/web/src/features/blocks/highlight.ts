import type { createLowlight } from 'lowlight';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as PMNode } from '@tiptap/pm/model';
import { fenceLanguage, findLanguage } from './languages';
import { allOf } from '../../lib/inDoc';

type Lowlight = ReturnType<typeof createLowlight>;

/**
 * The grammars are a large part of the canvas's code, so they load the first time a doc has a
 * code block with a language; until then code shows unhighlighted. This keeps opening a doc fast.
 */
let lowlight: Lowlight | null = null;
let loading: Promise<Lowlight> | null = null;

export function loadHighlighter(): Promise<Lowlight> {
  loading ??= import('lowlight').then(({ common, createLowlight: create }) => {
    lowlight = create(common);
    return lowlight;
  });
  return loading;
}

interface Token {
  from: number;
  to: number;
  className: string;
}

interface HastNode {
  type: string;
  value?: string;
  properties?: { className?: string[] | string };
  children?: HastNode[];
}

/** The lowlight grammar for a fence language, or null when it has none. */
export function grammarFor(info: unknown): string | null {
  const name = fenceLanguage(info);
  if (!name) return null;
  const id = findLanguage(name)?.id ?? name.toLowerCase();
  if (id === 'plaintext' || !lowlight) return null;
  return lowlight.registered(id) ? id : null;
}

/** Highlight spans for a piece of code, as offsets into the text. */
export function highlightTokens(code: string, grammar: string): Token[] {
  const out: Token[] = [];
  let pos = 0;
  const walk = (nodes: HastNode[], classes: string[]) => {
    for (const n of nodes) {
      if (n.type === 'text') {
        const len = n.value?.length ?? 0;
        if (len && classes.length)
          out.push({ from: pos, to: pos + len, className: classes.join(' ') });
        pos += len;
      } else if (n.type === 'element') {
        const cls = n.properties?.className;
        walk(n.children ?? [], cls ? [...classes, ...(Array.isArray(cls) ? cls : [cls])] : classes);
      }
    }
  };
  if (!lowlight) return out;
  try {
    walk(lowlight.highlight(grammar, code).children as HastNode[], []);
  } catch {
    return [];
  }
  return out;
}

// Nodes are immutable and shared between versions of the doc, so an unchanged block is not re-read.
const cache = new WeakMap<PMNode, Token[]>();

function tokensOf(node: PMNode): Token[] {
  let t = cache.get(node);
  if (!t) {
    const grammar = grammarFor(node.attrs.language);
    t = grammar ? highlightTokens(node.textContent, grammar) : [];
    // Before the grammars load nothing is known yet, so nothing is kept.
    if (lowlight) cache.set(node, t);
  }
  return t;
}

/** Whether the doc has a code block that names a language, so the grammars are worth loading. */
function wantsHighlight(doc: PMNode, typeName: 'codeBlock'): boolean {
  return allOf(doc, typeName).some(({ node }) => fenceLanguage(node.attrs.language));
}

function decorate(doc: PMNode, typeName: 'codeBlock'): DecorationSet {
  const decos = allOf(doc, typeName).flatMap(({ node, pos }) =>
    tokensOf(node).map((t) =>
      Decoration.inline(pos + 1 + t.from, pos + 1 + t.to, { class: t.className }),
    ),
  );
  return DecorationSet.create(doc, decos);
}

export const highlightKey = new PluginKey<DecorationSet>('dcCodeHighlight');

/** Syntax highlighting for code blocks as decorations, so the document itself is unchanged. */
export function highlightPlugin(typeName: 'codeBlock' = 'codeBlock'): Plugin<DecorationSet> {
  return new Plugin<DecorationSet>({
    key: highlightKey,
    state: {
      init: (_, { doc }) => decorate(doc, typeName),
      apply: (tr, set) =>
        tr.docChanged || tr.getMeta(highlightKey) === 'loaded' ? decorate(tr.doc, typeName) : set,
    },
    view(view) {
      const check = () => {
        if (lowlight || !wantsHighlight(view.state.doc, typeName)) return;
        void loadHighlighter().then(() => {
          if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(highlightKey, 'loaded'));
        });
      };
      check();
      return { update: check };
    },
    props: {
      decorations: (state) => highlightKey.getState(state),
    },
  });
}
