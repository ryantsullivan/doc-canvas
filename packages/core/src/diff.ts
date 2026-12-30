/** A stretch of one list that another has in its place. */
export interface Hunk {
  bStart: number;
  bEnd: number;
  dStart: number;
  dEnd: number;
}

/** Regions where `a` and `b` differ, between their longest common subsequence. */
export function diffHunks(a: string[], b: string[]): Hunk[] {
  const pairs = lcs(a, b);
  const hunks: Hunk[] = [];
  let i = 0;
  let j = 0;
  for (const [pi, pj] of [...pairs, [a.length, b.length] as [number, number]]) {
    if (pi > i || pj > j) hunks.push({ bStart: i, bEnd: pi, dStart: j, dEnd: pj });
    i = pi + 1;
    j = pj + 1;
  }
  return hunks;
}

/** Longest common subsequence as index pairs, with common prefix and suffix trimmed first. */
export function lcs(a: string[], b: string[]): [number, number][] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const n = endA - start;
  const m = endB - start;
  const table: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let x = n - 1; x >= 0; x--) {
    for (let y = m - 1; y >= 0; y--) {
      table[x]![y] =
        a[start + x] === b[start + y]
          ? table[x + 1]![y + 1]! + 1
          : Math.max(table[x + 1]![y]!, table[x]![y + 1]!);
    }
  }
  const pairs: [number, number][] = [];
  for (let k = 0; k < start; k++) pairs.push([k, k]);
  let x = 0;
  let y = 0;
  while (x < n && y < m) {
    if (a[start + x] === b[start + y]) {
      pairs.push([start + x, start + y]);
      x++;
      y++;
    } else if (table[x + 1]![y]! >= table[x]![y + 1]!) x++;
    else y++;
  }
  for (let k = 0; k < a.length - endA; k++) pairs.push([endA + k, endB + k]);
  return pairs;
}
