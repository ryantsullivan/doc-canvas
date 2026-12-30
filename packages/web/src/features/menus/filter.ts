/**
 * A small fuzzy filter for the slash menu: a title that starts with the query ranks first, then a word
 * that starts with it, then a keyword, then a title that contains the letters in order.
 */

export interface Filterable {
  title: string;
  keywords?: readonly string[];
}

export function scoreItem(item: Filterable, query: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  const title = item.title.toLowerCase();
  if (title.startsWith(q)) return 100 - title.length / 100;
  if (title.split(/[\s-]+/).some((w) => w.startsWith(q))) return 80;
  if (title.includes(q)) return 70;
  const words = (item.keywords ?? []).map((k) => k.toLowerCase());
  if (words.some((k) => k.startsWith(q))) return 60;
  if (words.some((k) => k.includes(q))) return 50;
  const parts = q.split(/\s+/);
  if (parts.length > 1) {
    const titleWords = title.split(/[\s:-]+/);
    const all = [...titleWords, ...words.flatMap((k) => k.split(/\s+/))];
    if (parts.every((p) => all.some((w) => w.startsWith(p)))) return 40;
  }
  if (isSubsequence(q.replace(/\s+/g, ''), title)) return 30;
  return 0;
}

function isSubsequence(needle: string, hay: string): boolean {
  let i = 0;
  for (const ch of hay) if (ch === needle[i]) i++;
  return i === needle.length;
}

/** Keeps the items that match, best first; with no query, keeps them all in their order. */
export function filterItems<T extends Filterable>(items: readonly T[], query: string): T[] {
  if (!query.trim()) return [...items];
  return items
    .map((item, index) => ({ item, index, score: scoreItem(item, query) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((x) => x.item);
}
