import * as Y from 'yjs';
import { updateYFragment, yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import {
  Y_KEYS,
  diffHunks,
  docSchema,
  lcs,
  type CommentThread,
  type PMNode,
} from '@doc-canvas/core';

/** How long a change can take from the page to the file. */
const SAVED_AFTER_MS = 3000;

/**
 * What the studio is sure to have saved of a document, however the connection ended: a copy that is a
 * few seconds behind, and the changes since, of which it may have saved some.
 */
export class SavedCopy {
  private readonly copy = new Y.Doc();
  /** What the studio sent first. It goes into the copy with the first change, not while the page opens. */
  private first: Uint8Array | null;
  private waiting: { at: number; update: Uint8Array }[] = [];
  /** Whether the studio saves nothing now, because the file is gone or not UTF-8. */
  private held = false;

  /** `source` is as the studio has just sent it. */
  constructor(private readonly source: Y.Doc) {
    this.first = Y.encodeStateAsUpdate(source);
    source.on('update', this.onUpdate);
  }

  private get ydoc(): Y.Doc {
    if (this.first) Y.applyUpdate(this.copy, this.first);
    this.first = null;
    return this.copy;
  }

  private onUpdate = (update: Uint8Array) => {
    const now = Date.now();
    this.waiting.push({ at: now, update });
    this.catchUp(now - SAVED_AFTER_MS);
  };

  /** The connection ended: what comes now is not saved. */
  pause(): void {
    this.source.off('update', this.onUpdate);
    this.catchUp(Date.now() - SAVED_AFTER_MS);
  }

  /** The studio has everything again, and saves it soon. */
  resume(): void {
    this.pause();
    this.waiting = [];
    this.source.on('update', this.onUpdate);
    this.onUpdate(Y.encodeStateAsUpdate(this.source, Y.encodeStateVector(this.ydoc)));
  }

  private catchUp(until: number): void {
    const wasHeld = this.held;
    const meta = this.source.getMap(Y_KEYS.META);
    this.held = meta.get('notUtf8') === true || meta.get('gone') === true;
    // What was held is saved from now on, not from when it was written.
    if (wasHeld && !this.held) for (const w of this.waiting) w.at = Date.now();
    if (wasHeld || this.held) return;
    const due = this.waiting.findIndex((w) => w.at > until);
    const ready = this.waiting.splice(0, due < 0 ? this.waiting.length : due);
    if (ready.length) Y.applyUpdate(this.ydoc, Y.mergeUpdates(ready.map((w) => w.update)));
  }

  /** The document as it was when the studio saved it last, judged by what `fresh` has of it. */
  before(fresh: Y.Doc): Y.Doc {
    const now = blocksOf(fresh).map(keyOf);
    const step = new Y.Doc();
    Y.applyUpdate(step, Y.encodeStateAsUpdate(this.ydoc));
    const distance = () => {
      const then = blocksOf(step).map(keyOf);
      return then.length + now.length - 2 * lcs(then, now).length;
    };
    let nearest = Y.encodeStateAsUpdate(step);
    let least = distance();
    for (const { update } of this.waiting) {
      if (!least) break;
      Y.applyUpdate(step, update);
      const d = distance();
      if (d < least) [least, nearest] = [d, Y.encodeStateAsUpdate(step)];
    }
    step.destroy();
    const base = new Y.Doc();
    Y.applyUpdate(base, nearest);
    return base;
  }

  destroy(): void {
    this.source.off('update', this.onUpdate);
    this.copy.destroy();
  }
}

/**
 * Brings what a person did in `mine` since `base` into `fresh`, the same document as another session
 * opened it. Two such copies share no history, so Yjs cannot merge them. Where the same blocks
 * changed in both, the person's come after the others: no words are lost.
 */
export function carryOver(base: Y.Doc, mine: Y.Doc, fresh: Y.Doc): void {
  bringOver(copyOf(base, null, true), copyOf(mine, null, true), fresh, 'all');
}

/** What a document has, apart from its history. */
export interface DocCopy {
  blocks: PMNode[];
  /** The entries of its maps, by the name of the map. */
  maps: Map<string, Map<string, unknown>>;
}

/** Blocks that are the same in `like` are shared with it. */
export function copyOf(ydoc: Y.Doc, like: DocCopy | null = null, withMeta = false): DocCopy {
  const known = new Map(like?.blocks.map((block) => [keyOf(block), block]));
  const names = [Y_KEYS.THREADS, Y_KEYS.SUGGESTIONS, ...(withMeta ? [Y_KEYS.META] : [])];
  return {
    blocks: blocksOf(ydoc).map((block) => known.get(keyOf(block)) ?? block),
    maps: new Map(names.map((name) => [name, new Map(ydoc.getMap(name).entries())])),
  };
}

/**
 * Makes the change from `base` to `mine` in `fresh`. Of blocks that were changed there too, `all`
 * keeps both, and `untouched` leaves them as they are.
 */
export function bringOver(
  base: DocCopy,
  mine: DocCopy,
  fresh: Y.Doc,
  which: 'all' | 'untouched',
): void {
  fresh.transact(() => {
    const now = blocksOf(fresh);
    const merged = mergeBlocks(base.blocks, mine.blocks, now, which);
    if (merged !== now) {
      const doc = docSchema().nodeFromJSON({ type: 'doc', content: merged });
      updateYFragment(fresh, fresh.getXmlFragment(Y_KEYS.FRAGMENT), doc, {
        mapping: new Map(),
        isOMark: new Map(),
      });
    }
    for (const [name, entries] of mine.maps)
      carryEntries(base.maps.get(name)!, entries, fresh.getMap(name));
  });
}

function blocksOf(ydoc: Y.Doc): PMNode[] {
  const json = yXmlFragmentToProsemirrorJSON(ydoc.getXmlFragment(Y_KEYS.FRAGMENT));
  // Through the schema, so that each has all of its attributes.
  return ((docSchema().nodeFromJSON(json).toJSON() as PMNode).content ?? []) as PMNode[];
}

/** What a block says, without the ids that each session gives its blocks. */
function keyOf(block: PMNode): string {
  return JSON.stringify(block, (name, value: unknown) => (name === 'bid' ? undefined : value));
}

/** Gives `fresh` itself when there is nothing to bring over. */
export function mergeBlocks(
  base: PMNode[],
  mine: PMNode[],
  fresh: PMNode[],
  which: 'all' | 'untouched' = 'all',
): PMNode[] {
  const [b, m, f] = [base, mine, fresh].map((blocks) => blocks.map(keyOf)) as [
    string[],
    string[],
    string[],
  ];
  const inFresh = new Map(lcs(b, f));
  const out = [...fresh];
  let changed = false;
  // From the end, so that the places before stay right.
  for (const h of diffHunks(b, m).reverse()) {
    let left = h.bStart - 1;
    while (left >= 0 && !inFresh.has(left)) left--;
    let right = h.bEnd;
    while (right < b.length && !inFresh.has(right)) right++;
    const from = left < 0 ? 0 : inFresh.get(left)! + 1;
    const to = right < b.length ? inFresh.get(right)! : f.length;
    const added = m.slice(h.dStart, h.dEnd);
    // The studio got it just before it ended.
    if (added.length && holds(f.slice(from, to), added)) continue;

    // One of the two only goes on where the other stops: that one has the words of both.
    const theirs = fresh.slice(from, to);
    if (which === 'all' && theirs.length && theirs.length <= added.length) {
      const both = theirs.map((block, i) => withBoth(block, mine[h.dStart + i]!));
      if (both.every((block) => block !== null)) {
        out.splice(from, theirs.length, ...both, ...mine.slice(h.dStart + both.length, h.dEnd));
        changed = true;
        continue;
      }
    }

    const old = b.slice(h.bStart, h.bEnd).map((_, i) => inFresh.get(h.bStart + i));
    const isUntouched = old.every((at, i) => at !== undefined && at === old[0]! + i);
    const blocks = mine.slice(h.dStart, h.dEnd);
    if (!isUntouched && (!blocks.length || which === 'untouched')) continue;
    if (old.length && isUntouched) out.splice(old[0]!, old.length, ...blocks);
    else out.splice(!old.length && left === h.bStart - 1 ? from : to, 0, ...blocks);
    changed = true;
  }
  return changed ? out : fresh;
}

/** The block that has all words of the other one, when only one place in it has more. */
function withBoth(theirs: PMNode, mine: PMNode): PMNode | null {
  if (theirs.type !== mine.type) return null;
  const [a, b] = [wordsOf(theirs), wordsOf(mine)];
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  let same = 0;
  while (same < short.length && short[same] === long[same]) same++;
  if (!same || !long.endsWith(short.slice(same))) return null;
  return long === b ? mine : theirs;
}

/** All that is in a block, without how the words look. */
function wordsOf(node: PMNode): string {
  if (node.text !== undefined) return node.text;
  if (!node.content) return `\n${node.type} ${JSON.stringify(node.attrs ?? null)}`;
  return `\n${node.content.map(wordsOf).join('')}`;
}

function holds(list: string[], part: string[]): boolean {
  return list.some((_, at) => part.every((item, i) => list[at + i] === item));
}

function carryEntries(
  base: Map<string, unknown>,
  mine: Map<string, unknown>,
  fresh: Y.Map<unknown>,
): void {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  for (const key of new Set([...base.keys(), ...mine.keys()])) {
    // About the file as the other session found it.
    if (['notUtf8', 'gone', 'restored'].includes(key)) continue;
    const [was, now, theirs] = [base.get(key), mine.get(key), fresh.get(key)];
    if (same(was, now) || same(now, theirs)) continue;
    if (now === undefined) {
      if (same(was, theirs)) fresh.delete(key);
    } else if (isThread(now) && isThread(theirs)) fresh.set(key, bothThreads(now, theirs));
    else if (theirs === undefined || same(was, theirs)) fresh.set(key, now);
  }
}

function isThread(value: unknown): value is CommentThread {
  return Array.isArray((value as CommentThread | undefined)?.comments);
}

/** The person's thread, with the comments that came in the meantime. */
function bothThreads(mine: CommentThread, theirs: CommentThread): CommentThread {
  const known = new Set(mine.comments.map((c) => c.id));
  const comments = [...mine.comments, ...theirs.comments.filter((c) => !known.has(c.id))];
  comments.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return { ...mine, comments };
}
