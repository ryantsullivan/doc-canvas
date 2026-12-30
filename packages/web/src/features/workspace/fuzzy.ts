/**
 * A small fuzzy matcher for doc titles and paths: every character of the query must appear in order.
 * Matches at the start of a word and runs of consecutive characters score higher, so "prd" finds
 * "Product requirements" before "Upgrade notes".
 */
export interface FuzzyResult {
  score: number;
  /** Indexes of the matched characters in the text, for highlighting. */
  indexes: number[];
}

const boundary = /[\s/_\-.]/;

function matchWord(q: string, t: string): FuzzyResult | null {
  const indexes: number[] = [];
  let score = 0;
  let from = 0;
  let prev = -2;
  for (const ch of q) {
    // Prefer the next occurrence at a word start or right after the last match.
    let at = -1;
    for (let i = t.indexOf(ch, from); i >= 0; i = t.indexOf(ch, i + 1)) {
      if (i === 0 || boundary.test(t[i - 1] ?? '') || i === prev + 1) {
        at = i;
        break;
      }
      if (at < 0) at = i;
    }
    if (at < 0) return null;
    let s = 1;
    if (at === prev + 1) s += 4;
    if (at === 0 || boundary.test(t[at - 1] ?? '')) s += 3;
    score += s;
    indexes.push(at);
    prev = at;
    from = at + 1;
  }
  return { score, indexes };
}

/** Each word of the query must match, in any order: "plan q3" finds "Q3 plan". */
export function fuzzyMatch(query: string, text: string): FuzzyResult | null {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return { score: 0, indexes: [] };
  const t = text.toLowerCase();
  let score = 0;
  const indexes = new Set<number>();
  for (const w of words) {
    const m = matchWord(w, t);
    if (!m) return null;
    score += m.score;
    m.indexes.forEach((i) => indexes.add(i));
  }
  // Shorter texts win ties: "Plan" beats "Planning notes for the quarter" for "plan".
  score -= t.length / 100;
  return { score, indexes: [...indexes].sort((a, b) => a - b) };
}

export interface Searchable {
  title: string;
  path: string;
}

/** Filters and orders docs by how well the query matches their title (preferred) or path. */
export function fuzzyFilter<T extends Searchable>(items: T[], query: string): T[] {
  if (!query.trim()) return items;
  const scored: { item: T; score: number }[] = [];
  for (const item of items) {
    const byTitle = fuzzyMatch(query, item.title);
    const byPath = fuzzyMatch(query, item.path);
    // Words may also be split between title and path: "roadmap specs".
    const byBoth = fuzzyMatch(query, `${item.title} ${item.path}`);
    const score = Math.max(
      byTitle ? byTitle.score + 2 : -Infinity,
      byPath?.score ?? -Infinity,
      byBoth ? byBoth.score - 1 : -Infinity,
    );
    if (score > -Infinity) scored.push({ item, score });
  }
  return scored.sort((a, b) => b.score - a.score).map((s) => s.item);
}
