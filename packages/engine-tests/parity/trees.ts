/** The shared tree of a document: what is read from it, and what changing it leaves of it. */
import { docSchema, type PMNode } from '@doc-canvas/core';
import {
  prosemirrorJSONToYXmlFragment,
  updateYFragment,
  yXmlFragmentToProseMirrorRootNode,
} from '@tiptap/y-tiptap';
import { isDeepStrictEqual } from 'node:util';
import * as Y from 'yjs';
import { edited, type Random, upTo } from './generate.js';

export interface Tree {
  /** How it starts, as a Yjs update. */
  start: number[];
  steps: { doc: PMNode; is_undoable: boolean }[];
  /** What someone else did meanwhile. */
  other: number[];
}

/** Ours, between those of the other writers. */
const CLIENT = 5;

const schema = docSchema();
const rootOf = (doc: Y.Doc) => doc.getXmlFragment('content');

function read(doc: Y.Doc) {
  const { clientID } = doc;
  // Reading moves a text that this client made into the one before it, and undoing something then
  // gives it back a second time. The Rust version leaves both, as is done with the texts of others.
  doc.clientID = 0;
  const json = yXmlFragmentToProseMirrorRootNode(rootOf(doc), schema).toJSON() as PMNode;
  doc.clientID = clientID;
  return inOrder(json);
}

/** Marks of one kind on the same text have no order in the Rust version. */
function inOrder(node: PMNode): PMNode {
  const key = (mark: unknown) => JSON.stringify(mark);
  return {
    ...node,
    ...(node.marks && { marks: node.marks.toSorted((a, b) => (key(a) < key(b) ? -1 : 1)) }),
    ...(node.content && { content: node.content.map(inOrder) }),
  };
}

/**
 * Only the text and the blocks. The two versions of Yjs tidy formats at other times: where two writers
 * gave marks to the same text, taking back what one of them did can take a mark of the other, or not.
 */
function withoutMarks(node: PMNode): PMNode {
  const { marks: _, content, ...rest } = node;
  const joined: PMNode[] = [];
  for (const child of content?.map(withoutMarks) ?? []) {
    const last = joined.at(-1);
    if (last?.type === 'text' && child.type === 'text')
      joined[joined.length - 1] = { ...last, text: last.text! + child.text! };
    else joined.push(child);
  }
  return { ...rest, ...(content && { content: joined }) };
}

/** With the letters of each text in some fixed order. */
const inAnyOrder = (node: PMNode): PMNode => ({
  ...node,
  ...(node.text && { text: [...node.text].sort().join('') }),
  ...(node.content && { content: node.content.map(inAnyOrder) }),
});

/** The documents after each step, and then after each time that something was undone. */
function compared(docs: PMNode[], { steps, other }: Tree): PMNode[] {
  let undone = docs.slice(steps.length + 1);
  // What two writers put in the same place has an order of its own in each version.
  if (steps.some((step) => !step.is_undoable)) undone = undone.map(inAnyOrder);
  const shown =
    other.length > EMPTY ? undone.map(withoutMarks).map(withoutObjects).map(inAnyOrder) : undone;
  // Taking back only formats that hold no text is a step in one version and not in the other.
  const changed = shown.filter((doc, i) => i === 0 || !isDeepStrictEqual(doc, shown[i - 1]));
  return [...docs.slice(0, steps.length + 1), ...changed];
}

/** How many bytes an update has that changes nothing. */
const EMPTY = 2;

function docFrom(update: Uint8Array, client: number) {
  const doc = new Y.Doc();
  doc.clientID = client;
  Y.applyUpdate(doc, update);
  return doc;
}

function write(doc: Y.Doc, json: PMNode, origin?: string) {
  const node = schema.nodeFromJSON(json);
  const meta = { mapping: new Map(), isOMark: new Map() };
  doc.transact(() => updateYFragment(doc, rootOf(doc), node, meta), origin);
}

/** What is left of what others wrote: `client:clock` of every letter and element. */
function kept(update: Uint8Array): string[] {
  const doc = docFrom(update, 1);
  const found: string[] = [];
  const visit = (type: Y.XmlFragment | Y.XmlText) => {
    for (let item = type._start; item; item = item.right) {
      if (item.deleted || !item.countable) continue;
      if (item.id.client !== CLIENT)
        for (let i = 0; i < item.length; i++) found.push(`${item.id.client}:${item.id.clock + i}`);
      if (item.content instanceof Y.ContentType) visit(item.content.type as Y.XmlFragment);
    }
  };
  visit(rootOf(doc));
  return found;
}

export function answerTree(request: Tree) {
  const { start, steps, other } = request;
  const doc = docFrom(Uint8Array.from(start), CLIENT);
  const undo = new Y.UndoManager(rootOf(doc), {
    trackedOrigins: new Set(['claude']),
    captureTimeout: 0,
  });
  const docs = [read(doc)];
  for (const { doc: next, is_undoable } of steps) {
    write(doc, next, is_undoable ? 'claude' : 'person');
    docs.push(read(doc));
  }
  const written = Y.encodeStateAsUpdate(doc);
  Y.applyUpdate(doc, Uint8Array.from(other));
  docs.push(read(doc));
  while (undo.undo()) docs.push(read(doc));
  return {
    docs: compared(docs, request),
    kept: kept(written),
    written: docs[steps.length],
  };
}

/** The answer of the Rust version, whose tree is read here as a page would. */
export function readTree(answer: unknown, request: Tree): unknown {
  if (!answer || typeof answer !== 'object' || !('written' in answer)) return answer;
  const { docs, written } = answer as { docs: PMNode[]; written: number[] };
  const update = Uint8Array.from(written);
  return {
    docs: compared(docs.map(inOrder), request),
    kept: kept(update),
    written: read(docFrom(update, 1)),
  };
}

/** Another comment on some of the text. */
function commented(r: Random, node: PMNode): PMNode {
  if (node.type === 'text' && r() < 0.2)
    return { ...node, marks: [...(node.marks ?? []), { type: 'comment', attrs: { id: 'c2' } }] };
  return node.content
    ? { ...node, content: node.content.map((child) => commented(r, child)) }
    : node;
}

/** Whether the editor could have this document. */
function canHold(json: PMNode): boolean {
  try {
    schema.nodeFromJSON(json).check();
    return true;
  } catch {
    return false;
  }
}

/**
 * Without attributes that are objects: `y-tiptap` writes those again each time, over what others made
 * of them, and so undoes them too.
 */
const plainAttrs = (node: PMNode): PMNode => ({
  ...node,
  ...(node.attrs && {
    attrs: Object.fromEntries(
      Object.entries(node.attrs).filter(([, value]) => !value || typeof value !== 'object'),
    ),
  }),
  ...(node.content && { content: node.content.map(plainAttrs) }),
});

/** Also where the other writer took the object away: one version writes it again, and the other does not. */
const withoutObjects = (node: PMNode): PMNode => {
  const { suggestion: _, ...attrs } = plainAttrs(node).attrs ?? {};
  return {
    ...node,
    ...(node.attrs && { attrs }),
    ...(node.content && { content: node.content.map(withoutObjects) }),
  };
};

export function tree(r: Random, source: PMNode): Tree {
  const canUndo = r() < 0.6;
  const doc = canUndo ? plainAttrs(source) : source;
  /** The document after edits that the editor could make. */
  const next = (json: PMNode) => {
    const edit = commented(r, edited(r, json));
    const changed = canUndo ? plainAttrs(edit) : edit;
    return canHold(changed) ? changed : json;
  };
  const first = new Y.Doc();
  first.clientID = 3;
  prosemirrorJSONToYXmlFragment(schema, doc, rootOf(first));
  let json = doc;
  for (let n = upTo(r, 2); n > 0; n--) write(first, (json = next(json)));
  const start = Y.encodeStateAsUpdate(first);
  const steps: Tree['steps'] = [];
  let ours = json;
  for (let n = 1 + upTo(r, 2); n > 0; n--)
    steps.push({ doc: (ours = next(ours)), is_undoable: canUndo && r() < 0.8 });
  // Some writers come before us in the order of Yjs, and some after.
  const second = docFrom(start, r() < 0.5 ? 2 : 8);
  if (r() < 0.6) write(second, next(json));
  const other = Y.encodeStateAsUpdate(second, Y.encodeStateVector(first));
  return { start: [...start], steps, other: [...other] };
}
