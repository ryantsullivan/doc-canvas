import { Extension } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { diffHunks, type PMNode as DocJson } from '@doc-canvas/core';

/** One word, space or object of a line of text, and where it is. */
interface Token {
  text: string;
  from: number;
  to: number;
}

/**
 * What a version changed, shown in it: words and blocks that came in are marked, and those that went
 * stand struck through where they were. `before` is the version before it.
 */
export function changesSince(before: PMNode, now: PMNode): Decoration[] {
  const found: Decoration[] = [];
  compareBlocks(before, now, 0, found);
  return found;
}

/** `start` is where the first child of `now` begins. */
function compareBlocks(before: PMNode, now: PMNode, start: number, found: Decoration[]): void {
  const [olds, news] = [children(before), children(now)];
  const places: number[] = [];
  let at = start;
  for (const node of news) {
    places.push(at);
    at += node.nodeSize;
  }
  places.push(at);
  for (const h of diffHunks(olds.map(keyOf), news.map(keyOf))) {
    const gone = olds.slice(h.bStart, h.bEnd);
    /** After what is matched so far: what went stands before what came in its place. */
    let next = places[h.dStart]!;
    for (let i = h.dStart; i < h.dEnd; i++) {
      const [node, from] = [news[i]!, places[i]!];
      const was = gone.findIndex((old) => isVersionOf(old, node));
      if (was < 0) {
        found.push(Decoration.node(from, from + node.nodeSize, { class: 'dc-version-added' }));
        continue;
      }
      for (const old of gone.splice(0, was + 1).slice(0, -1)) removed(old, now, from, found);
      const old = olds[h.bEnd - gone.length - 1]!;
      next = places[i + 1]!;
      if (node.isTextblock) compareText(old, node, from + 1, found);
      else if (node.isAtom)
        found.push(Decoration.node(from, from + node.nodeSize, { class: 'dc-version-added' }));
      else compareBlocks(old, node, from + 1, found);
    }
    for (const old of gone) removed(old, now, next, found);
  }
}

const children = (node: PMNode): PMNode[] => {
  const out: PMNode[] = [];
  node.forEach((child) => void out.push(child));
  return out;
};

/** What a block says, without the ids that each reading gives its blocks. */
const keyOf = (node: PMNode): string =>
  JSON.stringify(node.toJSON(), (name, value: unknown) => (name === 'bid' ? undefined : value));

/** Whether a block is another one with some of its words changed, and not a new one. */
function isVersionOf(old: PMNode, node: PMNode): boolean {
  if (old.type !== node.type) return false;
  if (!node.isTextblock) return true;
  const words = (n: PMNode) => new Set(n.textContent.toLowerCase().match(/[\p{L}\p{N}]+/gu));
  const [a, b] = [words(old), words(node)];
  if (!a.size || !b.size) return a.size === b.size;
  const shared = [...a].filter((word) => b.has(word)).length;
  return shared / Math.min(a.size, b.size) >= 0.3;
}

function compareText(old: PMNode, node: PMNode, start: number, found: Decoration[]): void {
  const [a, b] = [tokens(old, 0), tokens(node, start)];
  const hunks = diffHunks(
    a.map((t) => t.text),
    b.map((t) => t.text),
  );
  // The same words in another format.
  if (!hunks.length)
    found.push(
      Decoration.node(start - 1, start - 1 + node.nodeSize, { class: 'dc-version-added' }),
    );
  for (const h of hunks) {
    const [first, last] = [b[h.dStart], b[h.dEnd - 1]];
    const at = first?.from ?? start + node.content.size;
    const gone = a
      .slice(h.bStart, h.bEnd)
      .map((t) => t.text)
      .join('');
    if (gone) found.push(Decoration.widget(at, () => struck('del', gone), { side: -1 }));
    if (h.dEnd > h.dStart)
      found.push(Decoration.inline(first!.from, last!.to, { nodeName: 'ins' }));
  }
}

function tokens(block: PMNode, start: number): Token[] {
  const out: Token[] = [];
  block.forEach((node, offset) => {
    const from = start + offset;
    if (!node.isText) {
      out.push({ text: node.textContent || ' ', from, to: from + node.nodeSize });
      return;
    }
    for (const m of node.text!.matchAll(/\s+|[^\s]+/g))
      out.push({ text: m[0], from: from + m.index, to: from + m.index + m[0].length });
  });
  return out;
}

/** What each kind of block is called where it has no words. */
const NAMES: Record<string, string> = {
  image: 'An image',
  diagram: 'A diagram',
  chart: 'A chart',
  embed: 'An embedded page',
  blockMath: 'A formula',
  horizontalRule: 'A dividing line',
};

function removed(old: PMNode, parent: PMNode, at: number, found: Decoration[]): void {
  const { name } = parent.type;
  // A table draws only its own rows and cells.
  if (name.startsWith('table')) return;
  const words = old.textBetween(0, old.content.size, '\n', ' ').trim();
  const text = words || NAMES[old.type.name];
  if (!text) return;
  const tag = /List$/.test(name) ? 'li' : 'div';
  found.push(
    Decoration.widget(
      at,
      () => {
        const line = document.createElement(tag);
        line.className = 'dc-version-removed';
        line.append(struck('del', text));
        return line;
      },
      { side: -1 },
    ),
  );
}

function struck(tag: string, text: string): HTMLElement {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}

/** Shows what changed since `before`, a version of the same doc. */
export function versionChanges(before: DocJson | null) {
  return Extension.create({
    name: 'dcVersionChanges',
    addProseMirrorPlugins() {
      let shown: { doc: PMNode; set: DecorationSet } | null = null;
      return [
        new Plugin({
          props: {
            decorations({ doc, schema }) {
              if (!before) return null;
              if (shown?.doc !== doc)
                shown = {
                  doc,
                  set: DecorationSet.create(doc, changesSince(schema.nodeFromJSON(before), doc)),
                };
              return shown.set;
            },
          },
        }),
      ];
    },
  });
}
