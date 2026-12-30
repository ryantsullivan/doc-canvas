import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { updateYFragment, yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import { Y_KEYS, docSchema, parseMarkdown, serializeMarkdown, type PMNode } from '@doc-canvas/core';
import { SavedCopy, carryOver } from '../src/lib/carryOver';

function write(ydoc: Y.Doc, markdown: string) {
  const doc = docSchema().nodeFromJSON(parseMarkdown(markdown).doc);
  const meta = { mapping: new Map(), isOMark: new Map() };
  updateYFragment(ydoc, ydoc.getXmlFragment(Y_KEYS.FRAGMENT), doc, meta);
}

function opened(markdown: string): Y.Doc {
  const ydoc = new Y.Doc();
  write(ydoc, markdown);
  return ydoc;
}

function copy(ydoc: Y.Doc): Y.Doc {
  const other = new Y.Doc();
  Y.applyUpdate(other, Y.encodeStateAsUpdate(ydoc));
  return other;
}

const read = (ydoc: Y.Doc) =>
  serializeMarkdown(yXmlFragmentToProsemirrorJSON(ydoc.getXmlFragment(Y_KEYS.FRAGMENT)) as PMNode);

const START = '# Plan\n\nOne.\n\nTwo.\n\nThree.\n';

/** What the next session has after a person left with `mine` and it opened the file as `theirs`. */
function carried(mine: string, theirs: string): string {
  const base = opened(START);
  const page = copy(base);
  write(page, mine);
  const fresh = opened(theirs);
  carryOver(base, page, fresh);
  return read(fresh);
}

describe('carryOver', () => {
  test('nothing typed changes nothing', () => {
    expect(carried(START, START)).toBe(START);
    const other = START.replace('One.', 'Another one.');
    expect(carried(START, other)).toBe(other);
  });

  test.each([
    ['a changed block', START.replace('Two.', 'Two, and more.')],
    ['a new block at the end', START + '\nFour.\n'],
    ['a new block at the start', 'Before.\n\n' + START],
    ['new blocks between', START.replace('Two.', 'Two.\n\n- a\n- b\n\nTwo and a half.')],
    ['a block that went', START.replace('Two.\n\n', '')],
    ['changes in many places', 'Zero.\n\n# Plan\n\nOne!\n\nThree.\n\nFour.\n'],
  ])('%s comes along', (_, mine) => {
    expect(carried(mine, START)).toBe(mine);
  });

  test('changes to other blocks are both kept', () => {
    const theirs = START.replace('One.', 'One, by Claude.');
    expect(carried(START.replace('Three.', 'Three, by me.'), theirs)).toBe(
      '# Plan\n\nOne, by Claude.\n\nTwo.\n\nThree, by me.\n',
    );
  });

  test('two changes to one block leave both, and a changed block is not deleted', () => {
    const theirs = START.replace('Two.', 'Two, by Claude.');
    expect(carried(START.replace('Two.', 'Two, by me.'), theirs)).toBe(
      '# Plan\n\nOne.\n\nTwo, by Claude.\n\nTwo, by me.\n\nThree.\n',
    );
    expect(carried(START.replace('Two.\n\n', ''), theirs)).toBe(theirs);
  });

  test('a sentence that was saved in part is there once', () => {
    const typed = (words: string) => START.replace('Two.', `Two.${words}`);
    // The page can be wrong about what was saved: more of it, or less.
    const from = (base: string, mine: string, theirs: string) => {
      const start = opened(base);
      const page = copy(start);
      write(page, mine);
      const fresh = opened(theirs);
      carryOver(start, page, fresh);
      return read(fresh);
    };
    const whole = typed(' Then we unpack.');
    expect(from(typed(' Then we un'), whole, typed(' Then we'))).toBe(whole);
    expect(from(typed(' Th'), whole, typed(' Then we'))).toBe(whole);
    expect(from(START, typed(' Then'), whole)).toBe(whole);
    const more = typed(' Then we unpack.\n\nAnd rest.');
    expect(from(typed(' Then we un'), more, typed(' Then we'))).toBe(more);
  });

  test('what was saved after all is not there twice', () => {
    const mine = START.replace('Two.', 'Two, by me.') + '\nFour.\n';
    expect(carried(mine, mine)).toBe(mine);
  });

  test('comments made meanwhile come along, with those that others made', () => {
    const comment = (id: string, day: number) => ({ id, body: id, createdAt: `2026-01-0${day}` });
    const thread = (...comments: object[]) => ({ id: 't', status: 'open', comments });
    const base = opened(START);
    base.getMap(Y_KEYS.THREADS).set('t', thread(comment('first', 1)));
    const page = copy(base);
    page.getMap(Y_KEYS.THREADS).set('t', thread(comment('first', 1), comment('mine', 3)));
    page.getMap(Y_KEYS.THREADS).set('new', { ...thread(comment('other', 4)), id: 'new' });
    const fresh = opened(START);
    fresh.getMap(Y_KEYS.THREADS).set('t', thread(comment('first', 1), comment('theirs', 2)));
    carryOver(base, page, fresh);
    const threads = fresh.getMap<ReturnType<typeof thread>>(Y_KEYS.THREADS);
    expect((threads.get('t')!.comments as { id: string }[]).map((c) => c.id)).toEqual([
      'first',
      'theirs',
      'mine',
    ]);
    expect(threads.has('new')).toBe(true);
  });
});

describe('SavedCopy', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const [one, two, three] = ['One.\n', 'One.\n\nTwo.\n', 'One.\n\nTwo.\n\nThree.\n'];

  test('is what the studio saved, whenever that was', () => {
    const page = opened(one);
    const saved = new SavedCopy(page);
    write(page, two);
    vi.advanceTimersByTime(4000);
    write(page, three);
    vi.advanceTimersByTime(500);
    saved.pause();
    vi.advanceTimersByTime(9000);
    write(page, three + '\nFour.\n');
    expect(read(saved.before(opened(two)))).toBe(two);
    expect(read(saved.before(opened(three)))).toBe(three);
    // The file may have been changed since.
    expect(read(saved.before(opened('Zero.\n\n' + three)))).toBe(three);

    saved.resume();
    vi.advanceTimersByTime(4000);
    saved.pause();
    expect(read(saved.before(opened(one)))).toBe(read(page));
  });

  test.each(['notUtf8', 'gone'])('nothing counts as saved while the file is %s', (flag) => {
    const page = opened(one);
    const saved = new SavedCopy(page);
    const meta = page.getMap(Y_KEYS.META);
    meta.set(flag, true);
    write(page, two);
    vi.advanceTimersByTime(9000);
    saved.pause();
    const fresh = opened(one);
    carryOver(saved.before(fresh), page, fresh);
    expect(read(fresh)).toBe(two);
    // The other session found the file there, as UTF-8.
    expect(fresh.getMap(Y_KEYS.META).has(flag)).toBe(false);

    saved.resume();
    vi.advanceTimersByTime(9000);
    meta.delete(flag);
    expect(read(saved.before(opened(one)))).toBe(one);
    vi.advanceTimersByTime(4000);
    saved.pause();
    expect(read(saved.before(opened(one)))).toBe(two);
  });

  test('words saved just before the end are not there twice', () => {
    const page = opened(one);
    const saved = new SavedCopy(page);
    write(page, 'One, and\n');
    saved.pause();
    write(page, 'One, and more.\n');
    const fresh = opened('One, and\n');
    carryOver(saved.before(fresh), page, fresh);
    expect(read(fresh)).toBe('One, and more.\n');
  });
});
