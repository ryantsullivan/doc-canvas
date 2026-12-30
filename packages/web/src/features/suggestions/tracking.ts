import { Plugin, PluginKey, TextSelection, Transaction, type Selection } from '@tiptap/pm/state';
import {
  AddMarkStep,
  Mapping,
  RemoveMarkStep,
  ReplaceAroundStep,
  ReplaceStep,
  Transform,
  type Step,
  type StepMap,
} from '@tiptap/pm/transform';
import type { EditorView } from '@tiptap/pm/view';
import { Fragment, type Mark, type Node, type Slice } from '@tiptap/pm/model';
import { fixTablesKey } from '@tiptap/pm/tables';
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import { structureOf, suggestStructure } from './structure';
import {
  BLOCK_SUGGESTION_TYPES,
  SKIP_TRACKING,
  newId,
  suggestDeleteRange,
  suggestInsertBlocks,
  suggestReplace,
  suggestionRanges,
  type BlockSuggestionAttr,
  type SuggestionMeta,
} from '@doc-canvas/core';

/**
 * Transactions with this meta are never turned into suggestions (accept, reject, navigation, block
 * naming). Defined in core, whose block-id plugin sets it too.
 */
export { SKIP_TRACKING };

export const trackingKey = new PluginKey('dc-suggesting');

/**
 * Meta on an empty transaction that tracks the edits held back while an input method was composing.
 * The plugin dispatches it itself once the composition ends.
 */
export const FLUSH_COMPOSITION = 'dc-flush-composition';

export interface TrackingOptions {
  /** Whether the person's edits become suggestions right now. */
  isSuggesting: () => boolean;
  /** The person's name, stored as the author of their suggestions. */
  authorName: () => string;
  /** Called after a transaction that created new suggestions, with their metadata. */
  onCreate?: (metas: SuggestionMeta[]) => void;
}

const INS = 'suggestionInsert';
const DEL = 'suggestionDelete';
const blockTypes = new Set<string>(BLOCK_SUGGESTION_TYPES);

/**
 * Suggesting mode. After each local edit, the edit is undone in an appended transaction and
 * replayed through core's `suggestReplace` / `suggestDeleteRange`, so typed, pasted and deleted text
 * become tracked changes by the person. Formatting is tracked too, as the same words in their new
 * look beside the old ones, and so is making a paragraph a heading or back. A change to the blocks
 * themselves (a split, a list, a table's columns, a checked box) is proposed beside what was there: see
 * `structure.ts`. Only a blank block applies at once. Code is proposed a block at a time.
 */
export function trackingPlugin(options: TrackingOptions): Plugin {
  let pending: SuggestionMeta[] = [];
  const hold = new Hold();
  let editorView: EditorView | null = null;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  // ProseMirror reads the last of a composition up to 20 ms after compositionend; flush after that,
  // and only once the input method is quiet.
  const scheduleFlush = (view: EditorView) => {
    clearTimeout(flushTimer);
    flushTimer = setTimeout(() => {
      if (view.isDestroyed || !hold.size || view.composing) return;
      view.dispatch(view.state.tr.setMeta(FLUSH_COMPOSITION, true));
    }, FLUSH_DELAY_MS);
  };

  return new Plugin({
    key: trackingKey,
    appendTransaction(transactions, oldState, newState) {
      if (!options.isSuggesting()) {
        hold.clear();
        return null;
      }
      const composing = !!editorView?.composing;
      const changed = transactions.filter((t) => t.docChanged);
      if (changed.some(skip) && changed.some((t) => !skip(t) && !isComposition(t))) {
        // A local edit mixed with someone else's or a review action: left as it is, as before.
        hold.clear();
        return null;
      }
      let local: Transaction[] = [];
      for (const t of changed) {
        if (skip(t)) {
          // Someone else's edit, or a review action, lands on top of held composition edits.
          if (hold.size) hold.rebase(t);
        } else if (isComposition(t) || composing) {
          // Never rewrite text an input method is still composing.
          if (!hold.size) hold.selection = oldState.selection;
          for (const l of local) hold.add(l);
          local = [];
          hold.add(t);
        } else {
          local.push(t);
        }
      }
      if (composing) return null;
      const flush = transactions.some((t) => t.getMeta(FLUSH_COMPOSITION));
      if (!local.length && !(flush && hold.size)) return null;

      const selection = hold.size ? hold.selection! : oldState.selection;
      const all = hold.size ? [hold.netChange(), ...local] : local;
      hold.clear();
      // A flush on its own comes after the person may have clicked elsewhere: keep their cursor.
      const keep = local.length ? undefined : newState.selection;
      const result = track(all, selection, newState.tr, options.authorName(), keep);
      if (!result) return null;
      pending.push(...result.created);
      // What is typed next goes on as plain words after `**bold**`, for one.
      if (local.length && newState.storedMarks) result.tr.setStoredMarks(newState.storedMarks);
      return result.tr;
    },
    props: {
      handleDOMEvents: {
        compositionend(view) {
          if (hold.size) scheduleFlush(view);
          return false;
        },
      },
    },
    view: (view) => {
      editorView = view;
      return {
        update(v) {
          if (hold.size && !v.composing) scheduleFlush(v);
          if (!pending.length) return;
          const live = new Set(suggestionRanges(v.state.doc).map((r) => r.id));
          const created = pending.filter((m) => live.has(m.id));
          pending = [];
          if (created.length) options.onCreate?.(created);
        },
        destroy() {
          clearTimeout(flushTimer);
          editorView = null;
        },
      };
    },
  });
}

/** How long after an input method's last event its held edits are tracked. */
const FLUSH_DELAY_MS = 50;

function isComposition(tr: Transaction): boolean {
  return tr.getMeta('composition') !== undefined;
}

type Sel = { from: number; to: number; empty: boolean };

/**
 * Edits made while an input method (CJK, Android keyboards, dead keys) composes. They apply as
 * typed, since rewriting them mid-composition would break it, and are tracked together once it
 * ends. Edits by others in the meantime are rebased under them.
 */
class Hold {
  private before: Node | null = null;
  private after: Node | null = null;
  private maps: StepMap[] = [];
  /** The selection before the first held edit, in `before`. */
  selection: Sel | null = null;

  get size(): number {
    return this.before ? 1 : 0;
  }

  clear(): void {
    this.before = this.after = this.selection = null;
    this.maps = [];
  }

  add(tr: Transaction): void {
    if (!this.before) this.before = tr.before;
    else if (!tr.before.eq(this.after!)) return this.clear();
    this.maps.push(...(tr.mapping.maps as StepMap[]));
    this.after = tr.doc;
  }

  /**
   * Puts an edit that landed on top of the held ones underneath them instead, so the held edits
   * still describe the latest document. Drops them if the two cannot be untangled.
   */
  rebase(tr: Transaction): void {
    if (!this.before || !tr.before.eq(this.after!)) return this.clear();
    const net = this.netChange();
    const step = net.steps[0];
    if (!step) return this.clear();
    const undo = step.invert(this.before).map(tr.mapping);
    const t = new Transform(tr.doc);
    if (!undo || t.maybeStep(undo).failed) return this.clear();
    const sel = this.selection!;
    const toNew = new Mapping([step.getMap(), ...(tr.mapping.maps as StepMap[]), undo.getMap()]);
    this.selection = {
      from: toNew.map(sel.from, -1),
      to: toNew.map(sel.to, 1),
      empty: sel.empty,
    };
    if (this.selection.to < this.selection.from) this.selection.to = this.selection.from;
    this.selection.empty = this.selection.from === this.selection.to;
    const redo = undo.invert(tr.doc);
    this.before = t.doc;
    this.after = tr.doc;
    this.maps = [redo.getMap()];
  }

  /**
   * The held edits as one step from the document before them to the one after. An input method
   * rewrites its text many times over; only the net change is the person's edit.
   */
  netChange(): Steps {
    const before = this.before!;
    const after = this.after!;
    const selection = this.selection!;
    const t = new Transform(before);
    // Prefer the range the composition started on: a plain diff cannot tell " 日本" typed before
    // " gamma" from "日本 " typed after its space.
    const maps = new Mapping(this.maps);
    const range = { from: selection.from, toA: selection.to, toB: maps.map(selection.to, 1) };
    const same = (a: number, b: number, c: number, d: number) =>
      before.slice(a, b).content.eq(after.slice(c, d).content);
    if (
      range.toB >= range.from &&
      range.toB <= after.content.size &&
      range.toA <= before.content.size &&
      same(0, range.from, 0, range.from) &&
      same(range.toA, before.content.size, range.toB, after.content.size)
    ) {
      t.replace(range.from, range.toA, after.slice(range.from, range.toB));
      return t;
    }
    const start = before.content.findDiffStart(after.content);
    if (start == null) return t;
    let end = before.content.findDiffEnd(after.content)!;
    const overlap = start - Math.min(end.a, end.b);
    if (overlap > 0) end = { a: end.a + overlap, b: end.b + overlap };
    t.replace(start, end.a, after.slice(start, end.b));
    return t;
  }
}

type Steps = Pick<Transform, 'steps' | 'docs'>;

function skip(tr: Transaction): boolean {
  return (
    tr.getMeta(ySyncPluginKey) !== undefined ||
    !!tr.getMeta(SKIP_TRACKING) ||
    tr.getMeta('addToHistory') === false
  );
}

interface Tracked {
  tr: Transaction;
  created: SuggestionMeta[];
}

/** Exported for unit tests: rewrites the steps of `trs` as suggestions on `tr` (at the new state). */
export function track(
  trs: readonly Steps[],
  oldSelection: { from: number; to: number; empty: boolean },
  tr: Transaction,
  author: string,
  keep?: Selection,
): Tracked | null {
  const steps: Step[] = [];
  const docs: Node[] = [];
  /** Steps that only repair a table after the others. What they repair does not happen here. */
  const repairs = new Set<Step>();
  for (const t of trs) {
    const isRepair = t instanceof Transaction && t.getMeta(fixTablesKey);
    t.steps.forEach((s, i) => {
      steps.push(s);
      docs.push(t.docs[i]!);
      if (isRepair) repairs.add(s);
    });
  }
  const code = steps.length ? sameCode(steps, docs) : null;
  if (code !== null) return trackCode(docs[0]!, code, tr, author, keep);
  if (steps.some((s, i) => isStructural(s, docs[i]!))) {
    const structure = structureOf(docs[0]!, tr.doc, author);
    if (structure.kind === 'taken') return null;
    if (structure.kind !== 'none') {
      const [after, { from, to }] = [tr.doc, tr.selection];
      const start = tr.steps.length;
      for (let i = steps.length - 1; i >= 0; i--)
        if (tr.maybeStep(steps[i]!.invert(docs[i]!)).failed) return null;
      const meta = freshMeta(author);
      const at = { from, to };
      if (!suggestStructure(tr, structure, after, at, meta, author) || tr.steps.length === start)
        return null;
      tr.setMeta(SKIP_TRACKING, true);
      tr.setMeta(trackingKey, true);
      return { tr, created: [meta] };
    }
  }
  // Only edits that touch text or its look are tracked; anything else passes through unchanged.
  const isTracked = (s: Step, i: number) =>
    s instanceof ReplaceStep || joins(s, docs[i]!)
      ? touchesText(s, docs[i]!)
      : formats(s) || !!retyped(s, docs[i]!);
  if (!steps.some(isTracked)) return null;

  for (let i = steps.length - 1; i >= 0; i--) {
    if (tr.maybeStep(steps[i]!.invert(docs[i]!)).failed) return null;
  }
  const base = tr.mapping.maps.length;
  const origMaps = steps.map((s) => s.getMap());
  const created: SuggestionMeta[] = [];
  let cursor: number | null = null;
  // The words in their new look, which stay selected so that more can be done to them.
  let looks: { from: number; to: number } | null = null;
  let look: SuggestionMeta | null = null;
  // Blocks that one step takes out and another puts back elsewhere, which is one suggestion: to move them.
  const taken: { content: Fragment; meta: SuggestionMeta }[] = [];
  /** The blocks put in: the cursor goes to the end of one that was moved. */
  const placed: { words: string; at: number; since: number }[] = [];
  // Where typed words or a new line left the cursor: a link made of the words before stays behind it.
  let typed: { at: number; since: number } | null = null;
  const lookAt = (from: number, to: number, since: number) => {
    const moved = looks && tr.mapping.slice(since);
    looks = {
      from: Math.min(from, moved ? moved.map(looks!.from, 1) : from),
      to: Math.max(to, moved ? moved.map(looks!.to, 1) : to),
    };
  };

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]!;
    if (repairs.has(step)) {
      cursor = null;
      continue;
    }
    // Positions in docs[i] → the original document → the document being rebuilt.
    const m = new Mapping();
    m.appendMapping(new Mapping(origMaps.slice(0, i)).invert());
    m.appendMapping(tr.mapping.slice(base));
    if (formats(step)) {
      const since = tr.mapping.maps.length;
      const [from, to] = [m.map(step.from, 1), m.map(step.to, -1)];
      for (const r of plainRanges(tr.doc, from, to)) {
        const map = tr.mapping.slice(since);
        const [a, b] = [map.map(r.from, 1), map.map(r.to, -1)];
        const meta = (look ??= freshMeta(author));
        const at = tr.mapping.maps.length;
        const styled = restyle(tr.doc.slice(a, b).content, step);
        suggestReplace(tr, a, b, styled, meta);
        const end = tr.mapping.slice(at).map(b, 1);
        lookAt(end - styled.size, end, at);
        if (freshIds.has(meta) && !created.includes(meta)) created.push(meta);
      }
      // Words that are only proposed, or already proposed for deletion, change their look at once.
      const map = tr.mapping.slice(since);
      for (const r of proposedRanges(tr.doc, map.map(from, -1), map.map(to, 1), author)) {
        if (step instanceof AddMarkStep) tr.addMark(r.from, r.to, step.mark);
        else tr.removeMark(r.from, r.to, step.mark);
        lookAt(r.from, r.to, tr.mapping.maps.length);
      }
      cursor = null;
      continue;
    }
    const block = retyped(step, docs[i]!);
    if (block && step instanceof ReplaceAroundStep) {
      const pos = m.map(step.from, 1);
      const old = tr.doc.nodeAt(pos);
      const [from, to] = [pos + 1, pos + (old?.nodeSize ?? 2) - 1];
      const words = old && afterOwn(old.content);
      if (old?.isTextblock && words?.size && !isProposed(old) && !hasOthers(old, author)) {
        // What the person suggested in it before becomes part of this.
        const meta = (look ??= metaFor(tr.doc, from, to, author, created));
        const at = tr.mapping.maps.length;
        suggestDeleteRange(tr, from, to, meta);
        const left = tr.mapping.slice(at).map(pos, 1);
        const after = left + (tr.doc.nodeAt(left)?.nodeSize ?? 0);
        suggestInsertBlocks(
          tr,
          after,
          [block.type.create({ ...block.attrs, bid: null }, words)],
          meta,
        );
        lookAt(after + 1, after + 1 + words.size, at);
        if (freshIds.has(meta) && !created.includes(meta)) created.push(meta);
      } else {
        const mapped = step.map(m);
        if (mapped) tr.maybeStep(mapped);
      }
      cursor = null;
      continue;
    }
    const joined = joins(step, docs[i]!);
    if (!(step instanceof ReplaceStep || joined) || !touchesText(step, docs[i]!)) {
      const mapped = step.map(m);
      const since = tr.mapping.maps.length;
      if (mapped) tr.maybeStep(mapped);
      if (step instanceof ReplaceStep && step.from === step.to && step.slice.size)
        typed = {
          at: tr.mapping.slice(since).map(m.map(step.from, 1), 1),
          since: tr.mapping.maps.length,
        };
      cursor = null;
      continue;
    }
    const cut = cutBy(step, docs[i]!);
    const from = m.map(cut.from, 1);
    const to = Math.max(from, m.map(cut.to, -1));
    const moved = taken.find(({ content }) => content.eq(step.slice.content));
    const meta = moved?.meta ?? metaFor(tr.doc, from, to, author, created);
    if (step instanceof ReplaceStep && step.to > step.from && !step.slice.size)
      taken.push({ content: docs[i]!.slice(step.from, step.to).content, meta });
    const deletesText = to > from && hasTrackable(tr.doc, from, to);
    // What is deleted stays where it is until someone decides, so nothing is joined or split for it.
    const apart = deletesText && !docs[i]!.resolve(cut.from).sameParent(docs[i]!.resolve(cut.to));
    const flat = flatInline(step) ?? (apart ? onlyWords(step.slice) : null);
    const start = tr.mapping.maps.length;

    if (flat) {
      if (flat.size) {
        suggestReplace(tr, from, to, flat, meta);
        cursor = tr.mapping.slice(start).map(to, 1);
        typed = { at: cursor, since: tr.mapping.maps.length };
      } else if (deletesText) {
        suggestDeleteRange(tr, from, to, meta);
        const after = tr.mapping.slice(start);
        const forward = steps.length === 1 && oldSelection.empty && oldSelection.from === step.from;
        cursor = forward ? after.map(to, 1) : after.map(from, -1);
      } else {
        cursor = from;
      }
    } else {
      // A structural slice (several paragraphs, a list): delete as a suggestion, then insert the
      // slice and mark what it brought as proposed.
      let at: number;
      if (deletesText) suggestDeleteRange(tr, from, to, meta);
      const after = tr.mapping.slice(start).map(to, 1);
      const pasted = joined || apart ? insertBetween(tr, after, step.slice, meta) : null;
      if (pasted !== null) {
        cursor = pasted;
        if (freshIds.has(meta) && !created.includes(meta)) created.push(meta);
        continue;
      }
      if (deletesText) {
        at = after;
        tr.replace(at, at, step.slice);
      } else {
        at = from;
        const mapped = step.map(m);
        if (mapped) tr.maybeStep(mapped);
      }
      const end = tr.mapping.slice(start).map(to, 1);
      markInserted(tr, at, end, meta);
      cursor = end;
      if (step instanceof ReplaceStep && step.from === step.to)
        placed.push({
          words: wordsOf(step.slice.content),
          at: end,
          since: tr.mapping.maps.length,
        });
    }
    if (freshIds.has(meta) && !created.includes(meta)) created.push(meta);
  }

  const put = placed.find(({ words }) => taken.some(({ content }) => wordsOf(content) === words));
  if (put) cursor = tr.mapping.slice(put.since).map(put.at, -1);
  if (keep) {
    tr.setSelection(keep.map(tr.doc, tr.mapping));
  } else if (looks && typed) {
    const { at, since } = typed as { at: number; since: number };
    tr.setSelection(TextSelection.near(tr.doc.resolve(tr.mapping.slice(since).map(at, 1)), -1));
  } else if (looks) {
    const { from, to } = looks as { from: number; to: number };
    tr.setSelection(
      oldSelection.empty
        ? TextSelection.near(tr.doc.resolve(to), -1)
        : TextSelection.between(tr.doc.resolve(from), tr.doc.resolve(to)),
    );
  } else if (cursor !== null) {
    const pos = Math.max(0, Math.min(cursor, tr.doc.content.size));
    tr.setSelection(TextSelection.near(tr.doc.resolve(pos), -1));
  }
  tr.setMeta(SKIP_TRACKING, true);
  tr.setMeta(trackingKey, true);
  return { tr, created };
}

const wordsOf = (content: Fragment) => content.textBetween(0, content.size, '\n', '\ufffc');

/** Metadata objects made by this module for suggestions that did not exist before. */
const freshIds = new WeakSet<SuggestionMeta>();

/** Whether a step changes how words look: bold, a link and the like, but not a comment's mark. */
function formats(step: Step): step is AddMarkStep | RemoveMarkStep {
  return (
    (step instanceof AddMarkStep || step instanceof RemoveMarkStep) &&
    ![INS, DEL, 'comment'].includes(step.mark.type.name)
  );
}

/** The new empty block when a step makes a paragraph a heading, a heading a paragraph, or changes its level. */
function retyped(step: Step, doc: Node): Node | null {
  if (!(step instanceof ReplaceAroundStep) || step.gapFrom !== step.from + 1) return null;
  if (step.insert !== 1 || step.gapTo !== step.to - 1) return null;
  const next = step.slice.content.childCount === 1 ? step.slice.content.firstChild! : null;
  const old = doc.nodeAt(step.from);
  const isText = (n: Node | null) => n?.type.name === 'paragraph' || n?.type.name === 'heading';
  if (!isText(next) || !isText(old) || next!.sameMarkup(old!)) return null;
  // Its id or another detail is not a change the person made.
  return next!.type === old!.type && next!.attrs.level === old!.attrs.level ? null : next;
}

/** Whether a step changes the blocks and not the words in them, or the cells in a row. */
function isStructural(step: Step, doc: Node): boolean {
  if (step instanceof AddMarkStep || step instanceof RemoveMarkStep) return false;
  if (retyped(step, doc) || joins(step, doc)) return false;
  if (!(step instanceof ReplaceStep)) return true;
  if (doc.resolve(step.from).parent.type.name === 'tableRow') return true;
  // Such as a picture of another width.
  const [old, next] = [doc.nodeAt(step.from), step.slice.content.firstChild];
  const isSame = old?.isBlock && old.isAtom && next?.type === old.type;
  return !touchesText(step, doc) || (!!isSame && old.nodeSize === step.to - step.from);
}

type Replacing = ReplaceStep | ReplaceAroundStep;

/**
 * Whether a step deletes words, or pastes some, and moves the rest of the last block to where the first one
 * ends: what an edit does that reaches from a paragraph into a list, a callout or a table.
 */
function joins(step: Step, doc: Node): step is ReplaceAroundStep {
  if (!(step instanceof ReplaceAroundStep) || retyped(step, doc)) return false;
  return hasTrackable(doc, step.from, step.gapFrom) || !!wordsIn(step.slice);
}

/** The words that a step takes out, without the code block that it only reaches the edge of. */
function cutBy(step: Replacing, doc: Node): { from: number; to: number } {
  let from = step.from;
  let to = step instanceof ReplaceStep ? step.to : step.gapFrom;
  const [$from, $to] = [doc.resolve(from), doc.resolve(to)];
  if ($from.sameParent($to)) return { from, to };
  if ($from.parent.type.spec.code && $from.parentOffset === $from.parent.content.size)
    from = $from.after();
  if ($to.parent.type.spec.code && $to.parentOffset === 0) to = $to.before();
  return { from, to };
}

/** How many blocks of a slice have words or something else to see in them. */
function wordsIn(slice: Slice): number {
  let count = 0;
  slice.content.descendants((n) => {
    if ((n.isTextblock && n.content.size) || (n.isBlock && n.isAtom)) count++;
    return !n.isTextblock;
  });
  // Words on their own, in no block.
  return count || Number(slice.content.content.some((n) => n.isInline));
}

/** The words of a slice that has them in one paragraph at most; null when there is more to it. */
function onlyWords(slice: Slice): Fragment | null {
  const count = wordsIn(slice);
  if (!count) return Fragment.empty;
  let words: Fragment | null = null;
  slice.content.descendants((n) => {
    if (n.type.name === 'paragraph' && n.content.size) words = n.content;
    return !n.isTextblock;
  });
  return count === 1 ? words : null;
}

/**
 * Proposes the blocks of a slice after the paragraph that `at` is in, whose rest becomes a paragraph after
 * them, and any words before them in that paragraph. Gives where they end; null when they do not fit.
 */
function insertBetween(
  tr: Transform,
  at: number,
  slice: Slice,
  meta: SuggestionMeta,
): number | null {
  const $at = tr.doc.resolve(at);
  if (!$at.parent.isTextblock || slice.openStart > 1) return null;
  const blocks = [...slice.content.content];
  const lead = slice.openStart && blocks[0]!.isTextblock ? blocks.shift()!.content : Fragment.empty;
  const around = $at.node(-1);
  const index = $at.indexAfter(-1);
  if (!around.canReplace(index, index, Fragment.fromArray(blocks))) return null;
  const since = tr.mapping.maps.length;
  if (lead.size) suggestReplace(tr, at, at, lead, meta);
  const end = tr.mapping.slice(since).map(at, 1);
  if (!blocks.length) return end;
  const $end = tr.doc.resolve(end);
  let place = $end.after();
  if ($end.parentOffset === 0) place = $end.before();
  else if ($end.parentOffset < $end.parent.content.size) {
    tr.split(end);
    place = end + 1;
  }
  const size = tr.doc.content.size;
  suggestInsertBlocks(tr, place, blocks, meta);
  return place + tr.doc.content.size - size;
}

/** Where the code block starts that all of these steps are in; null when they are not in one. */
function sameCode(steps: readonly Step[], docs: readonly Node[]): number | null {
  let start: number | null = null;
  for (const [i, step] of steps.entries()) {
    if (!(step instanceof ReplaceStep)) return null;
    const [$from, $to] = [docs[i]!.resolve(step.from), docs[i]!.resolve(step.to)];
    if (!$from.parent.type.spec.code || !$from.sameParent($to)) return null;
    if (!step.slice.content.content.every((n) => n.isText)) return null;
    if ((start ??= $from.before()) !== $from.before()) return null;
  }
  return start;
}

/**
 * Words in code cannot be marked: the first change in a block proposes all of it as it is then, below
 * the block as it was. More changes go into what is proposed. `tr` is at the document with the change.
 */
function trackCode(
  before: Node,
  pos: number,
  tr: Transaction,
  author: string,
  keep?: Selection,
): Tracked | null {
  const old = before.nodeAt(pos)!;
  const next = tr.doc.nodeAt(pos)!;
  if (old.attrs.suggestion || next.type !== old.type || next.eq(old)) return null;
  const meta = freshMeta(author);
  const cursor = (keep ?? tr.selection).from - pos;
  tr.replaceWith(pos, pos + next.nodeSize, old);
  const after = pos + old.nodeSize;
  suggestDeleteRange(tr, pos, after, meta);
  suggestInsertBlocks(
    tr,
    after,
    [next.type.create({ ...next.attrs, bid: null }, next.content)],
    meta,
  );
  if (cursor > 0 && cursor < next.nodeSize)
    tr.setSelection(TextSelection.create(tr.doc, after + cursor));
  tr.setMeta(SKIP_TRACKING, true);
  tr.setMeta(trackingKey, true);
  return { tr, created: [meta] };
}

const isSuggested = (n: Node) => n.marks.some((m) => m.type.name === INS || m.type.name === DEL);

/** Whether all words of `block` are only proposed. */
function isProposed(block: Node): boolean {
  return block.children.every((n) => n.marks.some((m) => m.type.name === INS));
}

/** Whether someone else has an open suggestion in `block`. */
function hasOthers(block: Node, author: string): boolean {
  let found = false;
  block.descendants((n) => {
    found ||= n.marks.some((m) => [INS, DEL].includes(m.type.name) && m.attrs.author !== author);
  });
  return found;
}

/** The words of a block as its suggestions would leave them. */
function afterOwn(content: Fragment): Fragment {
  const nodes: Node[] = [];
  content.forEach((n) => {
    if (n.marks.some((m) => m.type.name === DEL)) return;
    nodes.push(n.mark(n.marks.filter((m) => m.type.name !== INS)));
  });
  return Fragment.fromArray(nodes);
}

const OPEN = 'This text has open suggestions. Accept or reject them first.';
const PART = 'A suggestion cannot take only a part of a code block. Select all of it, or none.';

/** Why an edit cannot be made as it is, in words for the person; null when it can. */
export function refusal(tr: Transaction, suggesting: string | null): string | null {
  if (settlesSilently(tr, suggesting)) return OPEN;
  if (suggesting === null || !tr.docChanged || skip(tr)) return null;
  if (tr.steps.some((step, i) => isStructural(step, tr.docs[i]!)))
    if (structureOf(tr.before, tr.doc, suggesting).kind === 'taken') return OPEN;
  for (const [i, step] of tr.steps.entries()) {
    const doc = tr.docs[i]!;
    if (!(step instanceof ReplaceStep || joins(step, doc))) continue;
    const { from, to } = cutBy(step, doc);
    const [$from, $to] = [doc.resolve(from), doc.resolve(to)];
    if ($from.sameParent($to)) {
      const s = $from.parent.attrs.suggestion as BlockSuggestionAttr | null | undefined;
      if (s && (s.kind === 'delete' || s.author !== suggesting)) return OPEN;
    } else if (
      ($from.parent.type.spec.code && $from.parentOffset > 0) ||
      ($to.parent.type.spec.code && $to.parentOffset < $to.parent.content.size)
    )
      return PART;
  }
  return null;
}

/**
 * Whether an edit would settle open suggestions that nobody has decided on: a code block cannot hold them,
 * so their old and new words would run together. While `suggesting`, that also goes for the level of a
 * paragraph in which someone else has suggested something: one suggestion cannot stand on another.
 */
function settlesSilently(tr: Transaction, suggesting: string | null): boolean {
  if (!tr.docChanged || skip(tr)) return false;
  return tr.steps.some((step, i) => {
    if (step instanceof RemoveMarkStep) return [INS, DEL].includes(step.mark.type.name);
    if (!(step instanceof ReplaceAroundStep)) return false;
    const doc = tr.docs[i]!;
    const old = doc.nodeAt(step.from);
    if (!old) return false;
    if (old.attrs.suggestion && step.gapFrom === step.from + 1)
      return !step.slice.content.firstChild?.attrs.suggestion;
    return suggesting !== null && !!retyped(step, doc) && hasOthers(old, suggesting);
  });
}

/** The stretches of `[from, to)` that no suggestion is on, one or more for each block. */
function plainRanges(doc: Node, from: number, to: number): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  doc.nodesBetween(from, to, (n, pos) => {
    if (!n.isInline) return true;
    const [a, b] = [Math.max(from, pos), Math.min(to, pos + n.nodeSize)];
    if (isSuggested(n) || b <= a) return false;
    const last = out.at(-1);
    if (last?.to === a) last.to = b;
    else out.push({ from: a, to: b });
    return false;
  });
  return out;
}

/** The stretches of `[from, to)` that others propose, or that the person proposed before this edit. */
function proposedRanges(
  doc: Node,
  from: number,
  to: number,
  author: string,
): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  doc.nodesBetween(from, to, (n, pos) => {
    if (n.isInline && n.marks.some((m) => m.type.name === INS && m.attrs.author === author))
      out.push({ from: Math.max(from, pos), to: Math.min(to, pos + n.nodeSize) });
    return !n.isInline;
  });
  return out;
}

/** The same inline content with the mark that a step adds or takes away. */
function restyle(content: Fragment, step: AddMarkStep | RemoveMarkStep): Fragment {
  const nodes: Node[] = [];
  content.forEach((n) => {
    const marks =
      step instanceof AddMarkStep ? step.mark.addToSet(n.marks) : step.mark.removeFromSet(n.marks);
    nodes.push(n.mark(marks));
  });
  return Fragment.fromArray(nodes);
}

/** Whether a replace step removes or adds anything a suggestion can track. */
function touchesText(step: Replacing, doc: Node): boolean {
  const { from, to } = cutBy(step, doc);
  if (to > from && hasTrackable(doc, from, to)) return true;
  let found = false;
  step.slice.content.descendants((n) => {
    if (found) return false;
    if (n.isInline || blockTypes.has(n.type.name)) found = true;
    return !found;
  });
  return found;
}

/** Text, inline atoms, or a whole block that tracks suggestions by attribute, inside the range. */
function hasTrackable(doc: Node, from: number, to: number): boolean {
  let found = false;
  doc.nodesBetween(from, to, (n, pos) => {
    if (found) return false;
    if (n.isInline) found = true;
    else if (blockTypes.has(n.type.name) && pos >= from && pos + n.nodeSize <= to) found = true;
    return !found;
  });
  return found;
}

/** The inline content of a step's slice, when it is only inline content; null otherwise. */
function flatInline(step: Replacing): Fragment | null {
  let { content, openStart, openEnd } = step.slice;
  while (openStart > 0 && openEnd > 0 && content.childCount === 1 && content.firstChild!.isBlock) {
    content = content.firstChild!.content;
    openStart--;
    openEnd--;
  }
  if (openStart || openEnd) return null;
  let inline = true;
  content.forEach((n) => {
    if (!n.isInline) inline = false;
  });
  return inline ? content : null;
}

/**
 * The suggestion an edit belongs to: the person's own suggestion right next to (or inside) the
 * edited range, so typing a word makes one suggestion and not one per letter; otherwise a new one.
 */
function metaFor(
  doc: Node,
  from: number,
  to: number,
  author: string,
  created: SuggestionMeta[],
): SuggestionMeta {
  const own = (marks: readonly Mark[]) =>
    marks.find(
      (mk) => (mk.type.name === INS || mk.type.name === DEL) && mk.attrs.author === author,
    );
  let found: Mark | undefined;
  const $from = doc.resolve(from);
  const $to = doc.resolve(to);
  found = own($from.nodeBefore?.marks ?? []) ?? own($to.nodeAfter?.marks ?? []);
  if (!found && to > from) {
    doc.nodesBetween(from, to, (n) => {
      found ??= own(n.marks);
      return !found;
    });
  }
  if (found) {
    const id = String(found.attrs.id);
    return (
      created.find((c) => c.id === id) ?? {
        id,
        author: { kind: 'person', name: author },
        reason: String(found.attrs.reason ?? ''),
        createdAt: String(found.attrs.createdAt ?? ''),
      }
    );
  }
  return freshMeta(author);
}

/** A new suggestion by the person. */
function freshMeta(author: string): SuggestionMeta {
  const meta: SuggestionMeta = {
    id: newId('s'),
    author: { kind: 'person', name: author },
    reason: '',
    createdAt: new Date().toISOString(),
  };
  freshIds.add(meta);
  return meta;
}

/** Marks inline content and attribute-tracked blocks in `[from, to)` as a proposed insertion. */
function markInserted(tr: Transform, from: number, to: number, meta: SuggestionMeta) {
  if (to <= from) return;
  const schema = tr.doc.type.schema;
  const mark = schema.marks[INS]!.create({
    id: meta.id,
    author: meta.author.name,
    reason: meta.reason,
    createdAt: meta.createdAt,
  });
  const blocks: [number, Node][] = [];
  tr.doc.nodesBetween(from, to, (n, pos) => {
    if (blockTypes.has(n.type.name)) {
      if (pos >= from && pos + n.nodeSize <= to && !n.attrs.suggestion) blocks.push([pos, n]);
      return false;
    }
    return true;
  });
  tr.addMark(from, to, mark);
  for (const [pos, n] of blocks) {
    tr.setNodeMarkup(pos, undefined, {
      ...n.attrs,
      suggestion: {
        id: meta.id,
        kind: 'insert',
        author: meta.author.name,
        reason: meta.reason,
        createdAt: meta.createdAt,
      },
    });
  }
}
