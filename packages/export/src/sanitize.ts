/**
 * A small allowlist sanitizer for the raw HTML a Markdown file may hold. It runs in Node, with no DOM:
 * tags on the list are rebuilt from their allowed attributes, every other tag is shown as text, and
 * comments are dropped. Nothing it emits can run script or load anything from the network.
 */

/** Tags that may sit inside a line of text. An inline raw node may hold only these. */
const INLINE: Record<string, readonly string[]> = {
  a: ['href', 'title'],
  abbr: ['title'],
  b: [],
  br: [],
  code: [],
  em: [],
  i: [],
  img: ['src', 'alt', 'width', 'height', 'title'],
  kbd: [],
  s: [],
  small: [],
  span: [],
  strong: [],
  sub: [],
  sup: [],
  u: [],
};

/** Structural tags an HTML block may also hold. No event handlers, no style, nothing that loads. */
const BLOCK: Record<string, readonly string[]> = {
  address: [],
  article: [],
  aside: [],
  blockquote: [],
  caption: [],
  dd: [],
  details: ['open'],
  div: ['align'],
  dl: [],
  dt: [],
  figcaption: [],
  figure: [],
  footer: [],
  h1: ['align'],
  h2: ['align'],
  h3: ['align'],
  h4: ['align'],
  h5: ['align'],
  h6: ['align'],
  header: [],
  hgroup: [],
  hr: [],
  li: [],
  main: [],
  nav: [],
  ol: ['start'],
  p: ['align'],
  picture: [],
  pre: [],
  section: [],
  source: ['srcset', 'media', 'type'],
  summary: [],
  table: [],
  tbody: [],
  td: ['align', 'colspan', 'rowspan'],
  tfoot: [],
  th: ['align', 'colspan', 'rowspan'],
  thead: [],
  tr: [],
  ul: [],
};

const ALLOWED: Record<string, readonly string[]> = { ...INLINE, ...BLOCK };

const VOID = new Set(['br', 'hr', 'img', 'source']);
const HEADING = /^h[1-6]$/;

export interface SanitizeOptions {
  /** Maps an image `src` to the URL to use (a data URI), or null to leave the image out. */
  image?: (src: string) => string | null;
  /** Ids for the headings of the fragment, in order, so links to them land. */
  headingIds?: readonly string[];
  /** Keep only tags that may sit inside a line of text. */
  inline?: boolean;
  /**
   * Ids already used on the page. A raw `id`, or an `a` element's `name`, is kept as the element's id
   * when it is a plain token not yet taken, and is then added here, so in-page links to it land.
   */
  ids?: Set<string>;
}

/**
 * Ids the export gives its own elements, every one of them `dc:…`, `fn:…` or `fnref:…` (the page,
 * the review script and the notes); raw HTML may not take them. They hold a colon, which no heading
 * slug can, so a heading never takes one of them either.
 */
const OWN_ID = /^(?:dc|fn|fnref):/i;
const ID_TOKEN = /^[\p{L}\p{N}_][\p{L}\p{N}_.:-]{0,127}$/u;

/** The id to write for a raw `id` or `name`, or null when it is unsafe or already taken. */
function claimId(value: string, ids: Set<string> | undefined): string | null {
  if (!ids || !ID_TOKEN.test(value) || OWN_ID.test(value) || ids.has(value)) return null;
  ids.add(value);
  return value;
}

export interface SanitizedTag {
  kind: 'open' | 'close' | 'void';
  name: string;
  html: string;
  /** The id this tag claimed and writes, if any. */
  id?: string;
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** A link target that is safe to keep: web, mail, in-page or relative. Null for anything else. */
export function safeHref(href: string): string | null {
  const h = href.trim();
  if (/^(?:https?:|mailto:)/i.test(h)) return h;
  if (/^[a-z][a-z0-9+.-]*:/i.test(h) || h.startsWith('//')) return null;
  // Relative, `#part` or `/path`. Control characters could hide a scheme, so they are not allowed.
  if ([...h].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)) return null;
  // Browsers read `\` as `/` in the path, so `\\host\share` or `/\host` would reach another host.
  const path = h.split(/[?#]/)[0]!;
  return path.includes('\\') ? null : h;
}

interface ParsedTag {
  close: boolean;
  name: string;
  attrs: { key: string; value: string | undefined }[];
  selfClose: boolean;
}

const SPACE = /\s/;

/**
 * Reads one whole tag, `<name attr="v" …>` or `</name>`, in a single pass, so no input can make it
 * slow. As browsers read it, a tag name follows `<` or `</` at once: `a < b > c` is text, not `<b>`.
 * Null when the source is not exactly one tag.
 */
function parseTag(source: string): ParsedTag | null {
  const s = source;
  const n = s.length;
  if (s[0] !== '<' || s[n - 1] !== '>') return null;
  let i = 1;
  const close = s[i] === '/';
  if (close) i++;
  const nameStart = i;
  if (!/[a-zA-Z]/.test(s[i] ?? '')) return null;
  while (i < n && /[a-zA-Z0-9-]/.test(s[i]!)) i++;
  const name = s.slice(nameStart, i);
  const attrs: ParsedTag['attrs'] = [];
  const end = n - 1;
  for (;;) {
    const before = i;
    while (i < end && SPACE.test(s[i]!)) i++;
    if (i === end) return { close, name, attrs, selfClose: false };
    if (s[i] === '/') {
      // `/` may only close the tag: `<br/>` or `<br />`.
      i++;
      while (i < end && SPACE.test(s[i]!)) i++;
      return i === end ? { close, name, attrs, selfClose: true } : null;
    }
    // Each attribute stands apart from the one before it.
    if (i === before) return null;
    const keyStart = i;
    while (i < end && !SPACE.test(s[i]!) && !'=/>'.includes(s[i]!)) i++;
    if (i === keyStart) return null;
    const key = s.slice(keyStart, i);
    let j = i;
    while (j < end && SPACE.test(s[j]!)) j++;
    if (s[j] !== '=') {
      attrs.push({ key, value: undefined });
      continue;
    }
    j++;
    while (j < end && SPACE.test(s[j]!)) j++;
    const q = s[j];
    if (q === '"' || q === "'") {
      const shut = s.indexOf(q, j + 1);
      if (shut < 0 || shut >= end) return null;
      attrs.push({ key, value: s.slice(j + 1, shut) });
      i = shut + 1;
    } else {
      const valueStart = j;
      while (j < end && !SPACE.test(s[j]!) && s[j] !== '>') j++;
      if (j === valueStart) return null;
      attrs.push({ key, value: s.slice(valueStart, j) });
      i = j;
    }
  }
}

/** A piece of raw HTML: a run of text, or one whole tag, and where it starts. */
export interface HtmlToken {
  tag: boolean;
  at: number;
  text: string;
}

/**
 * Where a tag whose name starts at `from` ends: just past the first `>` outside a quoted
 * attribute value, or -1 when it never ends before `limit`.
 */
export function tagEnd(s: string, from: number, limit = s.length, dead?: Uint8Array): number {
  // `dead` marks the places outside a quote from which a tag was already found not to end. The scan
  // from any of them goes the same way, so a later tag that reaches one stops there.
  const seen: number[] = [];
  const fail = () => {
    if (dead) for (const k of seen) dead[k] = 1;
    return -1;
  };
  let k = from;
  while (k < limit) {
    if (dead) {
      if (dead[k]) return fail();
      seen.push(k);
    }
    const c = s[k]!;
    if (c === '>') return k + 1;
    if (c === '=') {
      k++;
      while (k < limit && SPACE.test(s[k]!)) k++;
      const q = s[k];
      if (q === '"' || q === "'") {
        const shut = s.indexOf(q, k + 1);
        if (shut < 0 || shut >= limit) return fail();
        k = shut + 1;
      }
      continue;
    }
    k++;
  }
  return fail();
}

/**
 * Raw HTML split into text and tags, as a browser reads it. A tag starts at `<` followed at once by
 * a letter, or by `/` and a letter, and ends at the first `>` outside a quoted attribute value, so
 * `<img alt="a > b">` is one tag. A tag that never ends takes the rest of the source, as a browser
 * reads it; here that rest is text. One pass, never looking back, so no input can make it slow.
 */
export function tokenizeHtml(
  source: string,
  options: {
    /** Read on after a tag that never ends, its `<` as text, so the tags after it still count. */
    resume?: boolean;
    /** Markdown: a tag cannot run past the blank line that ends its paragraph. */
    paragraphs?: boolean;
  } = {},
): HtmlToken[] {
  const s = source;
  const n = s.length;
  const dead = options.resume ? new Uint8Array(n + 1) : undefined;
  // The end of the paragraph holding `i`, found with a pointer that only moves forward.
  const blank = /\n[ \t]*\n/g;
  let paraEnd = -1;
  const limitAt = (i: number) => {
    if (!options.paragraphs) return n;
    if (paraEnd < i) {
      blank.lastIndex = i;
      const b = blank.exec(s);
      paraEnd = b ? b.index : n;
    }
    return paraEnd;
  };
  const out: HtmlToken[] = [];
  let textAt = 0;
  const text = (to: number) => {
    if (to > textAt) out.push({ tag: false, at: textAt, text: s.slice(textAt, to) });
  };
  let i = s.indexOf('<');
  while (i >= 0 && i < n) {
    const j = s[i + 1] === '/' ? i + 2 : i + 1;
    if (!/[a-zA-Z]/.test(s[j] ?? '')) {
      i = s.indexOf('<', i + 1);
      continue;
    }
    const end = tagEnd(s, j, limitAt(i), dead);
    if (end < 0) {
      if (!options.resume) break;
      // Read on after a tag that never ends: its `<` is text, and the tags after it still count.
      i = s.indexOf('<', i + 1);
      continue;
    }
    text(i);
    out.push({ tag: true, at: i, text: s.slice(i, end) });
    textAt = end;
    i = s.indexOf('<', end);
  }
  text(n);
  return out;
}

/** A tag's name in lower case and whether it closes, read from a tag token's text. */
export function tagName(tag: string): { name: string; close: boolean } {
  const close = tag[1] === '/';
  const m = /^[a-zA-Z][a-zA-Z0-9-]*/.exec(tag.slice(close ? 2 : 1));
  return { name: (m?.[0] ?? '').toLowerCase(), close };
}

/**
 * Raw `<a>` nesting, as the copy writes it: HTML allows no link inside a link, so an `<a>` opened
 * inside one is shown as text, and so is the `</a>` that closes it, leaving the outer link whole.
 */
export class LinkNesting {
  private asTextOpen = 0;
  /** Whether this `a` tag is shown as text. `insideLink`: a link is open where it stands. */
  asText(kind: SanitizedTag['kind'], insideLink: boolean): boolean {
    if (kind === 'open') {
      if (!insideLink) return false;
      this.asTextOpen++;
      return true;
    }
    if (kind === 'close' && this.asTextOpen > 0) {
      this.asTextOpen--;
      return true;
    }
    return false;
  }
}

/** One tag on its own, as an inline raw node holds it. Null when the tag is not allowed. */
export function sanitizeTag(source: string, options: SanitizeOptions = {}): SanitizedTag | null {
  const m = parseTag(source.trim());
  if (!m) return null;
  const name = m.name.toLowerCase();
  const table = options.inline ? INLINE : ALLOWED;
  // Own keys only: `<constructor>` must not find Object.prototype.constructor.
  const allowed = Object.hasOwn(table, name) ? table[name] : undefined;
  if (!allowed) return null;
  if (m.close) return VOID.has(name) ? null : { kind: 'close', name, html: `</${name}>` };
  const attrs: string[] = [];
  let anchorId: string | undefined;
  let claimed: string | undefined;
  for (const a of m.attrs) {
    const key = a.key.toLowerCase();
    if (key === 'id' || (key === 'name' && name === 'a')) {
      // One id per element: the first `id` or `name` that can be claimed.
      if (claimed !== undefined) continue;
      const id = claimId(decodeEntities(a.value ?? ''), options.ids);
      if (id === null) continue;
      claimed = id;
      if (HEADING.test(name)) anchorId = id;
      else attrs.push(` id="${escapeHtml(id)}"`);
      continue;
    }
    if (!allowed.includes(key)) continue;
    const raw = a.value ?? '';
    let value = decodeEntities(raw);
    if (key === 'href') {
      const safe = safeHref(value);
      if (safe === null) continue;
      value = safe;
    }
    if (key === 'src') {
      const url = options.image?.(value) ?? null;
      if (url === null) continue;
      value = url;
    }
    if (key === 'srcset') {
      // Only the first candidate is kept, and it goes through the same image check as `src`.
      const first = value.trim().split(',')[0]?.trim().split(/\s+/)[0] ?? '';
      const url = first ? (options.image?.(first) ?? null) : null;
      if (url === null) continue;
      value = url;
    }
    if ((key === 'width' || key === 'height') && !/^\d{1,4}%?$/.test(value)) continue;
    if ((key === 'colspan' || key === 'rowspan' || key === 'start') && !/^\d{1,4}$/.test(value))
      continue;
    if (key === 'open') value = '';
    if (key === 'align' && !/^(?:left|right|center|justify)$/i.test(value)) continue;
    // A URL is written as checked; any other value keeps the references the browser decodes.
    const url = key === 'href' || key === 'src' || key === 'srcset';
    attrs.push(` ${key}="${url || key === 'open' ? escapeHtml(value) : escapeText(raw)}"`);
  }
  // An outside link reads as one in print and sends no referrer, as a Markdown link does.
  const href = name === 'a' ? attrs.find((a) => a.startsWith(' href="')) : undefined;
  if (href && /^ href="(?:https?:|mailto:)/i.test(href)) {
    const at = attrs.findIndex((a) => a.startsWith(' class="'));
    if (at >= 0) attrs[at] = attrs[at]!.replace(/^ class="/, ' class="dc-ext ');
    else attrs.push(' class="dc-ext"');
    attrs.push(' rel="noopener noreferrer"');
  }
  const own = claimed ? { id: claimed } : {};
  if (name === 'img' && !attrs.some((a) => a.startsWith(' src='))) {
    // An image this copy cannot carry: its alt text stands in for it.
    // It keeps its id, so a link to it still lands.
    const text = m.attrs.find((a) => a.key.toLowerCase() === 'alt')?.value ?? '';
    const idAttr = claimed ? ` id="${escapeHtml(claimed)}"` : '';
    return {
      kind: 'void',
      name,
      html: text || claimed ? `<span class="dc-alt"${idAttr}>${escapeText(text)}</span>` : '',
      ...own,
    };
  }
  if (name === 'source' && !attrs.some((a) => a.startsWith(' srcset='))) {
    // Nothing is written, so the id it claimed is given back.
    if (claimed) options.ids?.delete(claimed);
    return { kind: 'void', name, html: '' };
  }
  if (name === 'img' && !attrs.some((a) => a.startsWith(' alt='))) attrs.push(' alt=""');
  // A heading keeps its slug as its id, so its own id goes on an empty anchor at its start.
  const anchor = anchorId ? `<a id="${escapeHtml(anchorId)}"></a>` : '';
  const html = `<${name}${attrs.join('')}>${anchor}`;
  if (VOID.has(name)) return { kind: 'void', name, html, ...own };
  // `<b/>` or `<div/>` is not a void element: write it opened and closed, so it wraps nothing.
  if (m.selfClose) return { kind: 'void', name, html: `${html}</${name}>`, ...own };
  return { kind: 'open', name, html, ...own };
}

/**
 * Where an HTML comment opened at `from` (the `<` of `<!--`) ends: just past its first `-->` or
 * `--!>`, as the HTML parser reads it, or the end of the string when it never closes. `<!-->` and
 * `<!--->` close at once.
 */
export function commentEnd(s: string, from: number): number {
  // One regex finds whichever closer comes first, so the scan stops there.
  COMMENT_CLOSE.lastIndex = from + 2;
  const m = COMMENT_CLOSE.exec(s);
  return m ? m.index + m[0].length : s.length;
}
const COMMENT_CLOSE = /--!?>/g;
const SCRIPT_CLOSE = /<\/script(?=[\s/>])[^<>]*>/gi;
const STYLE_CLOSE = /<\/style(?=[\s/>])[^<>]*>/gi;

/**
 * Raw HTML without what a reader never sees: comments, and script and style bodies. One pass, left
 * to right, so whichever starts first wins: a `<!--` inside a style body opens no comment, and a
 * `<script>` inside a comment opens no script. Tags are read whole, so neither opens inside a
 * quoted attribute value. A name must end where it is written: `<style-guide>` is a custom element
 * whose content is shown.
 */
export function cleanHtml(source: string): string {
  const s = source;
  const n = s.length;
  let out = '';
  let last = 0;
  let i = s.indexOf('<');
  while (i >= 0) {
    let hideTo = -1;
    let next: number;
    if (s.startsWith('<!--', i)) {
      // `<!-->` and `<!--->` close at once, and `--!>` closes too, as the HTML parser reads them.
      hideTo = commentEnd(s, i);
      next = hideTo;
    } else {
      const j = s[i + 1] === '/' ? i + 2 : i + 1;
      if (!/[a-zA-Z]/.test(s[j] ?? '')) {
        i = s.indexOf('<', i + 1);
        continue;
      }
      // A tag is read whole, quotes and all, so a `<!--` or `<script` inside an attribute value
      // opens nothing. A tag that never ends leaves the rest as text, as `tokenizeHtml` does.
      const end = tagEnd(s, j);
      if (end < 0) break;
      const name = /^(script|style)(?=[\s/>])/i.exec(s.slice(j, j + 7));
      if (j === i + 1 && name) {
        const closer = name[1]!.toLowerCase() === 'script' ? SCRIPT_CLOSE : STYLE_CLOSE;
        closer.lastIndex = end;
        const c = closer.exec(s);
        hideTo = c ? c.index + c[0].length : n;
      }
      next = hideTo >= 0 ? hideTo : end;
    }
    if (hideTo >= 0) {
      out += s.slice(last, i);
      last = hideTo;
    }
    i = next >= n ? -1 : s.indexOf('<', next);
  }
  return out + s.slice(last);
}

/**
 * The headings of an HTML fragment that get an anchor: each closed `<h1>`–`<h6>` in the cleaned
 * source, in order, with its text and where its open tag starts. Heading slugs, the renderer and the
 * sanitizer all read this one list, so they cannot disagree on which heading takes which id.
 *
 * Tags are read as `tokenizeHtml` reads them, quotes and all. Each open tag pairs with the next
 * close tag of its level, read in one pass, so many unclosed headings cannot make it slow.
 */
export function htmlHeadings(source: string | HtmlToken[]): { at: number; text: string }[] {
  const tokens = typeof source === 'string' ? htmlTokens(source) : source;
  const level = (t: HtmlToken) => {
    if (!t.tag) return null;
    const { name, close } = tagName(t.text);
    return HEADING.test(name) ? { level: name, close } : null;
  };
  const closes = new Map<string, number[]>();
  tokens.forEach((t, i) => {
    const h = level(t);
    if (!h?.close) return;
    const list = closes.get(h.level) ?? [];
    list.push(i);
    closes.set(h.level, list);
  });
  const next = new Map<string, number>();
  const out: { at: number; text: string }[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const h = level(tokens[i]!);
    if (!h || h.close) continue;
    const list = closes.get(h.level) ?? [];
    let k = next.get(h.level) ?? 0;
    while (k < list.length && list[k]! < i) k++;
    next.set(h.level, k);
    const close = list[k];
    if (close === undefined) continue;
    let body = '';
    for (let j = i + 1; j < close; j++) if (!tokens[j]!.tag) body += tokens[j]!.text;
    out.push({ at: tokens[i]!.at, text: decodeEntities(body).trim() });
    // A heading inside this one is part of its text, not a heading of its own.
    i = close;
  }
  return out;
}

/** The tokens of raw HTML once comments and script and style bodies are gone. */
export function htmlTokens(source: string): HtmlToken[] {
  return tokenizeHtml(cleanHtml(source));
}

/**
 * A fragment of raw HTML, such as an HTML block. Tags are balanced; text is escaped. It takes the
 * source, or its `htmlTokens` when the caller has already read them.
 */
export function sanitizeHtml(source: string | HtmlToken[], options: SanitizeOptions = {}): string {
  const out: string[] = [];
  const open: string[] = [];
  const openCount = new Map<string, number>();
  const tokens = typeof source === 'string' ? htmlTokens(source) : source;
  // Ids go to the headings `htmlHeadings` lists, by position, never to an unclosed one.
  const idAt = new Map<number, string>();
  htmlHeadings(tokens).forEach((h, i) => {
    const id = options.headingIds?.[i];
    if (id) idAt.set(h.at, id);
  });
  const links = new LinkNesting();
  for (const { tag: isTag, at, text: part } of tokens) {
    if (!isTag) {
      out.push(escapeText(part));
      continue;
    }
    const tag = sanitizeTag(part, options);
    if (!tag) {
      out.push(escapeHtml(part));
      continue;
    }
    if (tag.name === 'a' && links.asText(tag.kind, !!openCount.get('a'))) {
      // Shown as text, so the id it claimed is not written: give it back.
      if (tag.id) options.ids?.delete(tag.id);
      out.push(escapeHtml(part));
      continue;
    }
    if (tag.kind === 'open') {
      open.push(tag.name);
      openCount.set(tag.name, (openCount.get(tag.name) ?? 0) + 1);
      const id = HEADING.test(tag.name) ? idAt.get(at) : undefined;
      out.push(id ? tag.html.replace(/^<h[1-6]/, (h) => `${h} id="${escapeHtml(id)}"`) : tag.html);
    } else if (tag.kind === 'close') {
      // A close tag with no open element of its name is dropped without scanning the stack, so
      // many stray close tags cannot make this slow.
      if (!openCount.get(tag.name)) continue;
      const at = open.lastIndexOf(tag.name);
      while (open.length > at) {
        const name = open.pop()!;
        openCount.set(name, openCount.get(name)! - 1);
        out.push(`</${name}>`);
      }
    } else out.push(tag.html);
  }
  while (open.length) out.push(`</${open.pop()!}>`);
  return out.join('');
}

/**
 * Named references decoded here: the five XML ones, and the common ones a writer types in Markdown,
 * so heading text (and its slug) reads as the git host shows it. Any other well-formed `&name;` is
 * left for the browser to decode.
 */
// prettier-ignore
const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0',
  copy: '©', reg: '®', trade: '™', mdash: '—', ndash: '–', hellip: '…', middot: '·', bull: '•',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»',
  larr: '←', rarr: '→', uarr: '↑', darr: '↓', harr: '↔', deg: '°', times: '×', divide: '÷',
  plusmn: '±', minus: '−', ne: '≠', le: '≤', ge: '≥', euro: '€', pound: '£', yen: '¥', cent: '¢',
  sect: '§', para: '¶', dagger: '†', Dagger: '‡', ensp: '\u2002', emsp: '\u2003', thinsp: '\u2009',
};

const ENTITY = /&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]{0,31});/g;

/** One reference's text, or null when it is not one this module decodes. */
function decodeOne(e: string): string | null {
  if (e[0] !== '#') {
    // Own keys only, so `&constructor;` is not read from Object.prototype.
    if (Object.hasOwn(NAMED, e)) return NAMED[e]!;
    const lower = e.toLowerCase();
    return Object.hasOwn(NAMED, lower) ? NAMED[lower]! : null;
  }
  const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : null;
}

/** Text with the references this module knows decoded; any other is left as written. */
export function decodeEntities(s: string): string {
  return s.replace(ENTITY, (all, e: string) => decodeOne(e) ?? all);
}

/**
 * Source text written as HTML text: known references decoded and escaped again, other well-formed
 * references (`&hearts;`) kept as they are for the browser, so none shows as `&amp;hearts;`.
 */
export function escapeText(s: string): string {
  let out = '';
  let last = 0;
  for (const m of s.matchAll(ENTITY)) {
    out += escapeHtml(s.slice(last, m.index));
    const d = decodeOne(m[1]!);
    out += d === null ? (m[1]![0] === '#' ? escapeHtml(m[0]) : m[0]) : escapeHtml(d);
    last = m.index + m[0].length;
  }
  return out + escapeHtml(s.slice(last));
}
