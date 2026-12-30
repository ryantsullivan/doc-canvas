/** POSIX path helpers for links between docs. Paths are relative to the repo root. */

function dirOf(path: string): string[] {
  const parts = path.split('/');
  parts.pop();
  return parts.filter(Boolean);
}

function normalize(parts: string[]): string[] | null {
  const out: string[] = [];
  for (const p of parts) {
    if (!p || p === '.') continue;
    if (p === '..') {
      if (!out.length) return null;
      out.pop();
    } else out.push(p);
  }
  return out;
}

/** The link to write in `from` so that it points at `to`, such as `../specs/api.md`. */
export function relativeDocPath(from: string, to: string): string {
  const a = dirOf(from);
  const b = to.split('/').filter(Boolean);
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  const up = a.slice(i).map(() => '..');
  const rel = [...up, ...b.slice(i)].join('/');
  return encodeURI(rel);
}

/**
 * The repo path a link in doc `from` points at, when it is a link to another Markdown doc in the
 * repo; null for web links, anchors in the same doc, and anything outside the repo.
 */
export function resolveDocLink(from: string, href: string): string | null {
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return null;
  const bare = trimmed.split(/[?#]/)[0] ?? '';
  let decoded: string;
  try {
    decoded = decodeURI(bare);
  } catch {
    decoded = bare;
  }
  if (!/\.md$/i.test(decoded)) return null;
  const parts = decoded.startsWith('/')
    ? decoded.split('/')
    : [...dirOf(from), ...decoded.split('/')];
  const out = normalize(parts);
  return out && out.length ? out.join('/') : null;
}
