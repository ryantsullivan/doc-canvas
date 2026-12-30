import {
  asksAi,
  findAnchor,
  makeAnchor,
  type Anchor,
  type CommentFile,
  type CommentThread,
  type PMNode,
} from '@doc-canvas/core';
import { settledView, type SettledView, type SuggestionView } from './settle.js';

/**
 * The file a reviewer downloads from an exported page, `<name>.review.json`. It holds only what the
 * reviewer did: new threads (a first comment with an anchor), replies to any thread, and threads they
 * resolved or reopened. `import_review` reads it with {@link parseReview} and {@link foldReview}.
 */
export interface ReviewFile {
  format: 'doc-canvas-review';
  version: 1;
  /** The doc's repo path, as the export recorded it. */
  doc: string;
  exportId: string;
  exportedAt: string;
  /**
   * How the copy showed open suggestions; its anchors are on that text. Optional, `show` when
   * left out: files from copies that showed suggestions marked carry none.
   */
  view?: SuggestionView;
  reviewer: string;
  comments: CommentFile[];
  statusChanges: StatusChange[];
  /**
   * Comments {@link parseReview} left out because they are too long to import, with the reason. The
   * rest of the file is still read. Not part of the file itself.
   */
  skipped?: { id: string; reason: string }[];
}

export interface StatusChange {
  threadId: string;
  status: 'open' | 'resolved';
  at: string;
}

export class ReviewFileError extends Error {
  override name = 'ReviewFileError';
}

/**
 * How long a comment and its quoted text may be. The exported page holds a reviewer to the same
 * limits, so a review written there always imports.
 */
export const REVIEW_LIMITS = { body: 20_000, quote: 20_000, name: 100 } as const;

const LIMITS = {
  file: 5_000_000,
  comments: 5_000,
  ...REVIEW_LIMITS,
  context: 200,
  path: 1_000,
};
const ID = /^c_[0-9a-z]{4,40}$/;

/** Reads a review file, checking every field. Throws a {@link ReviewFileError} with a plain message. */
export function parseReview(text: string): ReviewFile {
  if (text.length > LIMITS.file) fail('The review file is too large to be a doc-canvas review.');
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    fail('The review file is not valid JSON.');
  }
  const r = obj(raw, 'The review file');
  if (r.format !== 'doc-canvas-review') fail('This is not a doc-canvas review file.');
  if (r.version !== 1) fail(`Review files of version ${String(r.version)} are not supported.`);
  const doc = str(r.doc, 'doc', LIMITS.path);
  if (r.view !== undefined && r.view !== 'show' && r.view !== 'original' && r.view !== 'accepted')
    fail('The review file\'s view must be "show", "original" or "accepted".');
  const view = r.view as SuggestionView | undefined;
  const reviewer = str(r.reviewer, 'reviewer', LIMITS.name).trim();
  if (!reviewer) fail('The review file has no reviewer name.');
  const author = { kind: 'person' as const, name: reviewer };
  const skipped: { id: string; reason: string }[] = [];
  const comments: CommentFile[] = [];
  arr(r.comments, 'comments', LIMITS.comments).forEach((c, i) => {
    const where = `comment ${i + 1}`;
    const o = obj(c, where);
    const id = str(o.id, `${where} id`, 64);
    const threadId = str(o.threadId, `${where} threadId`, 64);
    if (!ID.test(id) || !ID.test(threadId)) fail(`The id of ${where} is not a comment id.`);
    // Text that is too long costs only its own comment: the rest of the review still imports.
    const long = tooLong(o, id === threadId);
    if (long) {
      skipped.push({ id, reason: long });
      return;
    }
    const body = str(o.body, `${where} body`, LIMITS.body);
    if (!body.trim()) fail(`${cap(where)} is empty.`);
    const createdAt = date(o.createdAt, `${where} createdAt`);
    const out: CommentFile = { id, threadId, author, body, createdAt };
    if (asksAi(body)) out.toClaude = true;
    if (id === threadId) {
      out.anchor = anchor(o.anchor, where);
      out.status = 'open';
    } else if (o.anchor !== undefined) {
      fail(`${cap(where)} is a reply and cannot carry an anchor.`);
    }
    comments.push(out);
  });
  const statusChanges = arr(r.statusChanges ?? [], 'statusChanges', LIMITS.comments).map(
    (s, i): StatusChange => {
      const where = `status change ${i + 1}`;
      const o = obj(s, where);
      const threadId = str(o.threadId, `${where} threadId`, 64);
      if (!ID.test(threadId)) fail(`The thread of ${where} is not a comment id.`);
      if (o.status !== 'open' && o.status !== 'resolved')
        fail(`${cap(where)} must be "open" or "resolved".`);
      return { threadId, status: o.status, at: date(o.at, `${where} at`) };
    },
  );
  return {
    format: 'doc-canvas-review',
    version: 1,
    doc,
    exportId: str(r.exportId, 'exportId', 100),
    exportedAt: str(r.exportedAt, 'exportedAt', 40),
    ...(view && view !== 'show' ? { view } : {}),
    reviewer,
    comments,
    statusChanges,
    ...(skipped.length ? { skipped } : {}),
  };
}

/** Why a comment is too long to import, or null. Only well-formed text is measured here. */
function tooLong(o: Record<string, unknown>, first: boolean): string | null {
  if (typeof o.body === 'string' && o.body.length > LIMITS.body)
    return `The comment is longer than ${LIMITS.body} characters.`;
  const a = o.anchor;
  if (first && typeof a === 'object' && a !== null) {
    const quote = (a as Record<string, unknown>).quote;
    if (typeof quote === 'string' && quote.length > LIMITS.quote)
      return `The text it is about is longer than ${LIMITS.quote} characters.`;
  }
  return null;
}

export interface FoldResult {
  /** Every thread after the review, oldest comment first in each. */
  threads: CommentThread[];
  /** The comments the review added, to write as sidecar files. */
  added: CommentFile[];
  /** Comments left out, with the reason. */
  skipped: { id: string; reason: string }[];
  /** Threads whose status the review changed. */
  statusChanged: string[];
  /**
   * The keys of every status change applied so far: those passed in as `applied`, then this
   * review's, without repeats. The caller stores this list in place of the old one (with the doc's
   * threads) and passes it back as `applied`, so importing any earlier review again does not undo
   * what the author has changed since.
   */
  appliedStatus: string[];
}

export interface FoldOptions {
  /** Keys from earlier imports' {@link FoldResult.appliedStatus}. */
  applied?: Iterable<string>;
  /**
   * The live doc. A copy that settled its suggestions shows less text than the live doc, so its
   * reviewer's anchors are made on that text; with the doc, each is found there and anchored on
   * the live text again. The studio should always pass it. Without it, anchors are kept as the
   * reviewer made them, which still works when the quote reads the same in the live text.
   */
  doc?: PMNode;
}

/** The key of one status change of one review: the copy, the reviewer, the thread and when. */
export function statusKey(review: ReviewFile, s: StatusChange): string {
  // The reviewer's name is left out: it can be edited between downloads of the same copy.
  return [review.exportId, s.threadId, s.status, s.at].join('\u0000');
}

/**
 * Folds a review into a doc's threads. Importing the same review twice adds nothing: comments are
 * known by their ids, and a status change is applied once when the caller passes back the keys it
 * kept from {@link FoldResult.appliedStatus}. A reply to a thread the doc no longer has is skipped
 * with a reason. Throws when the review is for another doc.
 */
export function foldReview(
  threads: CommentThread[],
  review: ReviewFile,
  docPath: string,
  options: FoldOptions = {},
): FoldResult {
  if (review.doc !== docPath) {
    throw new ReviewFileError(`This review is for ${review.doc}, not ${docPath}.`);
  }
  const out = threads.map((t) => ({ ...t, comments: [...t.comments] }));
  const byId = new Map(out.map((t) => [t.id, t]));
  const known = new Set(out.flatMap((t) => t.comments.map((c) => c.id)));
  const added: CommentFile[] = [];
  const skipped: FoldResult['skipped'] = [...(review.skipped ?? [])];
  // New threads first, so a reply to a thread started in the same review finds it.
  const ordered = [...review.comments].sort(
    (a, b) =>
      Number(a.id !== a.threadId) - Number(b.id !== b.threadId) ||
      a.createdAt.localeCompare(b.createdAt),
  );
  // Anchors made on a settled copy's text are found there and anchored on the live text again.
  const view = review.view ?? 'show';
  let settled: SettledView | null = null;
  const reanchor = (a: Anchor): Anchor => {
    if (view === 'show' || !options.doc) return a;
    settled ??= settledView(options.doc, view);
    const found = findAnchor(settled.text, a);
    if (!found) return a;
    const live = settled.toLive(found.from, found.to);
    return makeAnchor(settled.liveText, live.from, live.to);
  };
  for (let c of ordered) {
    if (known.has(c.id)) {
      skipped.push({ id: c.id, reason: 'Already in the doc.' });
      continue;
    }
    if (c.id === c.threadId) {
      const anchor = reanchor(c.anchor!);
      if (anchor !== c.anchor) c = { ...c, anchor };
      const t: CommentThread = {
        id: c.id,
        anchor,
        status: 'open',
        comments: [c],
      };
      out.push(t);
      byId.set(t.id, t);
    } else {
      const t = byId.get(c.threadId);
      if (!t) {
        skipped.push({ id: c.id, reason: 'The thread it replies to is not in the doc.' });
        continue;
      }
      t.comments.push(c);
      t.comments.sort((a, b) =>
        a.id === t.id ? -1 : b.id === t.id ? 1 : a.createdAt.localeCompare(b.createdAt),
      );
    }
    known.add(c.id);
    added.push(c);
  }
  // The latest change to each thread wins.
  const latest = new Map<string, StatusChange>();
  for (const s of review.statusChanges) {
    const prev = latest.get(s.threadId);
    if (!prev || s.at >= prev.at) latest.set(s.threadId, s);
  }
  const applied = new Set(options.applied ?? []);
  const appliedStatus: string[] = [...applied];
  // The latest change already applied from each copy to each thread: an older review of the same
  // copy, imported late, must not undo the reviewer's later choice.
  const newest = new Map<string, string>();
  for (const key of applied) {
    const [exportId, threadId, , at] = key.split('\u0000');
    if (exportId === undefined || threadId === undefined || at === undefined) continue;
    const k = `${exportId}\u0000${threadId}`;
    if ((newest.get(k) ?? '') < at) newest.set(k, at);
  }
  const statusChanged: string[] = [];
  for (const s of latest.values()) {
    const key = statusKey(review, s);
    const seen = newest.get(`${review.exportId}\u0000${s.threadId}`);
    const before = applied.has(key) || (seen !== undefined && s.at <= seen);
    const t = byId.get(s.threadId);
    if (t && !before) appliedStatus.push(key);
    // Applied by an earlier import: the author may have changed it since, and that stands.
    if (!t || before || t.status === s.status) continue;
    t.status = s.status;
    const first = t.comments[0];
    if (first && first.id === t.id) {
      const updated = { ...first, status: s.status };
      t.comments[0] = updated;
      // A thread started in this review is written from `added`, so it carries the status too.
      const i = added.findIndex((c) => c.id === first.id);
      if (i >= 0) added[i] = updated;
    }
    statusChanged.push(t.id);
  }
  return { threads: out, added, skipped, statusChanged, appliedStatus };
}

function fail(message: string): never {
  throw new ReviewFileError(message);
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function obj(v: unknown, where: string): Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v))
    fail(`${cap(where)} is not an object.`);
  return v as Record<string, unknown>;
}

function arr(v: unknown, where: string, max: number): unknown[] {
  if (!Array.isArray(v)) fail(`The review file's ${where} is not a list.`);
  if (v.length > max) fail(`The review file has too many ${where}.`);
  return v;
}

function str(v: unknown, where: string, max: number): string {
  if (typeof v !== 'string') fail(`The review file's ${where} is not text.`);
  if (v.length > max) fail(`The review file's ${where} is too long.`);
  return v;
}

function date(v: unknown, where: string): string {
  const s = str(v, where, 40);
  if (!/^\d{4}-\d{2}-\d{2}T/.test(s) || Number.isNaN(Date.parse(s)))
    fail(`The review file's ${where} is not a date.`);
  return s;
}

function anchor(v: unknown, where: string): Anchor {
  const o = obj(v, `the anchor of ${where}`);
  const quote = str(o.quote, `${where} quote`, LIMITS.quote);
  if (!quote) fail(`${cap(where)} does not say which text it is about.`);
  return {
    quote,
    prefix: str(o.prefix ?? '', `${where} prefix`, LIMITS.context),
    suffix: str(o.suffix ?? '', `${where} suffix`, LIMITS.context),
  };
}
