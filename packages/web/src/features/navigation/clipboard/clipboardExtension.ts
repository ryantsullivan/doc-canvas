import { Extension, type Editor } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { DOMSerializer, Fragment, Slice, type Node as PMNode, type Schema } from '@tiptap/pm/model';
import type { EditorView } from '@tiptap/pm/view';
import DOMPurify from 'dompurify';
import {
  parseMarkdown,
  serializeMarkdown,
  suggestionRanges,
  type PMNode as JSONNode,
} from '@doc-canvas/core';
import { plainText } from './plainText';
import { looksLikeMarkdown } from './markdown';
import { splitMerged } from './mergedCells';
import { stylesToTags } from './office';
import { withoutSuggestions } from './suggested';

/**
 * Pasted HTML goes through DOMPurify before Tiptap reads it: scripts, styles, frames, forms and
 * event handlers are dropped; semantic tags and the data attributes ProseMirror's own clipboard uses
 * are kept. Merged cells become cells of their own ({@link splitMerged}), and styles that carry meaning in other editors become tags first ({@link stylesToTags}).
 */
export function sanitizeHTML(html: string): string {
  return DOMPurify.sanitize(stylesToTags(splitMerged(html)), {
    FORBID_TAGS: [
      'script',
      'style',
      'iframe',
      'frame',
      'frameset',
      'object',
      'embed',
      'form',
      'input',
      'button',
      'select',
      'textarea',
      'link',
      'meta',
      'base',
      'svg',
      'math',
    ],
    FORBID_ATTR: ['style', 'srcset', 'formaction'],
    ALLOW_DATA_ATTR: true,
    // Which part of another file a block shows.
    ADD_ATTR: ['view'],
  });
}

/** Markdown for a range of the doc, or for the whole doc. */
export function markdownOf(editor: Editor, range?: { from: number; to: number }): string {
  const { doc } = editor.state;
  const node = range && range.from !== range.to ? doc.cut(range.from, range.to) : doc;
  return serializeMarkdown(node.toJSON() as JSONNode, { suggestions: 'original' });
}

function parseToSlice(schema: Schema, text: string): Slice | null {
  let doc: PMNode;
  try {
    doc = schema.nodeFromJSON(parseMarkdown(text).doc);
    doc.check();
  } catch {
    return null;
  }
  // One paragraph flows into the line the cursor is on; several blocks stay blocks.
  const para = doc.firstChild;
  if (doc.childCount === 1 && para?.type.name === 'paragraph') {
    // Markdown drops the spaces around a paragraph; inline they matter (" and `x`" after a word).
    const lead = /^[ \t]+/.exec(text)?.[0];
    const trail = /[ \t]+$/.exec(text)?.[0];
    let content = para.content;
    if (lead) content = Fragment.from(schema.text(lead)).append(content);
    if (trail) content = content.append(Fragment.from(schema.text(trail)));
    return Slice.maxOpen(Fragment.from(para.copy(content)));
  }
  return new Slice(doc.content, 0, 0);
}

/** On what was cut here with suggestions in it, so that a paste can find them again. */
const CUT = 'data-dc-cut';

/**
 * Text goes to the clipboard without its suggestions, since other programs and documents know nothing of
 * them. What was cut keeps them here, and has them again when it is pasted into the same document.
 */
class CleanSerializer extends DOMSerializer {
  /** Names the cut that is being written, if it is one. */
  cut: string | null = null;

  override serializeFragment(
    fragment: Fragment,
    options?: { document?: Document },
    target?: HTMLElement | DocumentFragment,
  ): HTMLElement | DocumentFragment {
    if (target) return super.serializeFragment(fragment, options, target);
    const out = super.serializeFragment(withoutSuggestions(fragment), options);
    const first = out.firstChild;
    if (this.cut && first) {
      const el = first instanceof Element ? first : document.createElement('span');
      if (el !== first) {
        first.replaceWith(el);
        el.append(first);
      }
      el.setAttribute(CUT, this.cut);
    }
    return out;
  }
}

function openSuggestions(doc: PMNode): Set<string> {
  return new Set(suggestionRanges(doc).map((r) => r.id));
}

export const Clipboard = Extension.create({
  name: 'dcClipboard',
  addProseMirrorPlugins() {
    const serializer = new CleanSerializer(
      DOMSerializer.nodesFromSchema(this.editor.schema),
      DOMSerializer.marksFromSchema(this.editor.schema),
    );
    let last: { id: string; view: EditorView; slice: Slice; suggestions: Set<string> } | null =
      null;
    let pasted: string | undefined;
    return [
      new Plugin({
        key: new PluginKey('dcClipboard'),
        props: {
          handleDOMEvents: {
            cut() {
              serializer.cut = crypto.randomUUID();
              return false;
            },
            copy() {
              serializer.cut = null;
              return false;
            },
            dragstart() {
              serializer.cut = null;
              return false;
            },
          },
          clipboardSerializer: serializer,
          transformPastedHTML: (html) => {
            pasted = new RegExp(`${CUT}="([\\w-]+)"`).exec(html)?.[1];
            return sanitizeHTML(html);
          },
          transformPasted: (slice, view, plain) => {
            const id = pasted;
            pasted = undefined;
            if (plain || !id || last?.id !== id || last.view !== view) return slice;
            // Words that a suggestion takes out stay in the page when they are cut, and it with them.
            const open = openSuggestions(view.state.doc);
            return [...last.suggestions].some((s) => open.has(s)) ? slice : last.slice;
          },
          handlePaste: (view, event) => {
            const data = event.clipboardData;
            if (!data || data.getData('text/html') || data.files.length) return false;
            const text = data.getData('text/plain');
            if (!looksLikeMarkdown(text)) return false;
            if (view.state.selection.$from.parent.type.spec.code) return false;
            const slice = parseToSlice(view.state.schema, text);
            if (!slice) return false;
            view.dispatch(
              view.state.tr
                .replaceSelection(slice)
                .scrollIntoView()
                .setMeta('paste', true)
                .setMeta('uiEvent', 'paste'),
            );
            return true;
          },
          clipboardTextSerializer: (slice, view) => {
            const { cut } = serializer;
            if (cut) {
              const suggestions = openSuggestions(
                view.state.schema.topNodeType.create(null, slice.content),
              );
              last = suggestions.size ? { id: cut, view, slice, suggestions } : null;
            }
            return plainText(withoutSuggestions(slice.content));
          },
        },
      }),
    ];
  },
});
