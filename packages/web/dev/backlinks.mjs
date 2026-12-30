// Backlinks for the dev server: every doc whose Markdown links to the target doc, with the line the
// link sits on. The studio does the same over the repo; here the docs are the rooms and dev/docs.
import path from 'node:path';

const LINK = /\[([^\]\n]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;

/** The repo path a link in `from` points at, or null for web links and anchors. */
export function resolveLink(from, href) {
  if (!href || href.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//'))
    return null;
  let bare = href.split(/[?#]/)[0];
  try {
    bare = decodeURI(bare);
  } catch {
    // Keep the raw link.
  }
  if (!/\.md$/i.test(bare)) return null;
  const joined = bare.startsWith('/')
    ? path.posix.normalize(bare.slice(1))
    : path.posix.join(path.posix.dirname(from), bare);
  return joined.startsWith('..') ? null : joined;
}

/** Plain text of a Markdown line, for the snippet under each backlink. */
function snippet(line) {
  return line
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}\s+|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+|>\s?)/, '')
    .replace(/[*_~`]/g, '')
    .trim()
    .slice(0, 200);
}

/**
 * @param {string} target
 * @param {{ path: string, markdown: string, title: string }[]} docs
 */
export function findBacklinks(target, docs) {
  const out = [];
  for (const doc of docs) {
    if (doc.path === target) continue;
    const lines = doc.markdown.split('\n');
    const hit = lines.find((line) =>
      [...line.matchAll(LINK)].some((m) => resolveLink(doc.path, m[2]) === target),
    );
    if (hit !== undefined) out.push({ path: doc.path, title: doc.title, text: snippet(hit) });
  }
  return out;
}
