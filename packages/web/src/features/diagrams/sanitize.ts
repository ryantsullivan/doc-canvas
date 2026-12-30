/**
 * The drawing a diagram shows, made safe to place in the canvas. The studio already checks every SVG
 * it serves (only drawing elements, no handlers, nothing fetched); this is a second line on this
 * origin, so a drawing can never run code or load anything here even if that check missed it.
 */

/**
 * Kept apart from the validator's list on purpose, so a mistake there is not repeated here. A test
 * checks that this list covers every element the validator allows and none that can run or fetch.
 */
export const CANVAS_SVG_ELEMENTS = new Set(
  [
    'svg',
    'g',
    'defs',
    'symbol',
    'use',
    'rect',
    'circle',
    'ellipse',
    'line',
    'polyline',
    'polygon',
    'path',
    'text',
    'tspan',
    'textPath',
    'title',
    'desc',
    'marker',
    'linearGradient',
    'radialGradient',
    'stop',
    'pattern',
    'clipPath',
    'mask',
    'filter',
    'feGaussianBlur',
    'feOffset',
    'feFlood',
    'feComposite',
    'feMerge',
    'feMergeNode',
    'feDropShadow',
    'feBlend',
    'feColorMatrix',
    'feMorphology',
  ].map((n) => n.toLowerCase()),
);

/** A `url(…)` that points anywhere but at an element of the drawing itself. */
const OUTSIDE_URL = /url\(\s*(?!['"]?#)/i;

const SVG_NS = 'http://www.w3.org/2000/svg';

/** The SVG root, cleaned; null when the text is not one SVG drawing. */
export function cleanSvg(text: string, doc: Document = document): SVGSVGElement | null {
  const parsed = new DOMParser().parseFromString(text, 'image/svg+xml');
  const root = parsed.documentElement;
  if (root.nodeName !== 'svg' || parsed.getElementsByTagName('parsererror').length) return null;
  // Without its namespace this is not a drawing but unknown XML, which has no style to set.
  if (root.namespaceURI !== SVG_NS) return null;
  const walk = (el: Element) => {
    for (const child of [...el.children]) {
      if (!CANVAS_SVG_ELEMENTS.has(child.localName.toLowerCase())) child.remove();
      else walk(child);
    }
    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase();
      const value = attr.value;
      const bad =
        name.startsWith('on') ||
        // Diagrams draw with presentation attributes only; a style could still load something.
        name === 'style' ||
        /image-set\(|\bsrc\(|@import/i.test(value) ||
        ((name === 'href' || name.endsWith(':href')) && !value.trim().startsWith('#')) ||
        OUTSIDE_URL.test(value) ||
        /javascript:/i.test(value);
      if (bad) el.removeAttribute(attr.name);
    }
  };
  walk(root);
  return doc.importNode(root, true) as unknown as SVGSVGElement;
}
