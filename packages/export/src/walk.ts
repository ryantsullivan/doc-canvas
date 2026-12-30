import type { CommentThread, PMMark, PMNode } from '@doc-canvas/core';
import { wholeBlockHidden } from './nodes.js';
import { htmlHeadings, htmlTokens, LinkNesting, sanitizeHtml, sanitizeTag } from './sanitize.js';

/** Child indices from the doc root down to a node: `[3, 0, 1]` is the doc's 4th block, 1st child, 2nd child. */
export type NodePath = number[];

/** Visit every node depth first, parents before children. Return `false` to skip a node's children. */
export function walk(
  node: PMNode,
  visit: (node: PMNode, path: NodePath, parent: PMNode | null) => boolean | void,
  path: NodePath = [],
  parent: PMNode | null = null,
): void {
  if (visit(node, path, parent) === false) return;
  node.content?.forEach((child, i) => walk(child, visit, [...path, i], node));
}

/** Plain text of a node: text as written, hard breaks as new lines, atoms as nothing. */
export function plainText(node: PMNode): string {
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'hardBreak') return '\n';
  if (node.type === 'inlineMath') return String(node.attrs?.latex ?? '');
  if (node.type === 'rawInline') return String(node.attrs?.source ?? '');
  const parts = (node.content ?? []).map(plainText);
  return isTextBlock(node.type) ? parts.join('') : parts.join('\n');
}

/** Nodes whose children are inline content. */
export function isTextBlock(type: string): boolean {
  return (
    type === 'paragraph' || type === 'heading' || type === 'codeBlock' || type === 'detailsSummary'
  );
}

export function markOf(node: PMNode, type: string): PMMark | undefined {
  return node.marks?.find((m) => m.type === type);
}

/** The doc's title: frontmatter `title`, else the first level-1 heading, else the file name. */
export function docTitle(
  doc: PMNode,
  frontmatter: string | null | undefined,
  path: string,
): string {
  // The line is read whole and trimmed after: a lazy match with `\s*$` slows down on long runs of spaces.
  const fm = frontmatter?.match(/^title:(.*)$/m)?.[1]?.trim();
  if (fm) return fm.replace(/^(['"])(.*)\1$/, '$2');
  const h1 = doc.content?.find((n) => n.type === 'heading' && n.attrs?.level === 1);
  if (h1) return plainText(h1).trim();
  const base = path.split('/').pop() ?? path;
  return base.replace(/\.md$/i, '');
}

/**
 * Which parts of a doc a reader sees, for slugs of a doc as an export shows it: a block left out
 * takes no slug (its headings give `''`, so the list stays one entry per heading), and text left
 * out adds nothing to its heading's slug.
 */
export interface SlugView {
  hiddenBlock?: (node: PMNode) => boolean;
  hiddenText?: (node: PMNode) => boolean;
}

/**
 * GitHub's heading anchors: lower case, punctuation dropped, spaces to hyphens, repeats numbered
 * `-1`, `-2`. Matching the git host means a `#section` link works the same in both places.
 */
export function headingSlugs(doc: PMNode, view: SlugView = {}): string[] {
  // The git host shows a footnote marker as its number, in order of first reference. Markers the
  // view leaves out are not counted, so the numbers match the doc as it is shown.
  const ordinals = new Map<string, number>();
  walk(doc, (node) => {
    if (view.hiddenBlock?.(node)) return false;
    if (node.type === 'footnoteRef' && view.hiddenText?.(node)) return;
    const label =
      node.type === 'footnoteRef' ? normalizeLabel(String(node.attrs?.label ?? '')) : null;
    if (label !== null && !ordinals.has(label)) ordinals.set(label, ordinals.size + 1);
  });
  const taken = new Set<string>();
  const out: string[] = [];
  const push = (text: string) => {
    const base = slugify(text);
    // As github-slugger: number repeats, and skip a number another heading already took.
    let slug = base;
    for (let n = 1; taken.has(slug); n++) slug = `${base}-${n}`;
    taken.add(slug);
    out.push(slug);
  };
  walk(doc, (node) => {
    if (view.hiddenBlock?.(node)) {
      // Left out: its headings keep their place in the list but take no slug.
      for (let k = countHeadings(node); k > 0; k--) out.push('');
      return false;
    }
    // The git host gives headings written as HTML (`<h2>Foo</h2>`) anchors too, in document order.
    if (node.type === 'rawBlock' && node.attrs?.format === 'html') {
      for (const h of htmlHeadings(String(node.attrs.source ?? ''))) push(h.text);
      return false;
    }
    if (node.type !== 'heading') return;
    push(headingText(node, ordinals, view.hiddenText));
    return false;
  });
  return out;
}

/** The doc as its file has it, for {@link headingSlugs}: open suggestions to add something are left out. */
export function writtenView(): SlugView {
  const hiddenText = (n: PMNode) => !!n.marks?.some((m) => m.type === 'suggestionInsert');
  const added = (n: PMNode) =>
    ((n.attrs?.suggestion as { kind?: string } | null | undefined)?.kind ?? 'delete') !== 'delete';
  return { hiddenText, hiddenBlock: wholeBlockHidden(added, hiddenText) };
}

/** How many headings a node holds, itself included, as {@link headingSlugs} counts them. */
export function countHeadings(node: PMNode): number {
  let n = 0;
  walk(node, (c) => {
    if (c.type === 'rawBlock' && c.attrs?.format === 'html') {
      n += htmlHeadings(String(c.attrs.source ?? '')).length;
      return false;
    }
    if (c.type !== 'heading') return;
    n++;
    return false;
  });
  return n;
}

/** A heading's text as the git host sees it: raw HTML tags dropped, their text kept. */
function headingText(
  node: PMNode,
  ordinals: Map<string, number>,
  hiddenText?: (node: PMNode) => boolean,
): string {
  if (hiddenText?.(node)) return '';
  // The git host renders a footnote marker's number into the heading, and so into its anchor.
  if (node.type === 'footnoteRef')
    return String(ordinals.get(normalizeLabel(String(node.attrs?.label ?? ''))) ?? '');
  if (node.type === 'rawInline' && node.attrs?.format === 'html') {
    // Comments show nothing, so they add nothing to the anchor.
    return htmlTokens(String(node.attrs.source ?? ''))
      .filter((t) => !t.tag)
      .map((t) => t.text)
      .join('');
  }
  if (node.type === 'rawInline') {
    // The anchor uses the rendered text: images add nothing, a reference link adds its text.
    return String(node.attrs?.source ?? '')
      .replace(/!\[[^[\]]*\](?:\([^()]*\)|\[[^[\]]*\])?/g, '')
      .replace(/\[([^[\]]*)\](?:\[[^[\]]*\])?/g, '$1');
  }
  if (node.type === 'text' || node.type === 'hardBreak' || !node.content) return plainText(node);
  return node.content.map((c) => headingText(c, ordinals, hiddenText)).join('');
}

/** Every anchor a link can target in a doc: heading slugs plus the raw HTML ids the HTML copy writes. */
export function docAnchors(doc: PMNode): string[] {
  // Raw HTML ids are claimed as the HTML copy claims them, in document order and by the same rules
  // (allowed tags only, plain tokens, never a heading's slug or an earlier id), so a link `check`
  // accepts is a link that lands in the copy.
  // Slugs are unique and raw ids are only ever claimed new, so the set lists the slugs first and
  // then each id still claimed, in the order it was claimed.
  const ids = new Set(headingSlugs(doc));
  walk(doc, (node) => {
    if (isTextBlock(node.type)) {
      inlineAnchors(node.content ?? [], ids);
      return false;
    }
    if (node.type !== 'rawBlock' || node.attrs?.format !== 'html') return;
    sanitizeHtml(String(node.attrs.source ?? ''), { image: keepSrc, ids });
    return false;
  });
  return [...ids];
}

/**
 * The ids the raw tags of one line of text claim, as the copy writes them: an `<a>` inside a link,
 * Markdown or raw, is shown as text and claims none. Tags opened inside a Markdown link close there.
 */
function inlineAnchors(nodes: PMNode[], ids: Set<string>): void {
  const open: string[] = [];
  const links = new LinkNesting();
  for (const node of nodes) {
    if (node.type !== 'rawInline' || node.attrs?.format !== 'html') continue;
    const inLink = (node.marks ?? []).some((m) => m.type === 'link');
    const tag = sanitizeTag(String(node.attrs.source ?? ''), { image: keepSrc, inline: true, ids });
    if (!tag) continue;
    if (tag.name === 'a' && links.asText(tag.kind, inLink || open.includes('a'))) {
      if (tag.id) ids.delete(tag.id);
      continue;
    }
    if (inLink) continue;
    if (tag.kind === 'open') open.push(tag.name);
    else if (tag.kind === 'close') {
      const at = open.lastIndexOf(tag.name);
      if (at >= 0) open.length = at;
    }
  }
}

/** Image sources as written: only the ids a tag claims are read here. */
const keepSrc = (src: string) => src;

export function slugify(text: string): string {
  // As github-slugger: no trimming, so a heading ending in an image keeps its trailing hyphen.
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '')
    .replace(/ /g, '-');
}

/** Resolve `href` against the doc at `docPath` (both POSIX, repo relative). Null when it leaves the repo. */
export function resolveRepoPath(docPath: string, href: string): string | null {
  const base = href.startsWith('/') ? [] : docPath.split('/').slice(0, -1);
  const parts = [...base];
  for (const seg of href.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (parts.length === 0) return null;
      parts.pop();
    } else parts.push(seg);
  }
  return parts.join('/');
}

/** True for `https:`, `mailto:`, `//host` and other links that do not point into the repo. */
export function isExternal(href: string): boolean {
  // One letter before the colon is a Windows drive (`D:/x`), not a scheme.
  return /^[a-z][a-z0-9+.-]+:/i.test(href) || href.startsWith('//');
}

/** Split `a/b.md?x#part` into the path (decoded) and the fragment. */
export function splitHref(href: string): { path: string; hash: string | null } {
  const hashAt = href.indexOf('#');
  const hash = hashAt >= 0 ? href.slice(hashAt + 1) : null;
  let path = hashAt >= 0 ? href.slice(0, hashAt) : href;
  const q = path.indexOf('?');
  if (q >= 0) path = path.slice(0, q);
  return { path: decodeEscapes(path), hash: hash === null ? null : decodeEscapes(hash) };
}

/** Decodes each valid `%XX` run on its own; a malformed one is kept as written. */
export function decodeEscapes(s: string): string {
  return s.replace(/(?:%[0-9A-Fa-f]{2})+/g, (m) => {
    try {
      return decodeURIComponent(m);
    } catch {
      return m;
    }
  });
}

/** A link or note label as CommonMark matches it: case and runs of white space do not count. */
export function normalizeLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** A link reference definition: its label as written, its url and its title, if any. */
export interface RefDef {
  label: string;
  url: string;
  title: string | null;
}

/**
 * Every link reference definition kept as raw Markdown, wherever it sits in the doc, by normalized
 * label. The first one wins, as CommonMark has it.
 */
export function docRefDefs(doc: PMNode): Map<string, { url: string; title: string | null }> {
  const refs = new Map<string, { url: string; title: string | null }>();
  const visit = (n: PMNode) => {
    if (n.type === 'rawBlock' && n.attrs?.format === 'markdown') {
      // Read line by line, so no source can make it slow.
      for (const d of scanRefDefs(String(n.attrs.source ?? '')).defs) {
        const key = normalizeLabel(d.label);
        if (!refs.has(key)) refs.set(key, { url: d.url, title: d.title });
      }
    }
    n.content?.forEach(visit);
  };
  visit(doc);
  return refs;
}

/** The diagram part a thread is on, when it is on one. */
export function partOf(t: CommentThread): { diagram: string; name: string; text?: string } | null {
  const part = t.anchor?.part;
  return part && typeof part.diagram === 'string' && part.diagram && typeof part.name === 'string'
    ? part
    : null;
}

/** The start of a link reference definition, `[label]:`, and what follows it on the line. */
const REF_HEAD = /^ {0,3}\[([^\]^][^\]]*)\]:(.*)$/;
/** A destination with an optional title, on text already trimmed. */
const REF_DEST = /^<?([^\s<>]+)>?(?:\s+("[^"]*"|'[^']*'|\([^)]*\)))?$/;
/** A title on its own line, on text already trimmed. */
const REF_TITLE = /^(?:"[^"]*"|'[^']*'|\([^)]*\))$/;

/**
 * Reads the link reference definitions in raw Markdown, line by line: `[label]: url "title"`,
 * with the url or the title allowed on the line after. Returns the definitions and the source
 * with exactly those lines taken out, so what is read and what is hidden always agree.
 */
export function scanRefDefs(source: string): { defs: RefDef[]; rest: string } {
  const defs: RefDef[] = [];
  const kept: string[] = [];
  const lines = source.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const head = REF_HEAD.exec(line);
    if (!head) {
      kept.push(line);
      continue;
    }
    let tail = head[2]!.trim();
    let used = 0;
    if (!tail && i + 1 < lines.length && lines[i + 1]!.trim()) {
      tail = lines[i + 1]!.trim();
      used = 1;
    }
    const dest = REF_DEST.exec(tail);
    if (!dest) {
      kept.push(line);
      continue;
    }
    i += used;
    let title = dest[2] ?? null;
    // A title may sit on the next line when none was given.
    if (!title && i + 1 < lines.length && REF_TITLE.test(lines[i + 1]!.trim())) {
      title = lines[i + 1]!.trim();
      i++;
    }
    defs.push({
      label: head[1]!,
      url: dest[1]!,
      title: title === null ? null : title.slice(1, -1),
    });
  }
  return { defs, rest: kept.join('\n') };
}
