import { parseMarkdown, type PMNode } from '@doc-canvas/core';
import { loadKatex, mathMl } from '../blocks/math';

/**
 * A picture of how a doc begins, for its card on the home page: an SVG with the first blocks as they are on
 * the page. It is drawn from the Markdown here, so listing the docs opens none of them.
 */

const WIDTH = 640;
const HEIGHT = 360;
/** The blocks that can be seen at most. */
const BLOCKS = 14;

const COLORS = {
  text: '--color-text',
  muted: '--color-text-muted',
  border: '--color-border',
  sunken: '--color-surface-sunken',
  accent: '--color-accent',
  surface: '--color-surface',
} as const;

/** Whether there can be a formula in what a picture shows, which `readyForMath` is needed for. */
export const hasMath = (markdown: string): boolean => markdown.includes('$');

/** Once this is done, pictures drawn from then on show formulas as they are on the page. */
export const readyForMath = (): Promise<void> => loadKatex().then(() => drawn.clear());

const drawn = new Map<string, string>();
let drawnFor = '';

/** The address of the picture. The same text in the same theme has the same one. */
export function pictureOf(markdown: string, theme: string): string {
  if (theme !== drawnFor) drawn.clear();
  drawnFor = theme;
  let picture = drawn.get(markdown);
  if (!picture) {
    if (drawn.size > 500) drawn.clear();
    picture = `data:image/svg+xml,${encodeURIComponent(svgOf(markdown, themeColors()))}`;
    drawn.set(markdown, picture);
  }
  return picture;
}

type Colors = Record<keyof typeof COLORS, string>;

function themeColors(): Colors {
  const style = getComputedStyle(document.documentElement);
  return Object.fromEntries(
    Object.entries(COLORS).map(([name, token]) => [name, style.getPropertyValue(token).trim()]),
  ) as Colors;
}

export function svgOf(markdown: string, c: Colors): string {
  const blocks = (parseMarkdown(markdown).doc.content ?? []).slice(0, BLOCKS).map(html).join('');
  const css = `
.p{box-sizing:border-box;height:${HEIGHT}px;padding:34px 64px;overflow:hidden;background:${c.surface};color:${c.text};font:17px/1.55 Charter,Georgia,Cambria,serif;overflow-wrap:anywhere}
.p>:first-child{margin-top:0}
h1,h2,h3,p,ul,ol,pre,table,blockquote,.b{margin:0 0 14px}
h1{font-size:34px;line-height:1.2}h2{font-size:25px;line-height:1.25;margin-top:22px}h3{font-size:20px;line-height:1.3;margin-top:18px}
ul,ol{padding-left:26px}li p{margin:0 0 4px}
a{color:${c.accent}}
code,pre{font:14px/1.5 ui-monospace,Menlo,Consolas,monospace;background:${c.sunken};border-radius:4px}
code{padding:1px 4px}pre{padding:12px 14px;white-space:pre-wrap}
blockquote{padding-left:16px;border-left:3px solid ${c.border};color:${c.muted}}
hr{border:0;border-top:1px solid ${c.border};margin:20px 0}
table{width:100%;border-collapse:collapse;font-size:15px}td,th{border:1px solid ${c.border};padding:5px 9px;text-align:left}th{background:${c.sunken}}td p,th p{margin:0}
.b{padding:10px 16px;border-radius:8px;background:${c.sunken}}.b>:last-child{margin-bottom:0}
.i{height:200px;border-radius:8px;background:${c.sunken};display:flex;align-items:center;justify-content:center;color:${c.muted};font:15px sans-serif;margin:0 0 14px}
.i svg{width:72px;height:72px;margin-right:14px}.m{text-align:center;margin:0 0 14px}
.t{list-style:none;margin-left:-22px}.t>span{float:left;width:12px;height:12px;margin:6px 8px 0 0;border:1.5px solid ${c.muted};border-radius:3px}.t[data-done]>span{background:${c.accent};border-color:${c.accent}}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}"><foreignObject width="${WIDTH}" height="${HEIGHT}"><div xmlns="http://www.w3.org/1999/xhtml" class="p"><style>${css}</style>${blocks}</div></foreignObject></svg>`;
}

const escaped = (text: string) =>
  text
    // What XML cannot hold would leave the whole picture empty.
    .replace(
      // eslint-disable-next-line no-control-regex
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g,
      '',
    )
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

const MARKS: Record<string, string> = {
  bold: 'strong',
  italic: 'em',
  strike: 's',
  code: 'code',
  link: 'a',
};

const sign = (shapes: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round">${shapes}</svg>`;

/** What stands for a block that is drawn elsewhere, so that one can tell a chart from a photo. */
const SIGNS: Record<string, string> = {
  image: sign(
    '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="M4 18l5.5-5 3.5 3 3-2.5 4.5 4"/>',
  ),
  chart: sign('<path d="M4 4v16h16M8 17v-5M12 17V8M16 17v-7"/>'),
  diagram: sign(
    '<rect x="3" y="4" width="7" height="5" rx="1"/><rect x="14" y="15" width="7" height="5" rx="1"/><path d="M6.5 9v8.5H14"/>',
  ),
  embed: sign('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 9h18"/>'),
};

function html(node: PMNode): string {
  const inside = () => (node.content ?? []).map(html).join('');
  const attrs = node.attrs ?? {};
  switch (node.type) {
    case 'text':
      return (node.marks ?? []).reduce(
        (words, { type }) => {
          const tag = MARKS[type];
          return tag ? `<${tag}>${words}</${tag}>` : words;
        },
        escaped(node.text ?? ''),
      );
    case 'hardBreak':
      return '<br/>';
    case 'paragraph':
      return `<p>${inside()}</p>`;
    case 'heading': {
      const level = Math.min(3, Number(attrs.level) || 1);
      return `<h${level}>${inside()}</h${level}>`;
    }
    case 'bulletList':
    case 'taskList':
      return `<ul>${inside()}</ul>`;
    case 'orderedList':
      return `<ol start="${Number(attrs.start) || 1}">${inside()}</ol>`;
    case 'listItem':
      return `<li>${inside()}</li>`;
    case 'taskItem':
      if (attrs.plain) return `<li>${inside()}</li>`;
      return `<li class="t"${attrs.checked ? ' data-done=""' : ''}><span></span>${inside()}</li>`;
    case 'blockquote':
      return `<blockquote>${inside()}</blockquote>`;
    case 'codeBlock':
      return `<pre>${inside()}</pre>`;
    case 'inlineMath':
    case 'blockMath': {
      const latex = String(attrs.latex ?? '');
      const isBlock = node.type === 'blockMath';
      const words = mathMl(latex, isBlock) ?? `<em>${escaped(latex)}</em>`;
      return isBlock ? `<div class="m">${words}</div>` : words;
    }
    case 'horizontalRule':
      return '<hr/>';
    case 'table':
      return `<table>${inside()}</table>`;
    case 'tableRow':
      return `<tr>${inside()}</tr>`;
    case 'tableHeader':
      return `<th>${inside()}</th>`;
    case 'tableCell':
      return `<td>${inside()}</td>`;
    case 'image':
    case 'diagram':
    case 'chart':
    case 'embed':
      return `<div class="i">${SIGNS[node.type]}${escaped(String(attrs.alt ?? attrs.title ?? ''))}</div>`;
    default:
      return node.content ? `<div class="b">${inside()}</div>` : '';
  }
}
