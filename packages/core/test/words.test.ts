import { expect, it } from 'vitest';
import { countWords, parseMarkdown, plainText } from '../src';

it('counts words as a person does', () => {
  // The same cases as in the engine (`words.rs`).
  for (const [text, count] of [
    ['', 0],
    ["It's 3.5 well-known — words.", 4],
    ["one--two, 'three' four.", 4],
    ['Für 日本語 ²', 3],
  ] as const)
    expect(countWords(text), text).toBe(count);
});

it('does not run the words of two blocks together', () => {
  const { doc } = parseMarkdown('# One\n\n- two\n- three\n\n| a | b |\n| --- | --- |\n| c | d |\n');
  expect(countWords(plainText(doc))).toBe(7);
});
