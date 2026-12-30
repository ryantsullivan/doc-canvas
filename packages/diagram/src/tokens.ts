/**
 * The colour and type tokens a diagram may use. A module refers to them only as CSS variables
 * (`var(--dc-diagram-ink)`), so the same drawing follows the page's light and dark themes. The canvas
 * defines these variables from its design tokens; `tokenCss()` gives defaults for anywhere it has not.
 *
 * The series colours are the validated reference categorical palette (adjacent pairs clear the
 * colour-vision-deficiency and normal-vision separation floors in both modes); keep their order.
 */

export type Theme = 'light' | 'dark';

/** Token names, without the `--dc-diagram-` prefix. */
export const TOKEN_NAMES = [
  'page',
  'ink',
  'ink-muted',
  'ink-faint',
  'line',
  'line-strong',
  'grid',
  'surface',
  'surface-raised',
  'accent',
  'accent-fill',
  'accent-light',
  'accent-mid',
  'back',
  'ground',
  'ground-deep',
  'accent-ink',
  'warm',
  'warm-light',
  'warm-mid',
  'warm-ink',
  'cold',
  'cold-light',
  'cold-mid',
  'cold-ink',
  'green',
  'green-light',
  'green-mid',
  'green-ink',
  'red',
  'red-light',
  'red-mid',
  'red-ink',
  'series-1',
  'series-2',
  'series-3',
  'series-4',
  'series-5',
  'series-6',
  'series-7',
  'series-8',
  'fill-1',
  'fill-2',
  'fill-3',
  'fill-4',
  'fill-5',
  'fill-6',
  'fill-7',
  'fill-8',
  'font',
  'font-mono',
] as const;

export type TokenName = (typeof TOKEN_NAMES)[number];
export type TokenValues = Record<TokenName, string>;

export const TOKEN_PREFIX = '--dc-diagram-';

/** `var(--dc-diagram-<name>)`, the only way a module names a colour. */
export function token(name: TokenName): string {
  return `var(${TOKEN_PREFIX}${name})`;
}

const FONT = 'Inter, ui-sans-serif, system-ui, sans-serif';
const MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace';

export const DEFAULT_TOKENS: Record<Theme, TokenValues> = {
  light: {
    page: '#ffffff',
    ink: '#1f1e1c',
    'ink-muted': '#5f5d58',
    'ink-faint': '#8b8983',
    line: '#c9c6bf',
    'line-strong': '#7d7a73',
    grid: '#e8e6e1',
    surface: '#f6f5f2',
    'surface-raised': '#ffffff',
    accent: '#257de0',
    'accent-fill': '#e6f0fc',
    'accent-light': '#c2dbf6',
    'accent-mid': '#92bef0',
    back: '#e5e4e1',
    ground: '#f2f1ef',
    'ground-deep': '#c9c8c4',
    'accent-ink': '#235c9b',
    warm: '#f47230',
    'warm-light': '#fcd8c5',
    'warm-mid': '#fab898',
    'warm-ink': '#a95529',
    cold: '#257de0',
    'cold-light': '#c2dbf6',
    'cold-mid': '#92bef0',
    'cold-ink': '#235c9b',
    green: '#008a17',
    'green-light': '#b8debe',
    'green-mid': '#80c48b',
    'green-ink': '#0b6419',
    red: '#ec4647',
    'red-light': '#facbcb',
    'red-mid': '#f6a2a3',
    'red-ink': '#a43838',
    'series-1': '#257de0',
    'series-2': '#f47230',
    'series-3': '#00b894',
    'series-4': '#f2a600',
    'series-5': '#ee7fac',
    'series-6': '#008a17',
    'series-7': '#6a4ce2',
    'series-8': '#ec4647',
    'fill-1': '#e6f0fc',
    'fill-2': '#fdece3',
    'fill-3': '#e0f6f1',
    'fill-4': '#fdf3dc',
    'fill-5': '#fcedf3',
    'fill-6': '#e0f0e2',
    'fill-7': '#ebe7fb',
    'fill-8': '#fce5e5',
    font: FONT,
    'font-mono': MONO,
  },
  dark: {
    page: '#191919',
    ink: '#efeeeb',
    'ink-muted': '#a9a7a1',
    'ink-faint': '#7a7873',
    line: '#4a4845',
    'line-strong': '#8f8c86',
    grid: '#2c2b29',
    surface: '#232322',
    'surface-raised': '#2b2a29',
    accent: '#338ced',
    'accent-fill': '#1c2c40',
    'accent-light': '#203954',
    'accent-mid': '#254d78',
    back: '#383735',
    ground: '#272726',
    'ground-deep': '#5a5955',
    'accent-ink': '#75aeec',
    warm: '#e76624',
    'warm-light': '#532f1c',
    'warm-mid': '#763c1e',
    'warm-ink': '#ea966a',
    cold: '#338ced',
    'cold-light': '#203954',
    'cold-mid': '#254d78',
    'cold-ink': '#75aeec',
    green: '#0aac23',
    'green-light': '#15421c',
    'green-mid': '#125b1e',
    'green-ink': '#5ac369',
    red: '#eb6263',
    'red-light': '#542d2e',
    'red-mid': '#783a3a',
    'red-ink': '#ec9393',
    'series-1': '#338ced',
    'series-2': '#e76624',
    'series-3': '#00a888',
    'series-4': '#d28e05',
    'series-5': '#e24d8b',
    'series-6': '#0aac23',
    'series-7': '#9887ef',
    'series-8': '#eb6263',
    'fill-1': '#1c2c40',
    'fill-2': '#3a2418',
    'fill-3': '#123330',
    'fill-4': '#362a10',
    'fill-5': '#3a1d29',
    'fill-6': '#15321a',
    'fill-7': '#29243f',
    'fill-8': '#3d1f1f',
    font: FONT,
    'font-mono': MONO,
  },
};

/** CSS that defines every diagram token for both themes, for a page that has not mapped them. */
export function tokenCss(selector = ':root'): string {
  const block = (t: Theme) =>
    TOKEN_NAMES.map((n) => `  ${TOKEN_PREFIX}${n}: ${DEFAULT_TOKENS[t][n]};`).join('\n');
  return [
    `${selector} {\n${block('light')}\n}`,
    `@media (prefers-color-scheme: dark) {\n${selector}:where(:not([data-theme='light'])) {\n${block('dark')}\n}\n}`,
    `${selector}[data-theme='dark'] {\n${block('dark')}\n}`,
  ].join('\n');
}

const VAR_RE = /var\(\s*(--[a-z0-9-]+)\s*(?:,\s*([^()]*(?:\([^()]*\)[^()]*)*))?\)/gi;

/**
 * Replace every `var(--dc-diagram-…)` in an SVG with its value, for places where CSS variables do
 * not resolve: the `.svg` written beside the doc for the git host, and the PNG `look` renders.
 */
export function resolveTokens(svg: string, values: Theme | Partial<TokenValues> = 'light'): string {
  const map: Partial<TokenValues> =
    typeof values === 'string' ? DEFAULT_TOKENS[values] : { ...DEFAULT_TOKENS.light, ...values };
  return svg.replace(VAR_RE, (whole, name: string, fallback?: string) => {
    if (name.startsWith(TOKEN_PREFIX)) {
      const v = map[name.slice(TOKEN_PREFIX.length) as TokenName];
      if (v !== undefined) return escapeAttr(v);
    }
    // A fallback may itself be a token (`var(--a, var(--dc-diagram-line))`): resolve it too.
    return fallback?.trim() ? resolveTokens(fallback.trim(), map) : whole;
  });
}

function escapeAttr(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}
