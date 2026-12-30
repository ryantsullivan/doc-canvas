import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readCsv } from './csv.js';
import { DiagramContext, type Row } from './kit/context.js';
import type { DiagramModule, DiagramProps } from './runtime.js';
import { resolveTokens, type Theme, type TokenValues } from './tokens.js';
import { checkSvg, type SvgIssue } from './svg-check.js';
import { errorText, unescape } from './util.js';
import { checkWords } from './words.js';

export interface RenderOptions {
  /** The frame width. Defaults to the module's declared width; the two must agree. */
  width?: number;
  /** Rows for a data-driven diagram, in place of those in its module. */
  rows?: Row[];
  /**
   * Leave colours as `var(--dc-diagram-…)` for the page (the default), or resolve them to a
   * theme's values for a standalone file such as the `.svg` beside the doc.
   */
  tokens?: Theme | Partial<TokenValues>;
  /** Prefix every SVG id (and its `url(#…)` and `href="#…"` uses), so diagrams on one page don't collide. */
  idPrefix?: string;
}

export interface Rendered {
  ok: boolean;
  svg: string;
  width: number;
  height: number;
  issues: SvgIssue[];
  /** What stands badly in a picture that draws, such as words that the edge cuts off. */
  notes: string[];
  /** Every label in the picture, by id, with the words it shows. */
  labels: { id: string; text: string }[];
  /** The named parts (boxes, lanes, connectors) a comment can attach to. */
  anchors: string[];
}

/** Render a diagram module to SVG with React's server renderer. Works in Node and the browser. */
export function renderToSvg(
  mod: DiagramModule | ComponentType<DiagramProps>,
  opts: RenderOptions = {},
): Rendered {
  const component = typeof mod === 'function' ? mod : mod.default;
  const declared = typeof mod === 'function' ? undefined : mod.width;
  const width = opts.width ?? declared ?? 720;
  const data = typeof mod === 'function' ? undefined : mod.data;
  let svg: string;
  try {
    const rows = opts.rows ?? (data ? readCsv(data).rows : []);
    svg = renderToStaticMarkup(
      createElement(
        DiagramContext.Provider,
        { value: { width, rows, inFrame: false } },
        createElement(component, { width, rows }),
      ),
    );
  } catch (e) {
    return fail(width, {
      code: 'render',
      message: `The diagram failed to draw: ${errorText(e)}`,
    });
  }
  const pre: SvgIssue[] = [];
  if (declared !== undefined && opts.width !== undefined && declared !== opts.width) {
    pre.push({
      code: 'width',
      message: `The module is drawn for ${declared}px but the frame is ${opts.width}px.`,
    });
  }
  return finishSvg(svg, width, opts, pre);
}

/**
 * Check rendered SVG and read its labels and anchors, then prefix ids and resolve tokens as asked.
 * The studio runs this again on SVG a build worker sends back, so nothing the module did inside the
 * worker can vouch for its own output.
 */
export function finishSvg(
  svg: string,
  width: number,
  opts: Pick<RenderOptions, 'idPrefix' | 'tokens'> = {},
  pre: SvgIssue[] = [],
): Rendered {
  // A page reads a drawing without its namespace as unknown XML, which draws nothing.
  if (/^<svg(?=[\s>])(?![^>]*\sxmlns=)/.test(svg))
    svg = svg.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
  const issues = [...pre, ...checkSvg(svg, width)];
  const height = Number(/^<svg[^>]*\sheight="([\d.]+)"/.exec(svg)?.[1] ?? 0);
  const labels = extractLabels(svg);
  const anchors = [
    ...new Set([...svg.matchAll(/\sdata-anchor="([^"]*)"/g)].map((m) => unescape(m[1]!))),
  ];
  const notes = issues.length ? [] : checkWords(svg);
  let out = svg;
  if (opts.idPrefix) out = prefixIds(out, opts.idPrefix);
  if (opts.tokens) out = resolveTokens(out, opts.tokens);
  return { ok: issues.length === 0, svg: out, width, height, issues, notes, labels, anchors };
}

function fail(width: number, issue: SvgIssue): Rendered {
  return {
    ok: false,
    svg: '',
    width,
    height: 0,
    issues: [issue],
    notes: [],
    labels: [],
    anchors: [],
  };
}

function extractLabels(svg: string): { id: string; text: string }[] {
  const out: { id: string; text: string }[] = [];
  const re = /<text\b[^>]*\sdata-label="([^"]*)"[^>]*>([\s\S]*?)<\/text>/g;
  for (const m of svg.matchAll(re)) {
    const parts = [...m[2]!.matchAll(/<tspan\b[^>]*>([\s\S]*?)<\/tspan>/g)].map((t) => t[1]!);
    const text = (parts.length ? parts.join('\n') : m[2]!).replace(/<[^>]+>/g, '');
    out.push({ id: unescape(m[1]!), text: unescape(text) });
  }
  return out;
}

/** Prefix SVG ids and their references. Data attributes (labels, anchors) keep the module's ids. */
export function prefixIds(svg: string, prefix: string): string {
  return (
    svg
      .replace(/(\sid=")([^"]+)"/g, (_m, a: string, id: string) => `${a}${prefix}${id}"`)
      // `url(#id)`, and `url('#id')` / `url("#id")`, whose quotes React writes as entities.
      .replace(
        /url\(\s*(&quot;|&#x27;|&#39;|['"])?#([^)'"&\s]+)/g,
        (_m, q: string | undefined, id: string) => `url(${q ?? ''}#${prefix}${id}`,
      )
      .replace(
        /(\s(?:xlink:)?href=")#([^"]+)"/g,
        (_m, a: string, id: string) => `${a}#${prefix}${id}"`,
      )
  );
}
