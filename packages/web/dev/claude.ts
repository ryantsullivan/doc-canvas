// Dev-only stand-ins for what Claude does through the studio's MCP tools, applied to the server's
// live Y.Doc so every open canvas sees them arrive. Loaded through Vite's SSR loader, like seed.ts.
import type * as Y from 'yjs';
import { Transform } from '@tiptap/pm/transform';
import type { Node } from '@tiptap/pm/model';
import { updateYFragment, yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import {
  CLAUDE,
  Y_KEYS,
  docSchema,
  newId,
  suggestReplace,
  type SuggestionMeta,
} from '@doc-canvas/core';

/** The first `[from, to)` of `needle` inside one text block, or null. */
export function findText(doc: Node, needle: string): [number, number] | null {
  let found: [number, number] | null = null;
  doc.descendants((node, pos) => {
    if (found) return false;
    if (!node.isTextblock) return true;
    let text = '';
    const at: number[] = [];
    node.forEach((child, offset) => {
      if (child.isText) {
        for (let i = 0; i < child.text!.length; i++) {
          text += child.text![i];
          at.push(pos + 1 + offset + i);
        }
      } else {
        text += '\uFFFC';
        at.push(pos + 1 + offset);
      }
    });
    const i = text.indexOf(needle);
    if (i >= 0 && needle) found = [at[i]!, at[i + needle.length - 1]! + 1];
    return false;
  });
  return found;
}

/** Applies a ProseMirror edit to a Y.Doc's content in one Yjs transaction. */
export function editDoc(ydoc: Y.Doc, edit: (tr: Transform) => void): void {
  const fragment = ydoc.getXmlFragment(Y_KEYS.FRAGMENT);
  const schema = docSchema();
  const doc = schema.nodeFromJSON(yXmlFragmentToProsemirrorJSON(fragment));
  const tr = new Transform(doc);
  edit(tr);
  if (!tr.docChanged) return;
  ydoc.transact(() => {
    updateYFragment(ydoc, fragment, tr.doc, { mapping: new Map(), isOMark: new Map() });
  });
}

/** Claude proposes replacing the first `find` with `replace`, as a suggestion with a reason. */
export function claudeSuggest(
  ydoc: Y.Doc,
  { find, replace, reason }: { find: string; replace: string; reason: string },
): SuggestionMeta {
  const meta: SuggestionMeta = {
    id: newId('s'),
    author: CLAUDE,
    reason,
    createdAt: new Date().toISOString(),
  };
  let hit = false;
  editDoc(ydoc, (tr) => {
    const range = findText(tr.doc, find);
    if (!range) return;
    hit = true;
    suggestReplace(tr, range[0], range[1], replace, meta);
  });
  if (!hit) throw new Error(`Text not found: ${find}`);
  ydoc.getMap(Y_KEYS.SUGGESTIONS).set(meta.id, meta);
  return meta;
}
