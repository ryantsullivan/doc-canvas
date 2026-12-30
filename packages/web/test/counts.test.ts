import { describe, expect, it } from 'vitest';
import {
  countText,
  formatCharacters,
  formatReadingTime,
  formatWords,
} from '../src/features/status/counts';
import { claudeEditMessage } from '../src/features/presence/announce';

describe('countText', () => {
  it('counts words, characters and reading time', () => {
    expect(countText('Hello, world. It’s 10.5 percent.')).toEqual({
      words: 5,
      characters: 32,
      minutes: 1,
    });
  });
  it('treats empty text as nothing to read', () => {
    expect(countText('  \n ')).toEqual({ words: 0, characters: 3, minutes: 0 });
  });
  it('rounds reading time at 230 words a minute', () => {
    expect(countText('word '.repeat(690)).minutes).toBe(3);
    expect(countText('word '.repeat(100)).minutes).toBe(1);
  });
  it('does not count line breaks as characters', () => {
    expect(countText('ab\ncd').characters).toBe(4);
  });
});

describe('formatting', () => {
  it('says the counts in words', () => {
    expect(formatWords(1)).toBe('1 word');
    expect(formatWords(1200)).toBe('1,200 words');
    expect(formatCharacters(2)).toBe('2 characters');
    expect(formatReadingTime(0)).toBe('No reading time');
    expect(formatReadingTime(4)).toBe('4 min read');
  });
});

describe('claudeEditMessage', () => {
  it('names the sections Claude edited', () => {
    expect(claudeEditMessage([null])).toBe('The AI edited the document.');
    expect(claudeEditMessage(['Risks', 'Risks'])).toBe('The AI edited “Risks”.');
    expect(claudeEditMessage(['Risks', 'Goals'])).toBe('The AI edited “Risks” and “Goals”.');
    expect(claudeEditMessage(['A', 'B', 'C'])).toBe('The AI edited 3 sections.');
  });
});
