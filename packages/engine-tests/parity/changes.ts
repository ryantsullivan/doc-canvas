/** Changes to a live document, one after the other: random ones, and what ProseMirror makes of them. */
import {
  acceptSuggestion,
  assignBlockIds,
  docSchema,
  listSuggestions,
  rejectSuggestion,
  settleAll,
  suggestDeleteRange,
  suggestInsertBlocks,
  suggestReplace,
  type PMNode,
  type SuggestionMeta,
} from '@doc-canvas/core';
import { Slice, type Node } from '@tiptap/pm/model';
import { Transform } from '@tiptap/pm/transform';
import { MARKS, pick, upTo, type Random } from './generate.js';

type Change =
  | {
      change: 'replace';
      from: number;
      to: number;
      slice: { content: unknown[]; openStart: number; openEnd: number };
    }
  | { change: 'attr'; at: number; name: string; value: unknown }
  | { change: 'addMark'; from: number; to: number; mark: (typeof MARKS)[number] }
  | { change: 'removeMark'; from: number; to: number; name: string }
  | { change: 'suggest'; from: number; to: number; nodes: unknown[]; by: SuggestionMeta }
  | { change: 'suggestBlocks'; at: number; nodes: unknown[]; by: SuggestionMeta }
  | { change: 'suggestDelete'; from: number; to: number; by: SuggestionMeta }
  | { change: 'settle'; id: string; accept: boolean }
  | { change: 'settleAll'; author: string | null; accept: boolean }
  | { change: 'blockIds' };

export interface Changes {
  doc: PMNode;
  changes: Change[];
  /** Pairs of positions in `doc` to read between. */
  parts: [number, number][];
}

const schema = docSchema();

function make(tr: Transform, change: Change) {
  switch (change.change) {
    case 'replace': {
      const { content, openStart, openEnd } = change.slice;
      const slice = Slice.fromJSON(schema, { content, openStart, openEnd });
      return tr.replace(change.from, change.to, slice);
    }
    case 'attr': {
      const node = tr.doc.nodeAt(change.at);
      if (!node) return tr;
      return tr.setNodeMarkup(change.at, undefined, { ...node.attrs, [change.name]: change.value });
    }
    case 'addMark':
      return tr.addMark(change.from, change.to, schema.markFromJSON(change.mark));
    case 'removeMark':
      return tr.removeMark(change.from, change.to, schema.marks[change.name]!);
    case 'suggest':
      return suggestReplace(tr, change.from, change.to, nodesOf(change.nodes), change.by);
    case 'suggestBlocks':
      return suggestInsertBlocks(tr, change.at, nodesOf(change.nodes), change.by);
    case 'suggestDelete':
      return suggestDeleteRange(tr, change.from, change.to, change.by);
    case 'settle':
      return (change.accept ? acceptSuggestion : rejectSuggestion)(tr, change.id);
    case 'settleAll':
      return settleAll(tr, change.accept ? 'accept' : 'reject', change.author ?? undefined);
    case 'blockIds':
      return assignBlockIds(tr);
  }
}

const nodesOf = (nodes: unknown[]) => nodes.map((node) => schema.nodeFromJSON(node));

/** New block ids are random: what counts is which blocks have one. */
function withKnownIds(json: PMNode, known: Set<unknown>): PMNode {
  const { attrs, content } = json;
  return {
    ...json,
    ...(attrs?.bid && !known.has(attrs.bid) ? { attrs: { ...attrs, bid: 'new' } } : {}),
    ...(content ? { content: content.map((child) => withKnownIds(child, known)) } : {}),
  };
}

function idsOf(doc: Node) {
  const ids = new Set<unknown>();
  doc.descendants((node) => void ids.add(node.attrs.bid));
  return ids;
}

function isValid(doc: Node) {
  try {
    doc.check();
    return true;
  } catch {
    return false;
  }
}

function part(doc: Node, from: number, to: number) {
  const { content, openStart, openEnd } = doc.slice(from, to);
  const [$from, $to] = [doc.resolve(from), doc.resolve(to)];
  const depths = Array.from({ length: $from.depth + 1 }, (_, depth) => depth);
  return {
    slice: [content.toJSON() ?? [], openStart, openEnd],
    text: doc.textBetween(from, to, '\n', '*'),
    around: depths.map((d) => [
      d ? $from.before(d) : 0,
      d ? $from.after(d) : doc.content.size,
      $from.index(d),
    ]),
    shared: $from.sharedDepth(to),
    sameParent: $from.sameParent($to),
  };
}

export function answerChanges({ doc: json, changes, parts }: Changes) {
  const doc = schema.nodeFromJSON(json);
  const tr = new Transform(doc);
  const docs: unknown[] = [];
  const ids = idsOf(doc);
  for (const change of changes) {
    try {
      const result = make(tr, change);
      const count = typeof result === 'number' ? result : null;
      docs.push([withKnownIds(tr.doc.toJSON() as PMNode, ids), isValid(tr.doc), count]);
    } catch {
      docs.push(null);
      break;
    }
  }
  const back = tr.mapping.invert();
  const ends = (size: number, map: { map(at: number, assoc: number): number }) =>
    Array.from({ length: size + 1 }, (_, at) => [map.map(at, -1), map.map(at, 1)]);
  return {
    valid: isValid(doc),
    parts: parts.map(([from, to]) => part(doc, from, to)),
    docs,
    forth: ends(doc.content.size, tr.mapping),
    back: ends(tr.doc.content.size, back),
    list: listSuggestions(tr.doc),
  };
}

/** A position, which is never in the middle of a character. */
function position(r: Random, doc: Node): number {
  let at = upTo(r, doc.content.size);
  if (r() < 0.4) {
    // Next to a node, or right in it.
    const starts: number[] = [0, doc.content.size];
    doc.descendants((node, start) => void starts.push(start, start + node.nodeSize));
    at = pick(r, starts);
  }
  const { parent, parentOffset } = doc.resolve(at);
  if (!parent.inlineContent) return at;
  const text = parent.textBetween(0, parent.content.size, '', '*');
  return /^[\udc00-\udfff]/.test(text.slice(parentOffset)) ? at + 1 : at;
}

function range(r: Random, doc: Node): [number, number] {
  const from = position(r, doc);
  if (r() < 0.3) return [from, from];
  // Mostly near each other, as changes are.
  for (let tries = 0; tries < 5; tries++) {
    const to = position(r, doc);
    if (Math.abs(to - from) < 40 || tries === 4) return from < to ? [from, to] : [to, from];
  }
  return [from, from];
}

const BY: SuggestionMeta[] = [
  { id: 's_a', author: { kind: 'claude', name: 'Claude' }, reason: 'Shorter', createdAt: '1' },
  { id: 's_b', author: { kind: 'claude', name: 'Claude' }, reason: '', createdAt: '2' },
  { id: 's_c', author: { kind: 'person', name: 'Ana' }, reason: 'Clearer', createdAt: '3' },
];

function randomChange(r: Random, doc: Node, other: Node): Change {
  const [from, to] = range(r, doc);
  const nodes: [number, Node][] = [];
  doc.descendants((node, at) => void (node.isText || nodes.push([at, node])));
  const empty = { content: [], openStart: 0, openEnd: 0 };
  const some = (source: Node) => {
    const { parent } = source.resolve(position(r, source));
    const start = upTo(r, parent.childCount);
    return parent.children
      .slice(start, start + 1 + upTo(r, 2))
      .map((node) => node.toJSON() as unknown);
  };
  const by = pick(r, BY);
  if (!nodes.some(([, node]) => node.attrs.bid) && r() < 0.3) return { change: 'blockIds' };
  if (r() < 0.6)
    return pick(r, [
      () => ({ change: 'suggest' as const, from, to, nodes: some(doc), by }),
      () => ({ change: 'suggest' as const, from, to, nodes: some(other), by }),
      () => ({ change: 'suggestBlocks' as const, at: from, nodes: some(other), by }),
      () => ({ change: 'suggestDelete' as const, from, to, by }),
      () => ({ change: 'suggestDelete' as const, from, to, by }),
      () => ({
        change: 'settle' as const,
        id: pick(r, ['s1', 's2', 's3', ...BY.map(({ id }) => id)]),
        accept: r() < 0.5,
      }),
      () => ({
        change: 'settleAll' as const,
        author: pick(r, [null, 'claude', 'Ana']),
        accept: r() < 0.5,
      }),
    ])();
  return pick(r, [
    () => ({ change: 'replace' as const, from, to, slice: empty }),
    () => {
      const source = r() < 0.5 ? doc : other;
      const { content, openStart, openEnd } = source.slice(...range(r, source));
      const slice = { content: (content.toJSON() ?? []) as unknown[], openStart, openEnd };
      return { change: 'replace' as const, from, to, slice };
    },
    () => {
      const slice = { ...empty, content: some(r() < 0.5 ? doc : other) };
      return { change: 'replace' as const, from, to, slice };
    },
    () => ({ change: 'addMark' as const, from, to, mark: pick(r, MARKS) }),
    () => ({ change: 'removeMark' as const, from, to, name: pick(r, MARKS).type }),
    () => {
      const [at, node] = nodes.length ? pick(r, nodes) : [0, doc];
      const name = pick(r, [
        ...Object.keys(node.attrs).filter((name) => !['colwidth', 'suggestion'].includes(name)),
        'bid',
      ]);
      return { change: 'attr' as const, at, name, value: pick(r, ['x', null, 'y']) };
    },
  ])();
}

/** With an id for each block, as documents that are open have. */
function named(doc: PMNode): PMNode {
  let count = 0;
  const name = (node: PMNode): PMNode => ({
    ...node,
    ...('bid' in (schema.nodes[node.type]!.spec.attrs ?? {})
      ? { attrs: { ...node.attrs, bid: `b${++count}` } }
      : {}),
    ...(node.content ? { content: node.content.map(name) } : {}),
  });
  return name(doc);
}

export function changes(r: Random, doc: PMNode, other: PMNode): Changes {
  if (r() < 0.7) doc = named(doc);
  const [start, source] = [schema.nodeFromJSON(doc), schema.nodeFromJSON(other)];
  const tr = new Transform(start);
  const made: Change[] = [];
  for (let n = 1 + upTo(r, 4); n > 0; n--) {
    const change = randomChange(r, tr.doc, source);
    made.push(change);
    try {
      make(tr, change);
    } catch {
      break;
    }
  }
  const parts = Array.from({ length: 3 }, () => range(r, start));
  return { doc, changes: made, parts };
}
