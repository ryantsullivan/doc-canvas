import { countWords } from '@doc-canvas/core';

/** Words a minute for reading time, a common figure for adult readers of prose. */
export const WORDS_PER_MINUTE = 230;

export interface Counts {
  words: number;
  characters: number;
  /** Whole minutes, at least 1 when there is any text. */
  minutes: number;
}

export function countText(text: string): Counts {
  const words = countWords(text);
  const characters = [...text.replace(/\n/g, '')].length;
  const minutes = words === 0 ? 0 : Math.max(1, Math.round(words / WORDS_PER_MINUTE));
  return { words, characters, minutes };
}

const plural = (n: number, one: string, many: string) =>
  `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

export function formatWords(n: number): string {
  return plural(n, 'word', 'words');
}

export function formatCharacters(n: number): string {
  return plural(n, 'character', 'characters');
}

export function formatReadingTime(minutes: number): string {
  return minutes === 0 ? 'No reading time' : `${String(minutes)} min read`;
}
