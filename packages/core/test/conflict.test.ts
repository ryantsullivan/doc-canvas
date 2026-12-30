import { describe, expect, it } from 'vitest';
import { parseConflicts, resolveConflicts } from '../src/conflict.js';

const countConflicts = (text: string) =>
  parseConflicts(text).filter((part) => part.kind === 'conflict').length;

const file = [
  '# Plan',
  '',
  '<<<<<<< HEAD',
  'Ship on Friday.',
  '=======',
  'Ship on Monday.',
  '>>>>>>> origin/main',
  '',
  'Owner: Sam.',
  '',
].join('\n');

describe('conflicts', () => {
  it('splits a file into text and conflicts that join back exactly', () => {
    const parts = parseConflicts(file);
    expect(parts.map((p) => p.kind)).toEqual(['text', 'conflict', 'text']);
    const c = parts[1]!;
    expect(c).toMatchObject({
      ours: 'Ship on Friday.\n',
      theirs: 'Ship on Monday.\n',
      oursLabel: 'HEAD',
      theirsLabel: 'origin/main',
    });
    expect(countConflicts(file)).toBe(1);
  });

  it('keeps mine, theirs or both', () => {
    expect(resolveConflicts(file, ['ours'])).toBe('# Plan\n\nShip on Friday.\n\nOwner: Sam.\n');
    expect(resolveConflicts(file, ['theirs'])).toBe('# Plan\n\nShip on Monday.\n\nOwner: Sam.\n');
    expect(resolveConflicts(file, ['both'])).toBe(
      '# Plan\n\nShip on Friday.\n\nShip on Monday.\n\nOwner: Sam.\n',
    );
  });

  it('reads the diff3 base and CRLF files', () => {
    const d3 = '<<<<<<< ours\r\nA\r\n||||||| base\r\nO\r\n=======\r\nB\r\n>>>>>>> theirs\r\n';
    const [c] = parseConflicts(d3);
    expect(c).toMatchObject({ ours: 'A\r\n', base: 'O\r\n', theirs: 'B\r\n' });
    expect(resolveConflicts(d3, ['theirs'])).toBe('B\r\n');
  });

  it('leaves markers inside fenced code and unclosed markers as text', () => {
    const code = '```\n<<<<<<< HEAD\na\n=======\nb\n>>>>>>> x\n```\n';
    expect(countConflicts(code)).toBe(0);
    const open = '<<<<<<< HEAD\nno end\n';
    expect(countConflicts(open)).toBe(0);
    expect(parseConflicts(open)).toEqual([{ kind: 'text', text: open }]);
  });

  it('keeps both in a CRLF file with CRLF padding', () => {
    expect(resolveConflicts('<<<<<<< a\r\nA\r\n=======\r\nB\r\n>>>>>>> b\r\n', ['both'])).toBe(
      'A\r\n\r\nB\r\n',
    );
  });

  it('finds conflicts after one where both sides edit a code block', () => {
    const f = [
      '<<<<<<< HEAD',
      '```js',
      'a()',
      '=======',
      '```js',
      'b()',
      '>>>>>>> main',
      '```',
      '',
      '<<<<<<< HEAD',
      'One.',
      '=======',
      'Two.',
      '>>>>>>> main',
      '',
    ].join('\n');
    expect(countConflicts(f)).toBe(2);
    expect(resolveConflicts(f, ['ours', 'theirs'])).toBe('```js\na()\n```\n\nTwo.\n');
  });

  it('refuses the wrong number of choices or an unknown one', () => {
    expect(() => resolveConflicts(file, [])).toThrow(/1 conflicts; 0 choices/);
    expect(() => resolveConflicts(file, ['mine' as never])).toThrow(/ours, theirs or both/);
  });
});
