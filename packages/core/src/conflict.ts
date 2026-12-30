/**
 * Git conflict markers in a Markdown file: the canvas shows each conflict with keep mine, keep theirs
 * or keep both, and the studio writes the text that results. Markers inside fenced code are text.
 */

export type ConflictChoice = 'ours' | 'theirs' | 'both';

export interface ConflictHunk {
  kind: 'conflict';
  /** The lines between `<<<<<<<` and `=======` (or `|||||||`), each ending in a newline. */
  ours: string;
  /** The lines between `=======` and `>>>>>>>`. */
  theirs: string;
  /** The common ancestor, in diff3 style, when the file has one. */
  base?: string;
  /** What follows the markers, such as `HEAD` and `origin/main`. */
  oursLabel: string;
  theirsLabel: string;
}

export type ConflictPart = { kind: 'text'; text: string } | ConflictHunk;

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;

/**
 * Split a file into plain text and conflicts. A file whose markers do not close (a `<<<<<<<` with no
 * `>>>>>>>`) has those lines left as text. Returns parts that join back to the file exactly.
 */
export function parseConflicts(text: string): ConflictPart[] {
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const parts: ConflictPart[] = [];
  let plain = '';
  let fence: string | null = null;
  let i = 0;
  const flush = () => {
    if (plain) parts.push({ kind: 'text', text: plain });
    plain = '';
  };
  while (i < lines.length) {
    const line = lines[i]!;
    const bare = line.replace(/\r?\n$/, '');
    if (fence) {
      if (new RegExp(`^ {0,3}${fence[0]}{${fence.length},}[ \\t]*$`).test(bare)) fence = null;
      plain += line;
      i++;
      continue;
    }
    const open = FENCE_OPEN.exec(bare);
    if (open) {
      fence = open[1]!;
      plain += line;
      i++;
      continue;
    }
    if (/^<{7}(?: |$)/.test(bare)) {
      const hunk = readHunk(lines, i);
      if (hunk) {
        flush();
        parts.push(hunk.hunk);
        i = hunk.next;
        // A side may open or close a code fence (both edited a code block): carry on in the state
        // the kept text leaves, taking mine, as the file reads with mine kept.
        fence = fenceAfter(hunk.hunk.ours, fence);
        continue;
      }
    }
    plain += line;
    i++;
  }
  flush();
  return parts;
}

/** The open fence (or null) after `text`, starting from `fence`. */
function fenceAfter(text: string, fence: string | null): string | null {
  for (const line of text.split(/\r?\n/)) {
    if (fence) {
      if (new RegExp(`^ {0,3}${fence[0]}{${fence.length},}[ \\t]*$`).test(line)) fence = null;
    } else {
      const open = FENCE_OPEN.exec(line);
      if (open) fence = open[1]!;
    }
  }
  return fence;
}

function readHunk(lines: string[], start: number): { hunk: ConflictHunk; next: number } | null {
  const label = (l: string) =>
    l
      .replace(/\r?\n$/, '')
      .slice(8)
      .trim();
  const oursLabel = label(lines[start]!);
  let section: 'ours' | 'base' | 'theirs' = 'ours';
  const acc = { ours: '', base: '', theirs: '' };
  let hasBase = false;
  for (let j = start + 1; j < lines.length; j++) {
    const bare = lines[j]!.replace(/\r?\n$/, '');
    if (section === 'ours' && /^\|{7}(?: |$)/.test(bare)) {
      section = 'base';
      hasBase = true;
      continue;
    }
    if (section !== 'theirs' && /^={7}$/.test(bare)) {
      section = 'theirs';
      continue;
    }
    if (section === 'theirs' && /^>{7}(?: |$)/.test(bare)) {
      return {
        hunk: {
          kind: 'conflict',
          ours: acc.ours,
          theirs: acc.theirs,
          ...(hasBase ? { base: acc.base } : {}),
          oursLabel,
          theirsLabel: label(lines[j]!),
        },
        next: j + 1,
      };
    }
    // A second opening marker before this one closes: not a well-formed conflict.
    if (/^<{7}(?: |$)/.test(bare)) return null;
    acc[section] += lines[j]!;
  }
  return null;
}

/**
 * The file with each conflict replaced by the chosen side, in order. `both` keeps mine, then theirs.
 * Throws when the number of choices does not match the number of conflicts.
 */
export function resolveConflicts(text: string, choices: readonly ConflictChoice[]): string {
  const parts = parseConflicts(text);
  const n = parts.filter((p) => p.kind === 'conflict').length;
  if (choices.length !== n)
    throw new RangeError(`The file has ${n} conflicts; ${choices.length} choices were given.`);
  let k = 0;
  return parts
    .map((p) => {
      if (p.kind === 'text') return p.text;
      const c = choices[k++];
      if (c === 'ours') return p.ours;
      if (c === 'theirs') return p.theirs;
      if (c === 'both') return joinBoth(p.ours, p.theirs);
      throw new RangeError(`A choice is ours, theirs or both, not ${String(c)}.`);
    })
    .join('');
}

/** Mine then theirs, with a blank line between when both are text, so two paragraphs stay two. */
function joinBoth(ours: string, theirs: string): string {
  if (!ours.trim() || !theirs.trim()) return ours + theirs;
  // Pad in the file's own line ending.
  const nl = /\r\n/.test(ours + theirs) ? '\r\n' : '\n';
  const a = ours.endsWith('\n') ? ours : ours + nl;
  return /\n[ \t]*\r?\n$/.test(a) || /^[ \t]*\r?\n/.test(theirs) ? a + theirs : a + nl + theirs;
}
