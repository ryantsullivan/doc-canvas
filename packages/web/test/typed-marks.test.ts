import { describe, expect, it } from 'vitest';
import { between } from '../src/features/menus/typedMarks';

describe('marks made by typing', () => {
  it.each([
    ['**', 'so **bold**', 'bold'],
    ['*', '*one word*', 'one word'],
    ['==', 'a ==b c==', 'b c'],
    ['_', 'x _y_', 'y'],
    ['~~', '~~gone~~', 'gone'],
  ])('%s makes a mark of %s', (signs, text, words) => {
    expect(between(signs).exec(text)?.[2]).toBe(words);
  });
  it.each([
    ['*', '5 * 3 *'],
    ['*', '5 *3 *'],
    ['**', '2 ** 3 **'],
    ['==', 'if a == b and c =='],
    ['_', 'snake_case_'],
    ['~~', 'about ~~ 5 ~~'],
  ])('%s leaves %s alone', (signs, text) => {
    expect(between(signs).test(text)).toBe(false);
  });
  it('finds several in what is pasted', () => {
    expect('*a* and *b c*, 5 * 3 * 2'.match(between('*', 'g'))).toEqual(['*a*', ' *b c*']);
  });
});
