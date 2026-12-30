import { TOKEN_NAMES } from './tokens.js';
import { COLOUR_KEYS, SVG_ELEMENTS, isAllowedColour } from './validate.js';
import { unescape } from './util.js';

export interface SvgIssue {
  code:
    | 'render'
    | 'root'
    | 'width'
    | 'element'
    | 'colour'
    | 'network'
    | 'handler'
    | 'duplicate-id'
    | 'number';
  message: string;
}

const TAG_RE = /<([a-zA-Z][\w:-]*)((?:\s+[^\s=>/]+(?:="[^"]*")?)*)\s*\/?>/g;
const ATTR_RE = /([^\s=]+)(?:="([^"]*)")?/g;

/**
 * Check rendered SVG: what the module drew, after any computed values. This catches what a static
 * check cannot see, such as a colour built from data or two labels given the same computed id.
 */
export function checkSvg(svg: string, width: number): SvgIssue[] {
  const issues: SvgIssue[] = [];
  const add = (code: SvgIssue['code'], message: string) => {
    if (!issues.some((i) => i.message === message)) issues.push({ code, message });
  };
  const root = /^<svg\b([^>]*)>/.exec(svg);
  if (!root) {
    add('root', 'The diagram must draw one <svg> at its root; use <Frame height={…}>.');
    return issues;
  }
  // One root: the first <svg> closes at the very end, with nothing drawn beside it.
  let depth = 0;
  for (const m of svg.matchAll(/<(\/?)svg\b[^>]*?(\/?)>/g)) {
    if (m[1]) depth--;
    else if (!m[2]) depth++;
    if (depth === 0 && m.index + m[0].length !== svg.length) {
      add('root', 'The diagram must draw one <svg> at its root, with nothing beside it.');
      break;
    }
  }
  const rootAttrs = attrs(root[1]!);
  const w = Number(rootAttrs.get('width'));
  const vb = (rootAttrs.get('viewBox') ?? '')
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  const h = Number(rootAttrs.get('height'));
  if (w !== width)
    add(
      'width',
      `The SVG is ${rootAttrs.get('width') ?? 'missing a'} width; the frame is ${width}px.`,
    );
  if (vb.length !== 4 || vb[0] !== 0 || vb[1] !== 0 || vb[2] !== width || !(vb[3]! > 0)) {
    add(
      'width',
      `The viewBox must be "0 0 ${width} <height>" so the picture is drawn at the frame width.`,
    );
  }
  if (!(h > 0)) add('root', 'The SVG needs a height greater than zero.');

  // React writes every tag with quoted attributes and escapes `<` in text, so any `<` that does not
  // start a tag of that shape was injected as raw markup.
  const opening = new Set([...svg.matchAll(TAG_RE)].map((m) => m.index));
  for (const m of svg.matchAll(/</g)) {
    if (opening.has(m.index)) continue;
    if (/^<\/[a-zA-Z][\w:-]*>/.test(svg.slice(m.index, m.index + 64))) continue;
    add('element', 'The SVG holds markup that was not drawn with JSX; draw with SVG elements.');
    break;
  }

  const labelIds = new Set<string>();
  const ids = new Set<string>();
  for (const m of svg.matchAll(TAG_RE)) {
    const tag = m[1]!;
    if (!SVG_ELEMENTS.has(tag)) add('element', `<${tag}> is not allowed in a diagram.`);
    const a = attrs(m[2] ?? '');
    for (const [name, raw] of a) {
      // React writes only &amp; &lt; &gt; &quot; and &#x27;. Any other reference was put there to
      // spell something past these checks (u&#114;l( is url().
      if (/&(?!(?:amp|lt|gt|quot|#x27);)/.test(raw)) {
        add('network', `${name} holds a character reference React does not write.`);
      }
      if (m.index === 0 && name === 'style') {
        add('root', 'The root <svg> takes no style: the page places the diagram.');
      }
      const value = unescape(raw);
      if (/^on/i.test(name)) add('handler', `${name} is not allowed in a diagram.`);
      if (name.split(':').pop()!.toLowerCase() === 'href' && !value.startsWith('#')) {
        add('network', `${name}="${value}" points outside the diagram.`);
      }
      if (/^xmlns(?::|$)/i.test(name) && m.index !== 0) {
        add('element', `${name} is only allowed on the root <svg>.`);
      }
      if (COLOUR_KEYS.has(name) && !isAllowedColour(value)) {
        add(
          'colour',
          `${name}="${value}" on <${tag}> is not a diagram token. The tokens are ${TOKEN_NAMES.join(', ')}.`,
        );
      }
      if (name === 'style') {
        for (const decl of value.split(';')) {
          const [k, ...rest] = decl.split(':');
          const key = k?.trim().toLowerCase() ?? '';
          const v = rest.join(':').trim();
          if (COLOUR_KEYS.has(key) && v && !isAllowedColour(v))
            add('colour', `${key}: ${v} on <${tag}> is not a diagram token.`);
          if (/url\(\s*(?!['"]?#)/i.test(v)) add('network', `${key}: ${v} loads a resource.`);
        }
      }
      // Attributes that only hold words (a title, chart data) are never loaded by the browser.
      const textOnly = /^(?:aria-|data-)/.test(name);
      if (!textOnly && isBrokenNumber(name, value))
        add(
          'number',
          `${name}="${value.slice(0, 40)}" of a <${tag}> is not a number: one is missing, or a column has another name.`,
        );
      if (!textOnly && !/^xmlns(?::|$)/.test(name) && name !== 'href') {
        if (/url\(\s*(?!['"]?#)/i.test(value)) {
          add('network', `${name}="${value}" loads a resource; only url(#id) is allowed.`);
        }
        if (
          /(?:[a-z][a-z0-9+.-]*:\/\/|\/\/|javascript:|data:|blob:|image-set\s*\(|@import)/i.test(
            value,
          )
        ) {
          add('network', `${name}="${value}" points outside the diagram.`);
        }
        // A CSS escape can spell url( (u\72l), so drawing attributes may not hold a backslash.
        if (value.includes('\\')) add('network', `${name}="${value}" holds a CSS escape.`);
      }
    }
    const label = a.get('data-label');
    if (label !== undefined) {
      if (labelIds.has(label)) add('duplicate-id', `Two labels have the id "${label}".`);
      labelIds.add(label);
    }
    const id = a.get('id');
    if (id !== undefined) {
      if (ids.has(id)) add('duplicate-id', `Two elements have the id "${id}".`);
      ids.add(id);
    }
  }
  return issues;
}

const NUMBERS = new Set(
  'x y x1 y1 x2 y2 cx cy r rx ry dx dy width height font-size stroke-width'.split(' '),
);
const NUMBER_RE =
  /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?(?:%|px|r?em|ex|ch|pt|pc|cm|mm|in|vw|vh)?$/i;
const KEYWORD_RE =
  /^(?:auto|inherit|initial|unset|revert|(?:xx?-)?(?:small|large)|xxx-large|medium|smaller|larger|(?:calc|min|max|clamp)\(.*\))$/i;

const BROKEN_RE = /NaN|Infinity|undefined|null/;

const isNumber = (value: string) => NUMBER_RE.test(value);

/** Whether a place or a size came out of a calculation that had no number to work with. */
function isBrokenNumber(name: string, value: string): boolean {
  if (NUMBERS.has(name))
    return (
      BROKEN_RE.test(value) ||
      !(
        KEYWORD_RE.test(value.trim()) ||
        value
          .trim()
          .split(/[\s,]+/)
          .every(isNumber)
      )
    );
  return /^(?:d|points|transform|viewBox)$/.test(name) && BROKEN_RE.test(value);
}

function attrs(s: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of s.matchAll(ATTR_RE)) if (m[1]) out.set(m[1], m[2] ?? '');
  return out;
}
