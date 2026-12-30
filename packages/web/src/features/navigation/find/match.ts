import type { Node as PMNode } from '@tiptap/pm/model';

export interface FindOptions {
  caseSensitive: boolean;
  wholeWord: boolean;
}

export interface Match {
  from: number;
  to: number;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The regular expression for a query, or null when the query is empty. */
export function queryPattern(query: string, opts: FindOptions): RegExp | null {
  if (!query) return null;
  let source = escape(query);
  if (opts.wholeWord) source = `(?<![\\p{L}\\p{N}_])${source}(?![\\p{L}\\p{N}_])`;
  return new RegExp(source, opts.caseSensitive ? 'gu' : 'giu');
}

/**
 * Every match of the query in the doc's text blocks (paragraphs, headings, code blocks, table
 * cells…), in document order. Inline nodes that are not text count as one opaque character, so a
 * match never spans an image or a footnote reference.
 */
export function findMatches(doc: PMNode, query: string, opts: FindOptions): Match[] {
  const pattern = queryPattern(query, opts);
  if (!pattern) return [];
  const matches: Match[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    let text = '';
    node.forEach((child) => {
      text += child.isText ? (child.text ?? '') : '\uFFFC'.repeat(child.nodeSize);
    });
    pattern.lastIndex = 0;
    for (let m = pattern.exec(text); m; m = pattern.exec(text)) {
      if (m[0].length === 0) {
        pattern.lastIndex++;
        continue;
      }
      matches.push({ from: pos + 1 + m.index, to: pos + 1 + m.index + m[0].length });
    }
    return false;
  });
  return matches;
}

/** The index of the first match at or after `pos`, wrapping to the first match. */
export function matchIndexFrom(matches: Match[], pos: number): number {
  if (!matches.length) return -1;
  const i = matches.findIndex((m) => m.from >= pos);
  return i < 0 ? 0 : i;
}
