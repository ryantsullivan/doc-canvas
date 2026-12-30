/**
 * The small Markdown subset comment bodies render: paragraphs, line breaks, bold, italic, inline code,
 * links and `@ai`. Raw HTML is never interpreted; it shows as the text it is.
 */
import { aiTags } from '@doc-canvas/core';

export type Inline =
  | { t: 'text'; v: string }
  | { t: 'br' }
  | { t: 'code'; v: string }
  | { t: 'strong'; c: Inline[] }
  | { t: 'em'; c: Inline[] }
  | { t: 'link'; href: string; c: Inline[] }
  | { t: 'mention'; v: string };

/** One of the AI's tags, right where it looks. */
const TAG_HERE = new RegExp(aiTags().source, 'iuy');

/** Paragraphs, each a list of inline pieces. */
export function parseCommentMarkdown(source: string): Inline[][] {
  return source
    .replace(/\r\n?/g, '\n')
    .trim()
    .split(/\n\s*\n/)
    .filter((p) => p.trim())
    .map((p) => parseInline(p.trim()));
}

/** Only web and mail links, and links relative to the doc; never `javascript:` or `data:`. */
export function safeHref(href: string): string | null {
  const h = href.trim();
  if (!h || /[\s<>"]/.test(h)) return null;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(h);
  if (scheme) return /^(https?|mailto)$/i.test(scheme[1]!) ? h : null;
  return h.startsWith('//') || h.includes('\\') ? null : h;
}

const URL_RE = /^https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"]/;

export function parseInline(s: string): Inline[] {
  const out: Inline[] = [];
  let text = '';
  const flush = () => {
    if (text) out.push({ t: 'text', v: text });
    text = '';
  };
  let i = 0;
  while (i < s.length) {
    const ch = s[i]!;
    const rest = s.slice(i);
    if (ch === '\\' && i + 1 < s.length && /[\\`*_[\]()@]/.test(s[i + 1]!)) {
      text += s[i + 1];
      i += 2;
      continue;
    }
    if (ch === '\n') {
      flush();
      out.push({ t: 'br' });
      i++;
      continue;
    }
    if (ch === '`') {
      const end = s.indexOf('`', i + 1);
      if (end > i + 1) {
        flush();
        out.push({ t: 'code', v: s.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }
    if (rest.startsWith('**') || rest.startsWith('__')) {
      const mark = rest.slice(0, 2);
      const end = s.indexOf(mark, i + 2);
      if (end > i + 2) {
        flush();
        out.push({ t: 'strong', c: parseInline(s.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }
    if ((ch === '*' || ch === '_') && s[i + 1] !== ' ' && s[i + 1] !== ch) {
      const wordStart = ch === '*' || i === 0 || !/\w/.test(s[i - 1]!);
      const end = findCloser(s, ch, i + 1);
      if (wordStart && end > i + 1) {
        flush();
        out.push({ t: 'em', c: parseInline(s.slice(i + 1, end)) });
        i = end + 1;
        continue;
      }
    }
    if (ch === '[') {
      const close = s.indexOf('](', i + 1);
      const end = close >= 0 ? s.indexOf(')', close + 2) : -1;
      const href = end >= 0 ? safeHref(s.slice(close + 2, end)) : null;
      if (close > i + 1 && href) {
        flush();
        out.push({ t: 'link', href, c: parseInline(s.slice(i + 1, close)) });
        i = end + 1;
        continue;
      }
    }
    if (ch === 'h' && (i === 0 || !/\w/.test(s[i - 1]!))) {
      const m = URL_RE.exec(rest);
      if (m) {
        flush();
        out.push({ t: 'link', href: m[0], c: [{ t: 'text', v: m[0] }] });
        i += m[0].length;
        continue;
      }
    }
    if (ch === '@') {
      // In the whole text, as what is before it counts too.
      TAG_HERE.lastIndex = i;
      const m = TAG_HERE.exec(s);
      if (m) {
        flush();
        out.push({ t: 'mention', v: m[0] });
        i += m[0].length;
        continue;
      }
    }
    text += ch;
    i++;
  }
  flush();
  return out;
}

function findCloser(s: string, ch: string, from: number): number {
  for (let j = from; j < s.length; j++) {
    if (s[j] === '\n') return -1;
    if (s[j] === ch && s[j - 1] !== ' ' && s[j + 1] !== ch) {
      if (ch === '_' && j + 1 < s.length && /\w/.test(s[j + 1]!)) continue;
      return j;
    }
  }
  return -1;
}
