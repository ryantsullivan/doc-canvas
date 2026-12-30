import type { PMNode } from './types.js';

/**
 * An image with a width. Markdown's own syntax has no place for one, so it is written as the HTML that
 * git hosts and other editors read too: `<img src="flow.png" alt="The flow" width="320">`.
 *
 * `engine/crates/doc-markdown/src/sized_image.rs` is the same in Rust.
 */
const START = '<img';
const ATTRIBUTE = / +(src|alt|title|width)="([^"<>\r\n]*)"/y;
const END = / *\/?>$/y;
const WIDTH = /^[1-9]\d{0,3}$/;

const SIGNS: [string, string][] = [
  ['&', '&amp;'],
  ['"', '&quot;'],
  ['<', '&lt;'],
  ['>', '&gt;'],
  ['\n', '&#10;'],
];

/** The image that a block of HTML is, or null for HTML that has anything more to say. */
export function parseSizedImage(html: string): PMNode | null {
  const source = html.trim();
  if (!source.startsWith(START)) return null;
  const found = new Map<string, string>();
  let at = START.length;
  for (;;) {
    ATTRIBUTE.lastIndex = at;
    const m = ATTRIBUTE.exec(source);
    if (!m) break;
    const value = decode(m[2]!);
    if (value === null || found.has(m[1]!)) return null;
    found.set(m[1]!, value);
    at = ATTRIBUTE.lastIndex;
  }
  END.lastIndex = at;
  const src = found.get('src');
  const width = found.get('width') ?? '';
  if (!END.test(source) || !src || !WIDTH.test(width)) return null;
  return {
    type: 'image',
    attrs: {
      src,
      alt: found.get('alt') ?? '',
      title: found.get('title') || null,
      width: Number(width),
    },
  };
}

/** The HTML of an image that has a width, or null for one that Markdown can write. */
export function sizedImage(attrs: Record<string, unknown>): string | null {
  const text = (name: string) => encode(String(attrs[name] ?? ''));
  const width = String(attrs.width ?? '');
  if (!attrs.src || !WIDTH.test(width)) return null;
  const title = attrs.title ? ` title="${text('title')}"` : '';
  return `<img src="${text('src')}" alt="${text('alt')}"${title} width="${width}">`;
}

function encode(value: string): string {
  let out = value.replace(/\r\n?/g, '\n');
  for (const [sign, name] of SIGNS) out = out.replaceAll(sign, name);
  return out;
}

/** Null where there is a name that is not one of ours: then the HTML stays as it is. */
function decode(value: string): string | null {
  let known = true;
  const out = value.replace(/&(?:amp;|quot;|lt;|gt;|#10;)?/g, (name) => {
    const sign = SIGNS.find((s) => s[1] === name);
    if (!sign) known = false;
    return sign?.[0] ?? '';
  });
  return known ? out : null;
}
