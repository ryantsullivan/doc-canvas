import { useEffect } from 'react';
import { pointOut, pointOutWords, takeFound } from '@canvas/design';
import { countHeadings, headingSlugs, writtenView } from '@doc-canvas/export/walk';
import type { PMNode } from '@doc-canvas/core';
import type { Editor } from '@tiptap/core';
import type { Node } from '@tiptap/pm/model';
import { useCurrentEditor } from '@tiptap/react';
import { domRange } from '../lib/domRange';
import { useConnection } from '../lib/useSession';

/**
 * Where the heading with an anchor such as `dates` is in the doc, or null when there is none. The
 * anchor is that of the file, which does not have what is only suggested.
 */
export function placeOfHeading(doc: Node, anchor: string): number | null {
  const wanted = headingSlugs(doc.toJSON() as PMNode, writtenView()).indexOf(anchor);
  if (!anchor || wanted < 0) return null;
  let seen = 0;
  let found: number | null = null;
  doc.descendants((node, pos) => {
    if (found !== null) return false;
    const here = node.childCount && node.type.name !== 'heading' ? 0 : countHeadings(node.toJSON());
    seen += here;
    if (seen > wanted) found = pos;
    return !here;
  });
  return found;
}

/** What can show another file, as the engine counts it (`is_part` in its `parts.rs`). */
const PARTS = new Set(['image', 'diagram', 'chart', 'embed']);

/** Where the block of an anchor such as `~2` is, the third that can show another file, or null. */
export function placeOfPart(doc: Node, anchor: string): number | null {
  let left = /^~\d+$/.test(anchor) ? Number(anchor.slice(1)) : -1;
  const { hiddenBlock, hiddenText } = writtenView();
  let found: number | null = null;
  doc.descendants((node, pos) => {
    if (found !== null || left < 0) return false;
    const json = node.toJSON() as PMNode;
    if (hiddenBlock?.(json)) return false;
    if (PARTS.has(node.type.name) && !(node.isInline && hiddenText?.(json)) && left-- === 0)
      found = pos;
    return found === null;
  });
  return found;
}

/**
 * Where the words of a search are, under the heading at `from` or in all of the doc for null: in the first
 * block that has them as they were typed, or else the most of them.
 */
export function placeOfWords(
  doc: Node,
  from: number | null,
  typed: string,
): { from: number; to: number } | null {
  const parts = typed.split(/\s+/).filter(Boolean);
  // As the search has it, a word is found where one starts. Some scripts put nothing between two.
  const looks = [parts.join(' '), ...new Set(parts)].map((word) => {
    const signs = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return [new RegExp(`(?<![\\p{L}\\p{N}])${signs}`, 'iu'), new RegExp(signs, 'iu')];
  });
  let best: { from: number; to: number } | null = null;
  let most = 0;
  let over = false;
  doc.descendants((node, pos) => {
    if (node.type.name === 'heading' && from !== null && pos > from) over = true;
    if (over || !node.isTextblock) return !over;
    if (from !== null && pos < from) return false;
    const text = node.textBetween(0, node.content.size, undefined, '\ufffc');
    const [whole, ...single] = looks.map(([starts, any]) => starts!.exec(text) ?? any!.exec(text));
    const hits = single.filter((hit) => hit !== null).sort((a, b) => a.index - b.index);
    const has = whole ? looks.length : hits.length;
    if (has <= most) return false;
    most = has;
    const { index, 0: word } = whole ?? hits[0]!;
    best = { from: pos + 1 + index, to: pos + 1 + index + word.length };
    return false;
  });
  return best;
}

/** Goes to some words, and marks them until the person goes on. */
function showWords(editor: Editor, { from, to }: { from: number; to: number }): void {
  if (!matchMedia('(pointer: coarse)').matches)
    editor.chain().setTextSelection(from).focus(undefined, { scrollIntoView: false }).run();
  const { view } = editor;
  const at = view.coordsAtPos(from);
  if (at.top < 140 || at.bottom > innerHeight - 120)
    scrollTo({ top: scrollY + at.top - innerHeight / 3, behavior: 'instant' });
  pointOutWords(domRange(view, from, to));
}

/** Shows the heading or block that the address asks for, or the words that a search found there. */
export function useAskedHeading(): void {
  const { editor } = useCurrentEditor();
  const { synced } = useConnection();
  useEffect(() => {
    if (!editor || !synced) return;
    const { at: anchor, words } = takeFound();
    const { doc } = editor.state;
    const part = anchor === null ? null : placeOfPart(doc, anchor);
    const pos = part ?? (anchor === null ? null : placeOfHeading(doc, anchor));
    const found = words && part === null ? placeOfWords(doc, pos, words) : null;
    if (found) return showWords(editor, found);
    if (pos === null) return;
    // On a touch screen the keys would come up over the section, as in `useReadyToWrite`.
    if (!matchMedia('(pointer: coarse)').matches)
      editor
        .chain()
        .command(({ commands }) =>
          part === null ? commands.setTextSelection(pos + 1) : commands.setNodeSelection(pos),
        )
        .focus(undefined, { scrollIntoView: false })
        .run();
    const dom = editor.view.nodeDOM(pos);
    if (!(dom instanceof HTMLElement)) return;
    pointOut(dom);
    if (part === null) return dom.scrollIntoView();
    // What it shows can come later and make it taller. It stays in the middle until the person goes on.
    const grown = new ResizeObserver(() => dom.scrollIntoView({ block: 'center' }));
    grown.observe(dom);
    const over = new AbortController();
    const stop = () => (grown.disconnect(), over.abort());
    for (const what of ['wheel', 'pointerdown', 'keydown'])
      addEventListener(what, stop, { signal: over.signal, capture: true, passive: true });
    const settled = setTimeout(stop, 5000);
    return () => (clearTimeout(settled), stop());
  }, [editor, synced]);
}
