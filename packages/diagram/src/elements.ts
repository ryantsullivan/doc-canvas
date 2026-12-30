/*
 * The SVG elements a diagram may contain, which the validator holds modules to. This file has no
 * imports, so the canvas's tests can load it; the canvas keeps its own list on purpose, as a second
 * line, and a test pins the two together.
 */

/** SVG elements a module may draw. Capitalised names are components (the kit or local). */
export const SVG_ELEMENTS = new Set([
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
]);
