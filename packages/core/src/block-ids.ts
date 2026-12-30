import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state';
import type { Node } from '@tiptap/pm/model';
import type { Transform } from '@tiptap/pm/transform';

/**
 * Every block carries a short `bid` attribute so tools can address it ("replace block b3k9…"). Ids
 * live in the shared Yjs document for the session; they are not written into the Markdown.
 */
export const BLOCK_ID_TYPES = [
  'paragraph',
  'heading',
  'blockquote',
  'callout',
  'codeBlock',
  'horizontalRule',
  'image',
  'bulletList',
  'orderedList',
  'taskList',
  'listItem',
  'taskItem',
  'table',
  'details',
  'blockMath',
  'footnoteDef',
  'diagram',
  'chart',
  'embed',
  'rawBlock',
] as const;

const TYPES = new Set<string>(BLOCK_ID_TYPES);

export function newBlockId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(5));
  return (
    'b' +
    Array.from(bytes, (b) => b.toString(36).padStart(2, '0'))
      .join('')
      .slice(0, 8)
  );
}

/** Give every block without an id (or with a duplicate) a fresh one. Returns whether anything changed. */
export function assignBlockIds(tr: Transform): boolean {
  const seen = new Set<string>();
  const fix: { pos: number; node: Node }[] = [];
  tr.doc.descendants((node, pos) => {
    if (!TYPES.has(node.type.name)) return true;
    const id = node.attrs.bid as string | null;
    if (!id || seen.has(id)) fix.push({ pos, node });
    else seen.add(id);
    return true;
  });
  for (const { pos, node } of fix) {
    let id = newBlockId();
    while (seen.has(id)) id = newBlockId();
    seen.add(id);
    tr.setNodeMarkup(pos, undefined, { ...node.attrs, bid: id });
  }
  return fix.length > 0;
}

/** Find a block by id. */
export function findBlock(doc: Node, bid: string): { node: Node; pos: number } | null {
  let hit: { node: Node; pos: number } | null = null;
  doc.descendants((node, pos) => {
    if (hit) return false;
    if (node.attrs.bid === bid) {
      hit = { node, pos };
      return false;
    }
    return true;
  });
  return hit;
}

const key = new PluginKey('doc-canvas-block-ids');

/**
 * Transaction meta that tells the canvas's suggestion tracking to leave a transaction as it is
 * (review actions, block naming). The canvas's tracking plugin reads this key.
 */
export const SKIP_TRACKING = 'dc-skip-tracking';

/**
 * The `bid` attribute, and in the editor a plugin that names new blocks. Transactions that come from
 * Yjs (remote changes) are skipped: the writer that created a block names it.
 */
export const BlockIds = Extension.create({
  name: 'blockIds',
  addGlobalAttributes: () => [
    {
      types: [...BLOCK_ID_TYPES],
      attributes: {
        bid: {
          default: null,
          keepOnSplit: false,
          // Never taken from HTML: a pasted copy of a block must not steal the original's id.
          parseHTML: () => null,
          renderHTML: (attrs: Record<string, unknown>) =>
            attrs.bid ? { 'data-bid': attrs.bid as string } : {},
        },
      },
    },
  ],
  addProseMirrorPlugins: () => [
    new Plugin({
      key,
      appendTransaction(trs: readonly Transaction[], _old, state) {
        if (!trs.some((tr) => tr.docChanged)) return null;
        if (trs.some((tr) => tr.getMeta('y-sync$'))) {
          return null;
        }
        const tr = state.tr;
        if (!assignBlockIds(tr)) return null;
        // Naming is bookkeeping, never a change a person proposes: suggesting mode leaves it alone.
        tr.setMeta(SKIP_TRACKING, true);
        // y-tiptap lets the last doc-changing transaction of a dispatch decide whether the whole
        // batch is undoable, so naming the blocks of a person's edit (Enter, paste, an insert) must
        // stay in history with it. Only a batch that is itself kept out (a load) keeps ids out.
        // A duplicate renamed in the same batch comes back on undo, until the next edit renames
        // it again; that is far better than an edit that cannot be undone.
        const forHistory = trs.some((t) => t.docChanged && t.getMeta('addToHistory') !== false);
        return forHistory ? tr : tr.setMeta('addToHistory', false);
      },
    }),
  ],
});
