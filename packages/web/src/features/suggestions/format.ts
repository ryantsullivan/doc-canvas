import type { Mark, Node, ResolvedPos } from '@tiptap/pm/model';
import { perDoc, rangeReader, suggestionRanges } from '@doc-canvas/core';
import { allOf } from '../../lib/inDoc';

const NAMES: Record<string, string> = {
  bold: 'bold',
  italic: 'italic',
  strike: 'strikethrough',
  code: 'code',
  highlight: 'highlighted',
};

/** What a suggestion adds, or takes out. */
interface Side {
  text: string;
  nodes: Node[];
  /** Where its first words are. */
  from: number | null;
  /** Pictures, charts and the like. */
  blocks: Node[];
}

/** What a suggestion that leaves the words as they are does to them, by its id; the rest are left out. */
export const formatChanges = perDoc((doc): ReadonlyMap<string, string> => {
  const side = (): Side => ({ text: '', nodes: [], from: null, blocks: [] });
  const byId = new Map<string, { insert: Side; delete: Side; whole: boolean }>();
  const read = rangeReader(doc);
  for (const r of suggestionRanges(doc)) {
    let s = byId.get(r.id);
    if (!s) byId.set(r.id, (s = { insert: side(), delete: side(), whole: true }));
    if (r.block) {
      s.whole = false;
      s[r.kind].blocks.push(doc.nodeAt(r.from)!);
      continue;
    }
    const at = s[r.kind];
    at.from ??= r.from;
    at.text += read.text(r.from, r.to, '');
    at.nodes.push(...read.inline(r.from, r.to));
  }
  const out = new Map<string, string>();
  const hasTables = allOf(doc, 'table').length > 1;
  for (const [id, s] of byId) {
    const isSame = s.whole && !!s.insert.text && s.insert.text === s.delete.text;
    const thing = attrChange(s.delete, s.insert);
    if (thing) out.set(id, thing);
    if (thing || s.delete.from === null || s.insert.from === null) continue;
    // To find what a place is in takes long in a long document, so only for what can need it.
    if (!isSame && !hasTables) continue;
    const [was, is] = [doc.resolve(s.delete.from), doc.resolve(s.insert.from)];
    const column = columnChange(was, is);
    if (column) out.set(id, column);
    if (column || !isSame) continue;
    const label =
      placeChange(was, is) ??
      blockChange(was.parent, is.parent) ??
      markChange(s.delete.nodes, s.insert.nodes) ??
      'Move it';
    if (label) out.set(id, label);
  }
  return out;
});

const THINGS: Record<string, string> = { image: 'picture', chart: 'chart', embed: 'embed' };

/** A picture or a chart that stays, with something about it that is another. */
function attrChange(was: Side, is: Side): string | null {
  const [a, b] = [was.blocks[0], is.blocks[0]];
  if (was.text || is.text || was.blocks.length !== 1 || is.blocks.length !== 1) return null;
  const thing = a!.type === b!.type && THINGS[a!.type.name];
  if (!thing) return null;
  const other = Object.keys(a!.attrs).filter(
    (name) =>
      !['bid', 'suggestion'].includes(name) &&
      JSON.stringify(a!.attrs[name]) !== JSON.stringify(b!.attrs[name]),
  );
  return other.join() === 'width' ? `Change the width of the ${thing}` : `Change the ${thing}`;
}

const above = ($pos: ResolvedPos, names: readonly string[]) => {
  for (let depth = $pos.depth; depth > 0; depth--)
    if (names.includes($pos.node(depth).type.name)) return $pos.node(depth);
  return null;
};

function columnChange(was: ResolvedPos, is: ResolvedPos): string | null {
  const [a, b] = [was, is].map(($pos) => above($pos, ['table']));
  if (!a || !b || a === b) return null;
  const cells = (table: Node) =>
    table.children.map((row) => row.children.map((c) => c.textContent));
  const [before, after] = [cells(a), cells(b)];
  const change = after[0]!.length - before[0]!.length;
  if (Math.abs(change) !== 1) return null;
  const [wide, narrow] = change > 0 ? [after, before] : [before, after];
  // Only when all that is left is the same: other changes are to be seen.
  const isRest = (column: number) =>
    JSON.stringify(wide.map((row) => row.filter((_, i) => i !== column))) ===
    JSON.stringify(narrow);
  if (!wide[0]!.some((_, column) => isRest(column))) return null;
  return change > 0 ? 'Add a column' : 'Remove a column';
}

const LISTS: Record<string, string> = {
  bulletList: 'a bulleted list',
  orderedList: 'a numbered list',
  taskList: 'a task list',
};
const AROUND: Record<string, string> = { blockquote: 'a quote', callout: 'a callout' };
const ITEMS = ['listItem', 'taskItem'];

/** The same words in another place: split off, joined, in a list or out of it. */
function placeChange(was: ResolvedPos, is: ResolvedPos): string | null {
  const count = ($pos: ResolvedPos, names: readonly string[]) =>
    Array.from({ length: $pos.depth }, (_, i) => $pos.node(i + 1).type.name).filter((name) =>
      names.includes(name),
    ).length;
  const lists = Object.keys(LISTS);
  const [from, to] = [above(was, lists), above(is, lists)];
  if (to && from?.type !== to.type) return `Make it ${LISTS[to.type.name]}`;
  if (from && !to) return 'Take it out of the list';
  const deeper = count(is, lists) - count(was, lists);
  if (deeper) return deeper > 0 ? 'Indent it' : 'Move it out a level';
  const [box, checked] = [was, is].map(($pos) => above($pos, ['taskItem'])?.attrs.checked === true);
  for (const [name, what] of Object.entries(AROUND)) {
    const [a, b] = [above(was, [name]), above(is, [name])];
    if (b && !a) return `Make it ${what}`;
    if (a && !b) return `Take it out of the ${what.slice(2)}`;
    if (a && a.attrs.kind !== b!.attrs.kind) return `Make it a callout: ${b!.attrs.kind}`;
  }
  if (was.parentOffset > 0 && is.parentOffset === 0 && is.pos > was.pos)
    return above(is, ITEMS) ? 'Start a new item here' : 'Start a new paragraph here';
  if (was.parentOffset === 0 && is.parentOffset > 0 && is.pos < was.pos)
    return 'Join it to the text before';
  if (box !== checked) return checked ? 'Check it off' : 'Uncheck it';
  return null;
}

function blockChange(was: Node, is: Node): string | null {
  if (was.type === is.type && was.attrs.level === is.attrs.level) return null;
  return is.type.name === 'heading' ? `Make it a heading ${is.attrs.level}` : 'Make it plain text';
}

function markChange(was: Node[], is: Node[]): string | null {
  const of = (nodes: Node[]) => {
    const found = new Map<string, Mark>();
    for (const n of nodes) for (const m of n.marks) found.set(m.type.name, m);
    return found;
  };
  const before = of(was);
  const after = of(is);
  const parts: string[] = [];
  for (const [name, word] of Object.entries(NAMES)) {
    if (after.has(name) && !before.has(name)) parts.push(`Make it ${word}`);
    else if (before.has(name) && !after.has(name)) parts.push(`Make it not ${word}`);
  }
  const [from, to] = [before.get('link'), after.get('link')];
  if (to && !from) parts.push(`Link it to ${String(to.attrs.href)}`);
  else if (from && !to) parts.push('Remove the link');
  else if (from && to && from.attrs.href !== to.attrs.href)
    parts.push(`Change the link to ${String(to.attrs.href)}`);
  return parts.join('. ') || null;
}
