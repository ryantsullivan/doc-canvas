/**
 * Mermaid flowcharts to editable diagram modules. `parseMermaidFlowchart` reads the flowchart
 * syntax (no `mermaid` package: this is our own small parser), `layoutMermaid` lays it out with
 * dagre and routes orthogonal connectors, and `mermaidToModule` writes a diagram module with
 * literal coordinates whose every label has a fixed id, so the person can edit words in place.
 * Pure and browser-safe: the pipeline is given a runner.
 */
import dagre from '@dagrejs/dagre';
import type { Point } from './kit/geometry.js';
import { labelPoint } from './kit/geometry.js';
import { lineHeight, measureText, wrapText } from './kit/text.js';
import { build, type Built } from './pipeline.js';
import type { RenderOptions } from './render.js';
import type { Runner } from './runtime.js';
import { errorText } from './util.js';

// ---------------------------------------------------------------------------------------------
// The parsed flowchart
// ---------------------------------------------------------------------------------------------

export type MermaidDirection = 'TB' | 'BT' | 'LR' | 'RL';

export type MermaidShape =
  | 'rect'
  | 'round'
  | 'stadium'
  | 'subroutine'
  | 'cylinder'
  | 'circle'
  | 'doublecircle'
  | 'rhombus'
  | 'hexagon'
  | 'asymmetric'
  | 'parallelogram'
  | 'parallelogram-alt'
  | 'trapezoid'
  | 'trapezoid-alt';

export interface MermaidNode {
  id: string;
  label: string;
  shape: MermaidShape;
  /** The id of the innermost subgraph the node belongs to. */
  parent?: string;
}

/** `invisible` (`~~~`) links shape the layout but are not drawn. */
export type MermaidLine = 'solid' | 'dotted' | 'thick' | 'invisible';
export type MermaidEnd = 'none' | 'arrow' | 'circle' | 'cross';

export interface MermaidEdge {
  /** A node id, or a subgraph id when the link points at a whole subgraph. */
  from: string;
  to: string;
  label?: string;
  line: MermaidLine;
  start: MermaidEnd;
  end: MermaidEnd;
  /** 1 for `-->`, 2 for `--->` and so on: how many ranks the link spans at least. */
  length: number;
}

export interface MermaidSubgraph {
  id: string;
  title: string;
  parent?: string;
  /** Nodes directly inside, in the order they were first mentioned. */
  nodes: string[];
}

export interface MermaidFlowchart {
  direction: MermaidDirection;
  /** From front matter (`title:`) or `accTitle:`. */
  title?: string;
  nodes: MermaidNode[];
  edges: MermaidEdge[];
  subgraphs: MermaidSubgraph[];
  /** What was skipped or drawn differently, in plain sentences. */
  warnings: string[];
}

/** Thrown for text that is not a Mermaid flowchart. */
export class MermaidError extends Error {
  readonly line: number | undefined;
  constructor(message: string, line?: number) {
    super(message);
    this.name = 'MermaidError';
    this.line = line;
  }
}

const OTHER_TYPES = [
  'sequenceDiagram',
  'classDiagram',
  'classDiagram-v2',
  'stateDiagram',
  'stateDiagram-v2',
  'erDiagram',
  'gantt',
  'pie',
  'journey',
  'gitGraph',
  'mindmap',
  'timeline',
  'quadrantChart',
  'requirementDiagram',
  'C4Context',
  'C4Container',
  'C4Component',
  'C4Dynamic',
  'C4Deployment',
  'sankey-beta',
  'xychart-beta',
  'block-beta',
  'packet-beta',
  'kanban',
  'architecture-beta',
  'radar-beta',
  'treemap-beta',
  'zenuml',
];

interface Statement {
  text: string;
  line: number;
}

/** Read a Mermaid flowchart (`graph` or `flowchart`). Throws `MermaidError` for anything else. */
export function parseMermaidFlowchart(text: string): MermaidFlowchart {
  const { statements, title: fmTitle } = splitStatements(text);
  const warnings: string[] = [];
  const warn = (line: number, message: string) => warnings.push(`Line ${line}: ${message}`);

  const header = statements[0];
  if (!header) throw new MermaidError('The Mermaid text is empty.');
  const hm = /^(?:graph|flowchart(?:-elk)?)(?:\s+(TB|TD|BT|LR|RL))?$/i.exec(header.text);
  if (!hm) {
    const word = /^[\w-]+/.exec(header.text)?.[0] ?? '';
    const known = OTHER_TYPES.find((t) => t.toLowerCase() === word.toLowerCase());
    if (known) {
      throw new MermaidError(
        `Only Mermaid flowcharts (graph or flowchart) convert to an editable diagram; this is a ${known}.`,
        header.line,
      );
    }
    throw new MermaidError(
      'This is not a Mermaid flowchart. A flowchart starts with a line such as "flowchart TD" or "graph LR".',
      header.line,
    );
  }
  const d = (hm[1] ?? 'TB').toUpperCase();
  const direction: MermaidDirection = d === 'TD' ? 'TB' : (d as MermaidDirection);

  let title = fmTitle;
  const nodes = new Map<string, MermaidNode & { explicit: boolean }>();
  const edges: MermaidEdge[] = [];
  const subgraphs = new Map<string, MermaidSubgraph>();
  const stack: MermaidSubgraph[] = [];
  let ends = false;

  const mention = (id: string, shape?: { shape: MermaidShape; label: string }) => {
    const inside = stack[stack.length - 1];
    let n = nodes.get(id);
    if (!n) {
      n = { id, label: id, shape: 'rect', explicit: false };
      if (inside) n.parent = inside.id;
      nodes.set(id, n);
    } else if (inside && n.parent === undefined && !subgraphs.has(id)) {
      n.parent = inside.id;
    }
    if (shape) {
      n.shape = shape.shape;
      n.label = shape.label;
      n.explicit = true;
    }
  };

  for (const st of statements.slice(1)) {
    const s = st.text;
    let m: RegExpExecArray | null;
    if ((m = /^subgraph(?:\s+(.*))?$/.exec(s))) {
      const { id, title: t } = subgraphHeader(m[1]?.trim() ?? '', subgraphs.size + 1);
      if (subgraphs.has(id))
        warn(st.line, `the subgraph "${id}" is defined twice; both parts are drawn as one.`);
      const parent = stack[stack.length - 1]?.id;
      const sg = subgraphs.get(id) ?? { id, title: t, nodes: [], ...(parent ? { parent } : {}) };
      subgraphs.set(id, sg);
      stack.push(sg);
      continue;
    }
    if (s === 'end') {
      if (!stack.pop()) warn(st.line, '"end" has no subgraph to close, so it was skipped.');
      continue;
    }
    if (/^direction\s+\w+$/.test(s)) {
      if (stack.length)
        warn(
          st.line,
          'a direction inside a subgraph is ignored; the whole chart keeps one direction.',
        );
      else warn(st.line, 'a direction line after the header is ignored.');
      continue;
    }
    if ((m = /^(classDef|class|style|linkStyle|click|cssClass)\b/.exec(s))) {
      const why =
        m[1] === 'click'
          ? 'a diagram is a picture, so click handlers are not kept.'
          : 'colours come from the theme, so Mermaid styles are not kept.';
      warn(st.line, `the ${m[1]} line is ignored: ${why}`);
      continue;
    }
    if ((m = /^accTitle\s*:\s*(.*)$/.exec(s))) {
      title ??= m[1]!.trim();
      continue;
    }
    if (/^accDescr\b/.test(s) || /^title\s/.test(s)) {
      if (/^title\s/.test(s)) title ??= s.slice(6).trim();
      continue;
    }
    const r = parseChain(s, st.line, warn);
    for (const n of r.mentions) mention(n.id, n.shape);
    edges.push(...r.edges);
    if (r.markers) ends = true;
  }
  for (const sg of stack) {
    warnings.push(`The subgraph "${sg.id}" has no "end"; it was closed at the end of the chart.`);
  }
  if (ends) warnings.push('Circle and cross link ends (--o, --x) are drawn as arrowheads.');

  // A link to a subgraph id points at the subgraph, not at a new node of the same name.
  for (const id of subgraphs.keys()) {
    const n = nodes.get(id);
    if (n && !n.explicit) nodes.delete(id);
  }
  for (const n of nodes.values()) {
    if (n.parent !== undefined) subgraphs.get(n.parent)?.nodes.push(n.id);
  }
  return {
    direction,
    ...(title ? { title } : {}),
    nodes: [...nodes.values()].map(({ explicit: _e, ...n }) => n),
    edges,
    subgraphs: [...subgraphs.values()],
    warnings,
  };
}

function splitStatements(src: string): { statements: Statement[]; title?: string } {
  let text = src.replace(/\r\n?/g, '\n');
  let title: string | undefined;
  const fm = /^\s*---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text);
  if (fm) {
    const t = /^title:\s*(.+)$/m.exec(fm[1]!);
    if (t) title = unquote(t[1]!.trim());
    text = '\n'.repeat(fm[0].split('\n').length - 1) + text.slice(fm[0].length);
  }
  const statements: Statement[] = [];
  text.split('\n').forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('%%')) return;
    let depth = 0;
    let quote = false;
    let pipe = false;
    let start = 0;
    const push = (end: number) => {
      const part = line.slice(start, end).trim();
      if (part) statements.push({ text: part, line: i + 1 });
    };
    for (let j = 0; j < line.length; j++) {
      const c = line[j]!;
      if (c === '"') quote = !quote;
      else if (quote) continue;
      else if ('[({'.includes(c)) depth++;
      else if ('])}'.includes(c)) depth = Math.max(0, depth - 1);
      else if (c === '|' && depth === 0) pipe = !pipe;
      else if (c === ';' && depth === 0 && !pipe && !/(?:#|&#?)\w+$/.test(line.slice(0, j))) {
        push(j);
        start = j + 1;
      }
    }
    push(line.length);
  });
  return { statements, ...(title ? { title } : {}) };
}

function subgraphHeader(rest: string, n: number): { id: string; title: string } {
  if (!rest) return { id: `subgraph${n}`, title: '' };
  let m = /^([^\s[\]"]+)\s*\[(.*)\]$/.exec(rest);
  if (m) return { id: m[1]!, title: decodeLabel(unquote(m[2]!.trim())) };
  m = /^"(.*)"$/.exec(rest);
  if (m) return { id: m[1]!, title: decodeLabel(m[1]!) };
  return { id: rest, title: decodeLabel(rest) };
}

function unquote(s: string): string {
  const m = /^"([\s\S]*)"$/.exec(s) ?? /^'([\s\S]*)'$/.exec(s);
  return m ? m[1]! : s;
}

const ENTITIES: Record<string, string> = {
  quot: '"',
  amp: '&',
  lt: '<',
  gt: '>',
  apos: "'",
  nbsp: ' ',
  num: '#',
  semi: ';',
  colon: ':',
  copy: '©',
  reg: '®',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  rarr: '→',
  larr: '←',
  harr: '↔',
  check: '✓',
};

/** Mermaid label text to plain words: `<br>` to a new line, `#quot;` and `&amp;` to characters. */
export function decodeLabel(raw: string): string {
  let s = raw;
  // Markdown strings: "`**bold** text`".
  const md = /^`([\s\S]*)`$/.exec(s.trim());
  if (md) s = md[1]!.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/(^|[^*])\*([^*]+)\*/g, '$1$2');
  s = s.replace(/<br\s*\/?>/gi, '\n').replace(/<\/?[a-z][^>]*>/gi, '');
  const entity = (name: string): string | undefined => {
    const code = /^\d+$/.test(name)
      ? Number(name)
      : /^x[0-9a-f]+$/i.test(name)
        ? parseInt(name.slice(1), 16)
        : undefined;
    if (code !== undefined) {
      // Out of range or a lone surrogate: keep the entity as written.
      return code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
        ? String.fromCodePoint(code)
        : undefined;
    }
    return ENTITIES[name.toLowerCase()];
  };
  s = s.replace(/(?:&#?|#)([a-z]+|\d+|x[0-9a-f]+);/gi, (m0, name: string) => entity(name) ?? m0);
  return s
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .join('\n')
    .replace(/^\n+|\n+$/g, '');
}

interface Mention {
  id: string;
  shape?: { shape: MermaidShape; label: string };
}

const SHAPES: [string, string[], MermaidShape[]][] = [
  ['(((', [')))'], ['doublecircle']],
  ['((', ['))'], ['circle']],
  ['([', ['])'], ['stadium']],
  ['[[', [']]'], ['subroutine']],
  ['[(', [')]'], ['cylinder']],
  ['[/', ['/]', '\\]'], ['parallelogram', 'trapezoid']],
  ['[\\', ['\\]', '/]'], ['parallelogram-alt', 'trapezoid-alt']],
  ['{{', ['}}'], ['hexagon']],
  ['>', [']'], ['asymmetric']],
  ['(', [')'], ['round']],
  ['[', [']'], ['rect']],
  ['{', ['}'], ['rhombus']],
];

const ID_RE = /[\p{L}\p{N}_$](?:[\p{L}\p{N}_$]|[-.](?=[\p{L}\p{N}_$]))*/uy;
const LINK_RE = /(<|x|o)?(?:(-{2,})(>|x|o)?|(={2,})(>|x|o)?|(-\.+-)(>|x|o)?)/y;
const TEXT_OPEN_RE = /(<|x|o)?(--|==|-\.)(?![->=.])/y;

interface Link {
  line: MermaidLine;
  start: MermaidEnd;
  end: MermaidEnd;
  length: number;
  label?: string;
}

function endOf(c: string | undefined): MermaidEnd {
  return c === '>' || c === '<' ? 'arrow' : c === 'x' ? 'cross' : c === 'o' ? 'circle' : 'none';
}

/** One statement of nodes and links: `A & B --> C -- text --> D`. */
function parseChain(
  s: string,
  line: number,
  warn: (line: number, message: string) => void,
): { mentions: Mention[]; edges: MermaidEdge[]; markers: boolean } {
  let i = 0;
  const mentions: Mention[] = [];
  const edges: MermaidEdge[] = [];
  let markers = false;
  const ws = () => {
    while (i < s.length && /\s/.test(s[i]!)) i++;
  };
  const fail = (what: string) => {
    warn(
      line,
      `could not read ${what} "${clip(s.slice(i))}", so the rest of the line was skipped.`,
    );
  };

  const node = (): string | undefined => {
    ws();
    ID_RE.lastIndex = i;
    const m = ID_RE.exec(s);
    if (!m) return undefined;
    const id = m[0];
    i = ID_RE.lastIndex;
    const mention: Mention = { id };
    for (const [open, closers, shapes] of SHAPES) {
      if (!s.startsWith(open, i)) continue;
      let j = i + open.length;
      let label: string;
      let k = -1;
      let which = 0;
      const rest = s.slice(j).trimStart();
      if (rest.startsWith('"')) {
        const q0 = s.indexOf('"', j);
        const q1 = s.indexOf('"', q0 + 1);
        if (q1 < 0) return undefined;
        label = s.slice(q0 + 1, q1);
        j = q1 + 1;
        while (j < s.length && /\s/.test(s[j]!)) j++;
        which = closers.findIndex((c) => s.startsWith(c, j));
        if (which < 0) return undefined;
        k = j;
      } else {
        for (let c = 0; c < closers.length; c++) {
          const at = s.indexOf(closers[c]!, j);
          if (at >= 0 && (k < 0 || at < k)) {
            k = at;
            which = c;
          }
        }
        if (k < 0) return undefined;
        label = s.slice(j, k);
      }
      i = k + closers[which]!.length;
      mention.shape = { shape: shapes[which] ?? shapes[0]!, label: decodeLabel(label) };
      break;
    }
    const cls = /^:::[\w-]+/.exec(s.slice(i));
    if (cls) {
      i += cls[0].length;
      warn(line, `the class on "${id}" is ignored: colours come from the theme.`);
    }
    mentions.push(mention);
    return id;
  };

  const group = (): string[] | undefined => {
    const first = node();
    if (first === undefined) return undefined;
    const ids = [first];
    for (;;) {
      const save = i;
      ws();
      if (s[i] !== '&') {
        i = save;
        return ids;
      }
      i++;
      const next = node();
      if (next === undefined) return undefined;
      ids.push(next);
    }
  };

  const link = (): Link | undefined => {
    ws();
    const inv = /~{3,}/y;
    inv.lastIndex = i;
    if (inv.exec(s)) {
      i = inv.lastIndex;
      return { line: 'invisible', start: 'none', end: 'none', length: 1 };
    }
    LINK_RE.lastIndex = i;
    const m = LINK_RE.exec(s);
    if (m) {
      let body = m[2] ?? m[4] ?? m[6]!;
      let head = m[3] ?? m[5] ?? m[7];
      let next = LINK_RE.lastIndex;
      // "x" and "o" end a link only when a space follows; otherwise they start the next id.
      if ((head === 'x' || head === 'o') && next < s.length && /[\p{L}\p{N}_]/u.test(s[next]!)) {
        head = undefined;
        next -= 1;
      }
      const kind: MermaidLine = m[6] ? 'dotted' : m[4] ? 'thick' : 'solid';
      const ok = kind === 'dotted' || head !== undefined || body.length >= 3;
      if (ok) {
        i = next;
        body = s.slice(m.index + (m[1] ? 1 : 0), head ? next - 1 : next);
        const length =
          kind === 'dotted'
            ? body.length - 2
            : Math.max(1, body.length - (head !== undefined ? 1 : 2));
        const l: Link = { line: kind, start: endOf(m[1]), end: endOf(head), length };
        ws();
        if (s[i] === '|') {
          const q = s.slice(i + 1).match(/^\s*"[^"]*"\s*\|/);
          const close = q ? i + q[0].length : s.indexOf('|', i + 1);
          if (close < 0) return undefined;
          l.label = decodeLabel(unquote(s.slice(i + 1, close).trim()));
          i = close + 1;
        }
        return l;
      }
    }
    TEXT_OPEN_RE.lastIndex = i;
    const t = TEXT_OPEN_RE.exec(s);
    if (!t) return undefined;
    const open = t[2]!;
    const from = TEXT_OPEN_RE.lastIndex;
    const closeRe =
      open === '--'
        ? /(-{2,})(>|[xo](?![\p{L}\p{N}_]))|(-{3,})/uy
        : open === '=='
          ? /(={2,})(>|[xo](?![\p{L}\p{N}_]))|(={3,})/uy
          : /\.(-+)(>|[xo](?![\p{L}\p{N}_]))?/uy;
    for (let j = from; j < s.length; j++) {
      if (j > from && !/\s/.test(s[j - 1]!) && open !== '-.') continue;
      closeRe.lastIndex = j;
      const c = closeRe.exec(s);
      if (!c) continue;
      const label = decodeLabel(unquote(s.slice(from, j).trim()));
      if (!label) continue;
      const kind: MermaidLine = open === '-.' ? 'dotted' : open === '==' ? 'thick' : 'solid';
      const head = c[2];
      const length =
        kind === 'dotted'
          ? 1
          : c[3]
            ? Math.max(1, c[3].length - 2)
            : Math.max(1, (c[1]?.length ?? 2) - 1);
      i = closeRe.lastIndex;
      return { line: kind, start: endOf(t[1]), end: endOf(head), length, label };
    }
    return undefined;
  };

  let left = group();
  if (!left) {
    fail('the node in');
    return { mentions, edges, markers };
  }
  for (;;) {
    ws();
    if (i >= s.length) break;
    const l = link();
    if (!l) {
      fail('the link in');
      break;
    }
    const right = group();
    if (!right) {
      fail('the node after a link in');
      break;
    }
    if (l.start === 'circle' || l.start === 'cross' || l.end === 'circle' || l.end === 'cross')
      markers = true;
    for (const a of left)
      for (const b of right)
        edges.push({
          from: a,
          to: b,
          ...(l.label ? { label: l.label } : {}),
          line: l.line,
          start: l.start,
          end: l.end,
          length: l.length,
        });
    left = right;
  }
  return { mentions, edges, markers };
}

function clip(s: string): string {
  return s.length > 40 ? `${s.slice(0, 37)}…` : s;
}

// ---------------------------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------------------------

export type KitShape = 'rect' | 'pill' | 'circle' | 'diamond' | 'cylinder';

export interface LaidBox {
  id: string;
  /** The node's id in the Mermaid text. */
  mermaidId: string;
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
  shape: KitShape;
}

export interface LaidGroup {
  id: string;
  mermaidId: string;
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
  depth: number;
}

export interface LaidArrow {
  id?: string;
  from: string;
  to: string;
  points: Point[];
  label?: string;
  head: 'end' | 'start' | 'both' | 'none';
  dashed: boolean;
  tone?: 'accent';
}

export interface MermaidLayout {
  width: number;
  height: number;
  direction: MermaidDirection;
  /** The font size of box labels: 13, or 12 or 11 when the chart had to shrink to fit. */
  size: number;
  title: string;
  boxes: LaidBox[];
  groups: LaidGroup[];
  arrows: LaidArrow[];
  warnings: string[];
}

export interface MermaidOptions {
  /** The frame width. Defaults to 720. */
  width?: number;
}

const MARGIN = 16;
const GROUP_TOP = 34;
const GROUP_PAD = 16;
const LABEL_SIZE = 11;

export function kitShape(shape: MermaidShape): KitShape {
  switch (shape) {
    case 'rhombus':
      return 'diamond';
    case 'stadium':
    case 'round':
      return 'pill';
    case 'circle':
    case 'doublecircle':
      return 'circle';
    case 'cylinder':
      return 'cylinder';
    default:
      return 'rect';
  }
}

/** Lay a flowchart out for the frame: boxes sized to their words, connectors routed at right angles. */
export function layoutMermaid(
  input: string | MermaidFlowchart,
  opts: MermaidOptions = {},
): MermaidLayout {
  const chart = typeof input === 'string' ? parseMermaidFlowchart(input) : input;
  const width = opts.width ?? 720;
  const warnings = [...chart.warnings];
  const ids = assignIds(chart);

  const base = chart.direction;
  const horizontal = base === 'LR' || base === 'RL';
  const alt: MermaidDirection =
    base === 'LR' ? 'TB' : base === 'RL' ? 'BT' : base === 'TB' ? 'LR' : 'RL';
  const attempts: Attempt[] = [
    { dir: base, tight: false, font: 13 },
    { dir: base, tight: true, font: 13 },
    ...(horizontal
      ? [
          { dir: alt, tight: false, font: 13 },
          { dir: alt, tight: true, font: 13 },
          { dir: alt, tight: true, font: 12 },
          { dir: alt, tight: true, font: 11 },
        ]
      : [
          { dir: base, tight: true, font: 12 },
          { dir: base, tight: true, font: 11 },
          { dir: alt, tight: true, font: 13 },
          { dir: alt, tight: true, font: 11 },
        ]),
    // Last resorts for dense charts: narrower boxes and closer spacing.
    { dir: base, tight: true, font: 11, compact: true },
    { dir: alt, tight: true, font: 11, compact: true },
  ] as Attempt[];
  let best: Laid | undefined;
  for (const a of attempts) {
    const r = layoutOnce(chart, ids, a, width);
    if (!best || r.overflow < best.overflow) best = r;
    if (r.overflow <= 0) break;
  }
  const r = best!;
  if (r.overflow > 0) {
    warnings.push(
      `The flowchart is ${Math.round(r.overflow)}px wider than the ${width}px frame even with smaller text; consider splitting it.`,
    );
  }
  if (r.attempt.dir !== base) {
    warnings.push(
      `The flowchart is drawn ${dirWords(r.attempt.dir)} instead of ${dirWords(base)}, so it fits the ${width}px frame.`,
    );
  }
  if (r.attempt.font !== 13) {
    warnings.push(`Box text is set at ${r.attempt.font}px so the flowchart fits the frame.`);
  }
  const title = chart.title?.trim() || defaultTitle(chart);
  return {
    width,
    height: r.height,
    direction: r.attempt.dir,
    size: r.attempt.font,
    title,
    boxes: r.boxes,
    groups: r.groups,
    arrows: r.arrows,
    warnings,
  };
}

function dirWords(d: MermaidDirection): string {
  return d === 'TB'
    ? 'top to bottom'
    : d === 'BT'
      ? 'bottom to top'
      : d === 'LR'
        ? 'left to right'
        : 'right to left';
}

function defaultTitle(chart: MermaidFlowchart): string {
  const words = chart.nodes.map((n) => n.label.replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (!words.length) return 'Flowchart';
  const shown = words.slice(0, 3).join(', ');
  return `Flowchart: ${shown}${words.length > 3 ? ` and ${words.length - 3} more` : ''}`;
}

interface Ids {
  node: Map<string, string>;
  group: Map<string, string>;
  edge: Map<number, string>;
}

/** Diagram ids from Mermaid ids: `/^[A-Za-z][\w.-]*$/`, unique across boxes, groups and labels. */
function assignIds(chart: MermaidFlowchart): Ids {
  const used = new Set<string>();
  const take = (raw: string, fallback: string) => {
    let id = raw
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^\w.-]+/g, '_')
      .replace(/^[^A-Za-z]+/, (m) => (m ? `${fallback}${m.replace(/^[^\w]+/, '')}` : ''))
      .replace(/[._-]+$/, '');
    if (!/^[A-Za-z]/.test(id)) id = `${fallback}${id}`;
    if (!/^[A-Za-z][\w.-]*$/.test(id)) id = fallback;
    let out = id;
    for (let k = 2; used.has(out) || out.endsWith('.note'); k++) out = `${id}-${k}`;
    used.add(out);
    return out;
  };
  const node = new Map<string, string>();
  const group = new Map<string, string>();
  for (const n of chart.nodes) node.set(n.id, take(n.id, 'n'));
  for (const g of chart.subgraphs) group.set(g.id, take(g.id, 'group'));
  const edge = new Map<number, string>();
  let k = 1;
  chart.edges.forEach((e, i) => {
    if (!e.label) return;
    while (used.has(`e${k}`)) k++;
    edge.set(i, `e${k}`);
    used.add(`e${k}`);
    k++;
  });
  return { node, group, edge };
}

interface Attempt {
  dir: MermaidDirection;
  tight: boolean;
  font: 13 | 12 | 11;
  compact?: boolean;
}

interface Laid {
  attempt: Attempt;
  overflow: number;
  height: number;
  boxes: LaidBox[];
  groups: LaidGroup[];
  arrows: LaidArrow[];
}

interface R {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The size of a box for its words, matching how `Box` wraps them. */
export function boxSize(
  label: string,
  shape: KitShape,
  font = 13,
  compact = false,
): { w: number; h: number } {
  const lh = lineHeight(font);
  const wrapMax = compact ? 88 : font === 13 ? 150 : font === 12 ? 134 : 118;
  const words = label.split(/\s+/).filter(Boolean).join(' ');
  const block = (inner: number) => {
    const lines = wrapText(label, inner, font, 600);
    return {
      whole: lines.join(' ').replace(/\s+/g, ' ').trim() === words,
      tw: Math.max(0, ...lines.map((l) => measureText(l, font, 600))),
      th: lines.length * lh,
    };
  };
  const even = (n: number) => Math.ceil(n / 2) * 2;
  if (shape === 'diamond') {
    let best = { w: 0, h: 0, cost: Infinity };
    // Text fits a rhombus when tw / w + th / h <= 1; Box wraps it at half the width.
    for (let w = 96; w <= 360; w += 4) {
      const { tw, th, whole } = block(w / 2);
      if (!whole) continue;
      const a = tw / w;
      const h = even(Math.max(52, th / (1 - a - 0.1)));
      if (h > w * 0.9) continue;
      const cost = w * h * (1 + Math.abs(Math.log(w / h / 2.2)));
      if (cost < best.cost) best = { w, h, cost };
    }
    if (best.w) return { w: best.w, h: best.h };
    const { th } = block(170);
    return { w: 340, h: even(Math.max(56, th * 3)) };
  }
  if (shape === 'circle') {
    for (let s = 56; s <= 260; s += 4) {
      const { tw, th, whole } = block(s * 0.7);
      if (whole && Math.hypot(tw, th) <= s - 10) return { w: s, h: s };
    }
    return { w: 260, h: 260 };
  }
  const first = block(wrapMax);
  const minW = compact ? 72 : font === 13 ? 112 : 100;
  let h = Math.max(40, first.th + 20);
  if (shape === 'cylinder') h = Math.max(60, first.th + 2 * 10 + 22);
  let w = Math.max(minW, first.tw + 24 + (shape === 'pill' ? h * 0.5 : 16));
  w = even(w);
  // Box wraps at w - 24; when that joins lines, the box gets shorter.
  const again = block(w - 24);
  if (again.th < first.th) {
    h = shape === 'cylinder' ? Math.max(60, again.th + 42) : Math.max(40, again.th + 20);
  }
  return { w, h: even(h) };
}

function layoutOnce(chart: MermaidFlowchart, ids: Ids, at: Attempt, frame: number): Laid {
  const g = new dagre.graphlib.Graph({ compound: true, multigraph: true });
  const lr = at.dir === 'LR' || at.dir === 'RL';
  g.setGraph({
    rankdir: at.dir,
    nodesep: at.compact ? 14 : at.tight ? 20 : lr ? 24 : 32,
    ranksep: at.compact ? 36 : at.tight ? 40 : lr ? 56 : 52,
    edgesep: 14,
    marginx: 0,
    marginy: 0,
  });
  g.setDefaultEdgeLabel(() => ({}));
  const sizes = new Map<string, { w: number; h: number; shape: KitShape }>();
  for (const n of chart.nodes) {
    const shape = kitShape(n.shape);
    const s = boxSize(n.label, shape, at.font, at.compact);
    sizes.set(n.id, { ...s, shape });
    g.setNode(`n:${n.id}`, { width: s.w, height: s.h });
  }
  // Subgraphs with no nodes anywhere inside are dropped.
  const sgById = new Map(chart.subgraphs.map((s) => [s.id, s]));
  const leaves = new Map<string, string[]>();
  const leavesOf = (id: string): string[] => {
    const hit = leaves.get(id);
    if (hit) return hit;
    const sg = sgById.get(id)!;
    const out = [...sg.nodes];
    for (const c of chart.subgraphs) if (c.parent === id) out.push(...leavesOf(c.id));
    leaves.set(id, out);
    return out;
  };
  const live = chart.subgraphs.filter((s) => leavesOf(s.id).length > 0);
  for (const s of live) g.setNode(`g:${s.id}`, {});
  for (const s of live)
    if (s.parent && sgById.has(s.parent)) g.setParent(`g:${s.id}`, `g:${s.parent}`);
  for (const n of chart.nodes)
    if (n.parent && sgById.has(n.parent)) g.setParent(`n:${n.id}`, `g:${n.parent}`);

  const endpoint = (id: string): string | undefined =>
    sizes.has(id)
      ? `n:${id}`
      : sgById.has(id)
        ? leavesOf(id)[0]
          ? `n:${leavesOf(id)[0]}`
          : undefined
        : undefined;
  chart.edges.forEach((e, i) => {
    const v = endpoint(e.from);
    const w = endpoint(e.to);
    if (!v || !w) return;
    if (v === w && (sgById.has(e.from) || sgById.has(e.to))) return;
    const lab = e.label ? labelSize(e.label) : { w: 0, h: 0 };
    g.setEdge(
      v,
      w,
      {
        minlen: e.length,
        width: lab.w ? lab.w + 8 : 0,
        height: lab.h ? lab.h + 6 : 0,
        labelpos: 'c',
      },
      `e${i}`,
    );
  });
  dagre.layout(g);

  // Read the layout back in floats.
  const boxes = new Map<string, R>();
  for (const n of chart.nodes) {
    const d = g.node(`n:${n.id}`) as { x: number; y: number; width: number; height: number };
    boxes.set(n.id, { x: d.x - d.width / 2, y: d.y - d.height / 2, w: d.width, h: d.height });
  }
  const groups = new Map<string, R>();
  for (const s of live) {
    const d = g.node(`g:${s.id}`) as { x: number; y: number; width: number; height: number };
    groups.set(s.id, { x: d.x - d.width / 2, y: d.y - d.height / 2, w: d.width, h: d.height });
  }
  const edgePts = new Map<number, { pts: Point[]; label?: Point }>();
  for (const e of g.edges()) {
    const d = g.edge(e) as { points?: { x: number; y: number }[]; x?: number; y?: number };
    const i = Number(String(e.name).slice(1));
    edgePts.set(i, {
      pts: (d.points ?? []).map((p) => [p.x, p.y] as Point),
      ...(chart.edges[i]?.label && d.x !== undefined ? { label: [d.x, d.y!] as Point } : {}),
    });
  }

  // Room for each subgraph's title and padding, by moving everything past a cut line.
  const insert = (axis: 0 | 1, cut: number, by: number) => {
    if (by <= 0) return;
    const mv = (r: R) => {
      const a0 = axis === 0 ? r.x : r.y;
      const a1 = a0 + (axis === 0 ? r.w : r.h);
      const n0 = a0 > cut ? a0 + by : a0;
      const n1 = a1 > cut ? a1 + by : a1;
      if (axis === 0) {
        r.x = n0;
        r.w = n1 - n0;
      } else {
        r.y = n0;
        r.h = n1 - n0;
      }
    };
    for (const r of boxes.values()) {
      const c = axis === 0 ? r.x + r.w / 2 : r.y + r.h / 2;
      if (c > cut) {
        if (axis === 0) r.x += by;
        else r.y += by;
      }
    }
    for (const r of groups.values()) mv(r);
    for (const ep of edgePts.values()) {
      ep.pts = ep.pts.map((p) =>
        p[axis] > cut ? (axis === 0 ? [p[0] + by, p[1]] : [p[0], p[1] + by]) : p,
      );
      if (ep.label && ep.label[axis] > cut)
        ep.label = axis === 0 ? [ep.label[0] + by, ep.label[1]] : [ep.label[0], ep.label[1] + by];
    }
  };
  const depthOf = (id: string): number => {
    let d = 0;
    for (let p = sgById.get(id)?.parent; p && d < 50; p = sgById.get(p)?.parent) d++;
    return d;
  };
  const kids = (id: string): R[] => [
    ...sgById.get(id)!.nodes.map((n) => boxes.get(n)!),
    ...live.filter((c) => c.parent === id).map((c) => groups.get(c.id)!),
  ];
  const ordered = [...live].sort((a, b) => depthOf(a.id) - depthOf(b.id));
  for (const s of ordered) {
    const r = groups.get(s.id)!;
    const ks = () => kids(s.id);
    const top = Math.min(...ks().map((k) => k.y));
    insert(1, r.y + 0.5, r.y + (s.title ? GROUP_TOP : GROUP_PAD + 4) - top);
    const bottom = Math.max(...ks().map((k) => k.y + k.h));
    insert(1, r.y + r.h - 0.5, bottom + GROUP_PAD - (r.y + r.h));
    const left = Math.min(...ks().map((k) => k.x));
    insert(0, r.x + 0.5, r.x + GROUP_PAD - left);
    const right = Math.max(...ks().map((k) => k.x + k.w));
    insert(0, r.x + r.w - 0.5, right + GROUP_PAD - (r.x + r.w));
    const need = s.title ? measureText(s.title.replace(/\n/g, ' '), 11, 600) + 32 : 0;
    insert(0, r.x + r.w - 0.5, need - r.w);
  }

  // Snap to whole pixels before routing, so straight lines stay straight.
  const snap = (r: R): R => {
    const x0 = Math.round(r.x);
    const y0 = Math.round(r.y);
    return { x: x0, y: y0, w: Math.round(r.x + r.w) - x0, h: Math.round(r.y + r.h) - y0 };
  };
  for (const [k, r] of boxes) boxes.set(k, snap(r));
  for (const [k, r] of groups) groups.set(k, snap(r));

  const router = new Router(at.dir, chart, boxes, groups, sizes, edgePts);
  const routes = router.route();

  // Bounds of everything drawn, then centre in the frame.
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const grow = (r: R) => {
    x0 = Math.min(x0, r.x);
    y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.w);
    y1 = Math.max(y1, r.y + r.h);
  };
  for (const r of boxes.values()) grow(r);
  for (const r of groups.values()) grow(r);
  for (const rt of routes) {
    for (const p of rt.points) grow({ x: p[0] - 5, y: p[1] - 5, w: 10, h: 10 });
    if (rt.labelBox) grow(rt.labelBox);
  }
  if (!Number.isFinite(x0)) {
    x0 = 0;
    y0 = 0;
    x1 = 0;
    y1 = 0;
  }
  const contentW = x1 - x0;
  const overflow = contentW - (frame - 2 * MARGIN);
  const dx = Math.round(Math.max(MARGIN, (frame - contentW) / 2) - x0);
  const dy = Math.round(MARGIN - y0);
  const mv = (p: Point): Point => [p[0] + dx, p[1] + dy];

  const outBoxes: LaidBox[] = chart.nodes.map((n) => {
    const r = boxes.get(n.id)!;
    return {
      id: ids.node.get(n.id)!,
      mermaidId: n.id,
      x: r.x + dx,
      y: r.y + dy,
      w: r.w,
      h: r.h,
      label: n.label,
      shape: sizes.get(n.id)!.shape,
    };
  });
  const outGroups: LaidGroup[] = ordered.map((s) => {
    const r = groups.get(s.id)!;
    return {
      id: ids.group.get(s.id)!,
      mermaidId: s.id,
      x: r.x + dx,
      y: r.y + dy,
      w: r.w,
      h: r.h,
      label: s.title,
      depth: depthOf(s.id),
    };
  });
  const outArrows: LaidArrow[] = routes
    .filter((rt) => chart.edges[rt.index]!.line !== 'invisible')
    .map((rt) => {
      const e = chart.edges[rt.index]!;
      const id = ids.edge.get(rt.index);
      const start = e.start !== 'none';
      const end = e.end !== 'none';
      return {
        ...(id ? { id } : {}),
        from: e.from,
        to: e.to,
        points: rt.points.map(mv),
        ...(e.label ? { label: e.label } : {}),
        head: start && end ? 'both' : start ? 'start' : end ? 'end' : 'none',
        dashed: e.line === 'dotted',
        ...(e.line === 'thick' ? { tone: 'accent' as const } : {}),
      };
    });
  return {
    attempt: at,
    overflow,
    height: Math.ceil(y1 + dy + MARGIN),
    boxes: outBoxes,
    groups: outGroups,
    arrows: outArrows,
  };
}

/** The size of an edge label as `Arrow` draws it (11px, one line per "\n"). */
function labelSize(label: string): { w: number; h: number } {
  const lines = label.split('\n');
  return {
    w: Math.max(...lines.map((l) => measureText(l, LABEL_SIZE, 400))),
    h: lines.length * lineHeight(LABEL_SIZE),
  };
}

/** Where `Arrow` will draw a label for these points, as a box including its halo. */
export function arrowLabelBox(points: readonly Point[], label: string): R {
  const at = labelPoint(points);
  const s = labelSize(label);
  return { x: at[0] - s.w / 2 - 3, y: at[1] - s.h / 2 - 2, w: s.w + 6, h: s.h + 4 };
}

// ---------------------------------------------------------------------------------------------
// Routing, in a frame where the flow always runs down: u across, v along the flow.
// ---------------------------------------------------------------------------------------------

type Side = 'top' | 'bottom' | 'left' | 'right';

interface NBox {
  key: string;
  real: R;
  shape: KitShape;
  u0: number;
  u1: number;
  v0: number;
  v1: number;
  cu: number;
  cv: number;
}

interface Band {
  v0: number;
  v1: number;
}

interface Jog {
  plan: Plan;
  /** Index into plan.us of the vertical the jog leaves. */
  at: number;
  lo: number;
  hi: number;
  ua: number;
  ub: number;
  key: string;
  v?: number;
}

interface Plan {
  index: number;
  kind: 'flow' | 'fixed';
  reversed: boolean;
  /** For flow plans: start and end boxes (in flow order) and the verticals' u. */
  s?: NBox;
  t?: NBox;
  us: number[];
  bands: number[];
  labelAt?: number;
  /** Where along the flow the label's reserved place is. */
  labelV?: number;
  /** For fixed plans: the points. */
  pts?: Point[];
  jogs: Jog[];
}

interface Routed {
  index: number;
  points: Point[];
  labelBox?: R;
}

class Router {
  private nb = new Map<string, NBox>();
  private gb = new Map<string, NBox>();
  private bands: Band[] = [];
  private lanes: { u: number; v0: number; v1: number }[] = [];
  private placedLabels: R[] = [];
  /** Corners of diamonds and circles already taken by a side route, as "key|side". */
  private corners = new Set<string>();

  constructor(
    private dir: MermaidDirection,
    private chart: MermaidFlowchart,
    boxes: Map<string, R>,
    groups: Map<string, R>,
    private sizes: Map<string, { shape: KitShape }>,
    private edgePts: Map<number, { pts: Point[]; label?: Point }>,
  ) {
    for (const [k, r] of boxes) this.nb.set(k, this.nbox(k, r, sizes.get(k)!.shape));
    for (const [k, r] of groups) this.gb.set(k, this.nbox(k, r, 'rect'));
  }

  /**
   * Bands: the stretches of v taken by boxes and by the labels of connectors that follow the
   * layout, which connectors cross only at their own dummy positions.
   */
  private buildBands(flow: Set<number>): void {
    const spans: Band[] = [...this.nb.values()].map((b) => ({ v0: b.v0, v1: b.v1 }));
    for (const [i, ep] of this.edgePts) {
      const e = this.chart.edges[i]!;
      if (!ep.label || !e.label || !flow.has(i)) continue;
      const s = labelSize(e.label);
      const q = this.toN(ep.label);
      const half = (this.dir === 'LR' || this.dir === 'RL' ? s.w : s.h) / 2 + 2;
      spans.push({ v0: q[1] - half, v1: q[1] + half });
    }
    spans.sort((a, b) => a.v0 - b.v0);
    for (const s of spans) {
      const last = this.bands[this.bands.length - 1];
      if (last && s.v0 < last.v1 - 0.5) last.v1 = Math.max(last.v1, s.v1);
      else this.bands.push({ ...s });
    }
  }

  // Frame conversion -------------------------------------------------------------------------

  toN(p: Point): Point {
    switch (this.dir) {
      case 'TB':
        return [p[0], p[1]];
      case 'BT':
        return [p[0], -p[1]];
      case 'LR':
        return [p[1], p[0]];
      case 'RL':
        return [p[1], -p[0]];
    }
  }

  fromN(q: Point): Point {
    switch (this.dir) {
      case 'TB':
        return [q[0], q[1]];
      case 'BT':
        return [q[0], -q[1]];
      case 'LR':
        return [q[1], q[0]];
      case 'RL':
        return [-q[1], q[0]];
    }
  }

  private nbox(key: string, r: R, shape: KitShape): NBox {
    const a = this.toN([r.x, r.y]);
    const b = this.toN([r.x + r.w, r.y + r.h]);
    const u0 = Math.min(a[0], b[0]);
    const u1 = Math.max(a[0], b[0]);
    const v0 = Math.min(a[1], b[1]);
    const v1 = Math.max(a[1], b[1]);
    return { key, real: r, shape, u0, u1, v0, v1, cu: (u0 + u1) / 2, cv: (v0 + v1) / 2 };
  }

  /** The real side that a side in the flow frame is. */
  private realSide(n: Side): Side {
    const map: Record<MermaidDirection, Record<Side, Side>> = {
      TB: { top: 'top', bottom: 'bottom', left: 'left', right: 'right' },
      BT: { top: 'bottom', bottom: 'top', left: 'left', right: 'right' },
      LR: { top: 'left', bottom: 'right', left: 'top', right: 'bottom' },
      RL: { top: 'right', bottom: 'left', left: 'top', right: 'bottom' },
    };
    return map[this.dir][n];
  }

  /** The point on a box's outline on flow-frame side `n`, at cross coordinate `c`. */
  port(b: NBox, n: Side, c: number): Point {
    const side = this.realSide(n);
    // The real coordinate along that side, from c (u for top/bottom, v for left/right).
    const probe: Point = n === 'top' || n === 'bottom' ? [c, b.cv] : [b.cu, c];
    const rp = this.fromN(probe);
    const along = side === 'top' || side === 'bottom' ? rp[0] : rp[1];
    return this.toN(realBoundary(b.real, b.shape, side, along));
  }

  /** The range of cross coordinates a connector may use on side `n`. */
  portRange(b: NBox, n: Side): [number, number] {
    const side = this.realSide(n);
    const [a0, a1] = realPortRange(b.real, b.shape, side);
    const p = this.toN(this.realAt(b.real, side, a0));
    const q = this.toN(this.realAt(b.real, side, a1));
    const k = n === 'top' || n === 'bottom' ? 0 : 1;
    return [Math.min(p[k], q[k]), Math.max(p[k], q[k])];
  }

  private realAt(r: R, side: Side, along: number): Point {
    return side === 'top' || side === 'bottom' ? [along, r.y] : [r.x, along];
  }

  // Planning ---------------------------------------------------------------------------------

  route(): Routed[] {
    const plans: Plan[] = [];
    // Fixed shapes first (loops, side exits), so flow routes can see them.
    const order = this.chart.edges.map((_, i) => i);
    for (const i of order) {
      const p = this.plan(i);
      if (p) plans.push(p);
    }
    this.buildBands(new Set(plans.filter((p) => p.kind === 'flow').map((p) => p.index)));
    for (let k = 0; k < plans.length; k++) {
      const p = plans[k]!;
      if (p.kind === 'flow') plans[k] = this.flowPlan(p.index, p.s!, p.t!, p.reversed);
    }
    this.spreadEnds(plans);
    this.placeJogs(plans);
    const out: Routed[] = [];
    for (const p of plans) {
      let pts = p.kind === 'fixed' ? p.pts! : this.flowPoints(p);
      pts = simplify(pts).map((q) => this.fromN(q));
      if (p.reversed) pts.reverse();
      pts = pts.map((q) => [Math.round(q[0]), Math.round(q[1])] as Point);
      const e = this.chart.edges[p.index]!;
      let labelBox: R | undefined;
      if (e.label) {
        const want = p.kind === 'flow' && p.labelAt !== undefined ? this.labelSegment(p, pts) : -1;
        pts = this.placeLabel(pts, e.label, want);
        labelBox = arrowLabelBox(pts, e.label);
        this.placedLabels.push(labelBox);
      }
      out.push({ index: p.index, points: pts, ...(labelBox ? { labelBox } : {}) });
    }
    out.sort((a, b) => a.index - b.index);
    return out;
  }

  private box(id: string): NBox | undefined {
    return this.nb.get(id) ?? this.gb.get(id);
  }

  private plan(i: number): Plan | undefined {
    const e = this.chart.edges[i]!;
    const a = this.box(e.from);
    const b = this.box(e.to);
    if (!a || !b) return undefined;
    const base = { index: i, jogs: [] as Jog[], us: [] as number[], bands: [] as number[] };
    if (a === b) return { ...base, kind: 'fixed', reversed: false, pts: this.selfLoop(a) };
    if (this.gb.has(e.from) || this.gb.has(e.to)) {
      return { ...base, kind: 'fixed', reversed: false, pts: this.direct(a, b) };
    }
    const forward = a.cv < b.cv - 1;
    if (!forward && Math.abs(a.cv - b.cv) <= 1) {
      return { ...base, kind: 'fixed', reversed: false, pts: this.sideways(a, b) };
    }
    if (forward && a.shape === 'diamond') {
      const l = this.lRoute(a, b, e.label);
      if (l) return { ...base, kind: 'fixed', reversed: false, pts: l };
    }
    if (!forward) {
      const l = this.backL(a, b, e.label);
      if (l) return { ...base, kind: 'fixed', reversed: false, pts: l };
      const loop = this.sideLoop(a, b, e.label);
      if (loop) return { ...base, kind: 'fixed', reversed: false, pts: loop };
    }
    return { ...base, kind: 'flow', reversed: !forward, s: forward ? a : b, t: forward ? b : a };
  }

  private flowPlan(i: number, s: NBox, t: NBox, reversed: boolean): Plan {
    const ep = this.edgePts.get(i);
    let inner = (ep?.pts ?? []).slice(1, -1).map((p) => this.toN(p));
    if (reversed) inner = inner.reverse();
    const labelN = ep?.label ? this.toN(ep.label) : undefined;
    const sb = this.bandOf(s.cv);
    const tb = this.bandOf(t.cv);
    const us: number[] = [s.cu];
    const bands: number[] = [sb];
    let labelAt: number | undefined;
    for (const q of inner) {
      const bi = this.bandOf(q[1]);
      if (bi < 0 || bi <= bands[bands.length - 1]! || bi >= tb) continue;
      us.push(Math.round(q[0]));
      bands.push(bi);
      if (labelN && Math.abs(q[1] - labelN[1]) < 1 && Math.abs(q[0] - labelN[0]) < 1)
        labelAt = us.length - 1;
    }
    if (labelN && labelAt === undefined) {
      const bi = this.bandOf(labelN[1]);
      if (bi > bands[bands.length - 1]! && bi < tb) {
        us.push(Math.round(labelN[0]));
        bands.push(bi);
        labelAt = us.length - 1;
      }
    }
    us.push(t.cu);
    bands.push(tb);
    // Straight where the ends allow it: leave or enter off-centre rather than bend.
    const [sr0, sr1] = this.portRange(s, 'bottom');
    const [tr0, tr1] = this.portRange(t, 'top');
    const n = us.length;
    const flat = (b: NBox) => b.shape !== 'diamond' && b.shape !== 'circle';
    if (n === 2 && flat(s) && flat(t)) {
      const lo = Math.max(sr0, tr0);
      const hi = Math.min(sr1, tr1);
      if (lo <= hi) {
        const mid = clamp(Math.round((s.cu + t.cu) / 2), lo, hi);
        const c = clamp(t.cu, lo, hi) === t.cu ? t.cu : clamp(s.cu, lo, hi) === s.cu ? s.cu : mid;
        us[0] = c;
        us[1] = c;
      }
    } else if (n === 2) {
      // A corner on one end: move the flat end in line with it when it can.
      if (flat(s) && t.cu >= sr0 && t.cu <= sr1) us[0] = us[1] = t.cu;
      else if (flat(t) && s.cu >= tr0 && s.cu <= tr1) us[0] = us[1] = s.cu;
    } else if (n > 2) {
      if (flat(s) && us[1]! >= sr0 && us[1]! <= sr1) us[0] = us[1]!;
      if (flat(t) && us[n - 2]! >= tr0 && us[n - 2]! <= tr1) us[n - 1] = us[n - 2]!;
    }
    return {
      index: i,
      kind: 'flow',
      reversed,
      s,
      t,
      us,
      bands,
      ...(labelAt !== undefined && labelN ? { labelAt, labelV: labelN[1] } : {}),
      jogs: [],
    };
  }

  private bandOf(v: number): number {
    return this.bands.findIndex((b) => v >= b.v0 - 0.5 && v <= b.v1 + 0.5);
  }

  /** Several connectors meeting one side at the same point are spread along it. */
  private spreadEnds(plans: Plan[]): void {
    interface End {
      plan: Plan;
      first: boolean;
      approach: number;
      head: boolean;
    }
    const sides = new Map<string, { box: NBox; side: Side; ends: End[] }>();
    for (const p of plans) {
      if (p.kind !== 'flow') continue;
      const e = this.chart.edges[p.index]!;
      const n = p.us.length;
      // In flow order the plan starts at s (bottom side) and ends at t (top side).
      const headAtT = p.reversed ? e.start !== 'none' : e.end !== 'none';
      const headAtS = p.reversed ? e.end !== 'none' : e.start !== 'none';
      const add = (box: NBox, side: Side, end: End) => {
        const k = `${box.key}|${side}`;
        const entry = sides.get(k) ?? { box, side, ends: [] };
        entry.ends.push(end);
        sides.set(k, entry);
      };
      add(p.s!, 'bottom', { plan: p, first: true, approach: p.us[1]!, head: headAtS });
      add(p.t!, 'top', { plan: p, first: false, approach: p.us[n - 2]!, head: headAtT });
    }
    for (const { box, side, ends } of sides.values()) {
      if (ends.length < 2) continue;
      const [r0, r1] = this.portRange(box, side);
      if (r1 - r0 < 8) continue;
      const at = (x: End) => (x.first ? x.plan.us[0]! : x.plan.us[x.plan.us.length - 1]!);
      // Departures without heads share one trunk; every head gets its own point.
      const items: { ends: End[]; approach: number; u: number }[] = [];
      const style = (x: End) => this.chart.edges[x.plan.index]!.line;
      const trunk = ends.filter((x) => !x.head && x.first && style(x) === 'solid');
      const centred = trunk.filter((x) => Math.abs(at(x) - box.cu) < 1);
      if (centred.length) {
        items.push({
          ends: centred,
          approach: centred.reduce((s, x) => s + x.approach, 0) / centred.length,
          u: box.cu,
        });
      }
      for (const x of ends)
        if (!centred.includes(x)) items.push({ ends: [x], approach: x.approach, u: at(x) });
      const clash = items.some((a, i) => items.some((b, j) => j > i && Math.abs(a.u - b.u) < 10));
      if (!clash) continue;
      items.sort((a, b) => a.approach - b.approach || a.u - b.u);
      const m = items.length;
      const gap = Math.min(18, (r1 - r0) / Math.max(1, m - 1));
      const corner = box.shape === 'diamond' || box.shape === 'circle';
      // On a corner, departures stay on the corner and heads move off it to either side.
      const offsets = items.map((_, k) => (k - (m - 1) / 2) * gap);
      if (corner && centred.length) {
        const ti = items.findIndex((it) => it.ends === centred);
        const shift = offsets[ti]!;
        for (let k = 0; k < m; k++) offsets[k] = offsets[k]! - shift;
      }
      items.forEach((it, k) => {
        const u = Math.round(clamp(box.cu + offsets[k]!, r0, r1));
        for (const x of it.ends) {
          const us = x.plan.us;
          const straight = us.length === 2 && Math.abs(us[0]! - us[1]!) < 0.5;
          if (x.first) us[0] = u;
          else us[us.length - 1] = u;
          // Keep a straight connector straight by moving its other end too, where it can.
          if (straight) {
            const other = x.first ? x.plan.t! : x.plan.s!;
            const [o0, o1] = this.portRange(other, x.first ? 'top' : 'bottom');
            const flat = other.shape !== 'diamond' && other.shape !== 'circle';
            if (flat && u >= o0 && u <= o1) us[x.first ? 1 : 0] = u;
          }
        }
      });
    }
  }

  /** Choose where each bend between two bands runs, keeping different connectors apart. */
  private placeJogs(plans: Plan[]): void {
    // A label may slide sideways onto a straight line when nothing is in the way.
    for (const p of plans) {
      if (p.kind !== 'flow' || p.labelAt === undefined || p.labelV === undefined) continue;
      const e = this.chart.edges[p.index]!;
      const k = p.labelAt;
      const s = labelSize(e.label ?? '');
      const lr = this.dir === 'LR' || this.dir === 'RL';
      const halfU = (lr ? s.h : s.w) / 2 + 6;
      const n = p.us.length;
      // A port another connector also uses is a shared trunk: a label there would sit on both.
      const shared = (box: NBox, u: number) =>
        plans.some(
          (q) =>
            q !== p &&
            q.kind === 'flow' &&
            ((q.s === box && q.us[0] === u) || (q.t === box && q.us[q.us.length - 1] === u)),
        );
      for (const j of [k - 1, k + 1]) {
        const u = p.us[j];
        if (u === undefined || u === p.us[k]) continue;
        if (j === 0 && shared(p.s!, u)) continue;
        if (j === n - 1 && shared(p.t!, u)) continue;
        const hit =
          [...this.nb.values()].some(
            (b) =>
              b.u0 < u + halfU &&
              b.u1 > u - halfU &&
              Math.abs(b.cv - p.labelV!) < (b.v1 - b.v0) / 2 + 12,
          ) ||
          plans.some(
            (q) =>
              q !== p &&
              q.labelAt !== undefined &&
              Math.abs(q.labelV! - p.labelV!) < 24 &&
              Math.abs(q.us[q.labelAt]! - u) < halfU * 2,
          );
        if (!hit) {
          p.us[k] = u;
          break;
        }
      }
    }
    const all: Jog[] = [];
    for (const p of plans) {
      if (p.kind !== 'flow') continue;
      for (let k = 0; k + 1 < p.us.length; k++) {
        const ua = p.us[k]!;
        const ub = p.us[k + 1]!;
        if (Math.abs(ua - ub) < 0.5) continue;
        const top = k === 0 ? p.s!.v1 : this.bands[p.bands[k]!]!.v1;
        const bottom = k + 1 === p.us.length - 1 ? p.t!.v0 : this.bands[p.bands[k + 1]!]!.v0;
        const gapTop = Math.max(top, this.bands[p.bands[k]!]!.v1);
        const gapBottom = Math.min(bottom, this.bands[p.bands[k]! + 1]?.v0 ?? bottom);
        const [lo, hi] = this.freeStretch(gapTop, gapBottom, Math.min(ua, ub), Math.max(ua, ub));
        const line = this.chart.edges[p.index]!.line;
        const key = k === 0 && line === 'solid' ? `s:${p.s!.key}:${ua}` : `p:${p.index}:${k}`;
        const jog: Jog = {
          plan: p,
          at: k,
          lo,
          hi,
          ua: Math.min(ua, ub),
          ub: Math.max(ua, ub),
          key,
        };
        p.jogs.push(jog);
        all.push(jog);
      }
    }
    // Wider jogs first, so they take the middle of the channel.
    all.sort((a, b) => b.ub - b.ua - (a.ub - a.ua));
    const placed: Jog[] = [];
    for (const j of all) {
      const mid = Math.round((j.lo + j.hi) / 2);
      const same = placed.find((q) => q.key === j.key && q.v! >= j.lo && q.v! <= j.hi);
      if (same) {
        j.v = same.v!;
        placed.push(j);
        continue;
      }
      const tries = [0, -6, 6, -12, 12, -18, 18, -24, 24, -30, 30];
      let v = mid;
      let fewest = Infinity;
      for (const t of tries) {
        const c = mid + t;
        if (c < j.lo || c > j.hi) continue;
        const hits = placed.filter(
          (q) => q.key !== j.key && Math.abs(q.v! - c) < 5 && q.ua < j.ub - 1 && j.ua < q.ub - 1,
        ).length;
        if (hits < fewest) {
          fewest = hits;
          v = c;
        }
        if (!hits) break;
      }
      j.v = v;
      placed.push(j);
    }
  }

  /** The longest stretch of [a, b] in v clear of group borders and titles over [ua, ub] in u. */
  private freeStretch(a: number, b: number, ua: number, ub: number): [number, number] {
    const lo0 = a + 5;
    const hi0 = b - 5;
    if (hi0 <= lo0) return [Math.round((a + b) / 2), Math.round((a + b) / 2)];
    const blocked: [number, number][] = [];
    for (const g of this.gb.values()) {
      for (const z of this.groupZones(g)) {
        if (z.u1 < ua || z.u0 > ub) continue;
        blocked.push([z.v0, z.v1]);
      }
    }
    blocked.sort((x, y) => x[0] - y[0]);
    let best: [number, number] = [lo0, hi0];
    let bestLen = -1;
    let cur = lo0;
    for (const [z0, z1] of [...blocked, [hi0, hi0] as [number, number]]) {
      const end = Math.min(z0, hi0);
      if (end - cur > bestLen) {
        bestLen = end - cur;
        best = [cur, end];
      }
      cur = Math.max(cur, z1);
      if (cur >= hi0) break;
    }
    if (bestLen < 0) return [Math.round((a + b) / 2), Math.round((a + b) / 2)];
    return [Math.ceil(best[0]), Math.floor(best[1])];
  }

  /** Where a group's own lines and title are, as rectangles a bend should not run along. */
  private groupZones(g: NBox): { u0: number; u1: number; v0: number; v1: number }[] {
    const r = g.real;
    const sub = this.chart.subgraphs.find((s) => s.id === g.key);
    const tw = sub?.title ? measureText(sub.title.replace(/\n/g, ' '), 11, 600) : 0;
    const real: R[] = [
      { x: r.x, y: r.y - 4, w: r.w, h: 8 },
      { x: r.x, y: r.y + r.h - 4, w: r.w, h: 8 },
      { x: r.x - 4, y: r.y, w: 8, h: r.h },
      { x: r.x + r.w - 4, y: r.y, w: 8, h: r.h },
    ];
    if (tw) real.push({ x: r.x + 8, y: r.y + 4, w: tw + 14, h: 26 });
    return real.map((z) => {
      const a = this.toN([z.x, z.y]);
      const b = this.toN([z.x + z.w, z.y + z.h]);
      return {
        u0: Math.min(a[0], b[0]),
        u1: Math.max(a[0], b[0]),
        v0: Math.min(a[1], b[1]),
        v1: Math.max(a[1], b[1]),
      };
    });
  }

  private flowPoints(p: Plan): Point[] {
    const n = p.us.length;
    const pts: Point[] = [this.port(p.s!, 'bottom', p.us[0]!)];
    for (let k = 0; k + 1 < n; k++) {
      const jog = p.jogs.find((j) => j.at === k);
      if (!jog) continue;
      pts.push([p.us[k]!, jog.v!], [p.us[k + 1]!, jog.v!]);
    }
    pts.push(this.port(p.t!, 'top', p.us[n - 1]!));
    // The start and end ports sit on the outline; keep the first and last legs straight.
    pts[0] = [p.us[0]!, pts[0]![1]];
    pts[pts.length - 1] = [p.us[n - 1]!, pts[pts.length - 1]![1]];
    return pts;
  }

  /** The index of the segment that runs through the label's reserved place. */
  private labelSegment(p: Plan, real: Point[]): number {
    if (p.labelAt === undefined || p.labelV === undefined) return -1;
    const at = this.fromN([p.us[p.labelAt]!, p.labelV]);
    let best = -1;
    let bestD = Infinity;
    for (let k = 1; k < real.length; k++) {
      const d = distToSeg(at, real[k - 1]!, real[k]!);
      if (d < bestD) {
        bestD = d;
        best = k - 1;
      }
    }
    return bestD < 4 ? best : -1;
  }

  /**
   * `Arrow` puts its label on the longest segment. Choose the segment the label should sit on (the
   * one through its reserved place, else the first that is clear of boxes and other labels) and
   * split longer segments into collinear parts so that one is the longest.
   */
  private placeLabel(pts: Point[], label: string, want: number): Point[] {
    const segs = pts.length - 1;
    const len = (k: number) => Math.hypot(pts[k + 1]![0] - pts[k]![0], pts[k + 1]![1] - pts[k]![1]);
    const s = labelSize(label);
    const boxAt = (k: number): R => {
      const c: Point = [(pts[k]![0] + pts[k + 1]![0]) / 2, (pts[k]![1] + pts[k + 1]![1]) / 2];
      return { x: c[0] - s.w / 2 - 3, y: c[1] - s.h / 2 - 2, w: s.w + 6, h: s.h + 4 };
    };
    const clear = (k: number) => {
      const b = boxAt(k);
      for (const nb of this.nb.values()) if (overlaps(b, nb.real, 2)) return false;
      for (const l of this.placedLabels) if (overlaps(b, l, 2)) return false;
      for (const g of this.gb.values())
        for (const z of this.groupTitle(g)) if (overlaps(b, z, 0)) return false;
      return true;
    };
    const fits = (k: number) => {
      const horizontal = Math.abs(pts[k]![1] - pts[k + 1]![1]) < 0.5;
      return len(k) >= (horizontal ? s.w + 16 : s.h + 12);
    };
    let k = want >= 0 && clear(want) ? want : -1;
    if (k < 0) {
      const byLen = [...Array(segs).keys()].sort((a, b) => len(b) - len(a));
      k =
        byLen.find((j) => fits(j) && clear(j)) ??
        byLen.find((j) => clear(j)) ??
        (want >= 0 ? want : byLen[0]!);
    }
    const target = len(k);
    const out: Point[] = [pts[0]!];
    for (let j = 0; j < segs; j++) {
      const a = pts[j]!;
      const b = pts[j + 1]!;
      const l = len(j);
      if (j !== k && l >= target && target > 0) {
        let parts = Math.floor(l / target) + 1;
        for (; parts < 64; parts++) {
          const piece = Math.ceil(l / parts);
          if (j < k ? piece < target : piece <= target) break;
        }
        for (let q = 1; q < parts; q++) {
          out.push([
            Math.round(a[0] + ((b[0] - a[0]) * q) / parts),
            Math.round(a[1] + ((b[1] - a[1]) * q) / parts),
          ]);
        }
      }
      out.push(b);
    }
    return out;
  }

  private groupTitle(g: NBox): R[] {
    const sub = this.chart.subgraphs.find((s) => s.id === g.key);
    if (!sub?.title) return [];
    const tw = Math.max(...sub.title.split('\n').map((l) => measureText(l, 11, 600)));
    return [{ x: g.real.x + 10, y: g.real.y + 8, w: tw + 10, h: 22 }];
  }

  // Fixed shapes -----------------------------------------------------------------------------

  /** True when the segments run clear of every box but the ones named, and of group titles. */
  private clearPath(pts: Point[], skip: NBox[], label?: string): boolean {
    for (let k = 1; k < pts.length; k++) {
      const a = this.fromN(pts[k - 1]!);
      const b = this.fromN(pts[k]!);
      for (const nb of this.nb.values()) {
        if (skip.includes(nb)) {
          // Only the end legs may touch their own boxes.
          if (k > 1 && k < pts.length - 1 && segHitsRect(a, b, nb.real, 2)) return false;
          continue;
        }
        if (segHitsRect(a, b, nb.real, -10)) return false;
      }
      for (const g of this.gb.values())
        for (const z of this.groupTitle(g)) if (segHitsRect(a, b, z, 2)) return false;
    }
    if (label) {
      const real = pts.map((q) => this.fromN(q));
      const lb = arrowLabelBox(real, label);
      for (const nb of this.nb.values()) if (overlaps(lb, nb.real, 2)) return false;
    }
    return true;
  }

  /** A decision's branch: out of the diamond's left or right corner, then down into the target. */
  private lRoute(a: NBox, b: NBox, label?: string): Point[] | undefined {
    let side: Side;
    if (b.cu > a.u1 - 4) side = 'right';
    else if (b.cu < a.u0 + 4) side = 'left';
    else return undefined;
    if (b.v0 - a.cv < 40) return undefined;
    if (this.corners.has(`${a.key}|${side}`)) return undefined;
    const start = this.port(a, side, a.cv);
    const [r0, r1] = this.portRange(b, 'top');
    // Drop straight from the corner when the target sits under it.
    const u = start[0] >= r0 && start[0] <= r1 && Math.abs(start[0] - b.cu) < 16 ? start[0] : b.cu;
    const end = this.port(b, 'top', u);
    const pts: Point[] = u === start[0] ? [start, [u, end[1]]] : [start, [u, a.cv], [u, end[1]]];
    if (!this.clearPath(pts, [a, b], label)) return undefined;
    this.take(a, side);
    return pts;
  }

  private take(b: NBox, side: Side): void {
    if (b.shape === 'diamond' || b.shape === 'circle') this.corners.add(`${b.key}|${side}`);
  }

  /** A link back up the flow: up out of the source's top, then into the target's side. */
  private backL(a: NBox, b: NBox, label?: string): Point[] | undefined {
    const [r0, r1] = this.portRange(a, 'top');
    const options: { pts: Point[]; side: Side; cost: number }[] = [];
    for (const side of ['left', 'right'] as const) {
      if (this.corners.has(`${b.key}|${side}`)) continue;
      const corner = this.port(b, side, b.cv);
      if (a.v0 - b.cv < 24) continue;
      for (const off of [28, 22, 16, 36, 48]) {
        const want = side === 'left' ? corner[0] - off : corner[0] + off;
        const u = Math.round(clamp(want, r0, r1));
        if (side === 'left' ? u > corner[0] - 16 : u < corner[0] + 16) continue;
        const start = this.port(a, 'top', u);
        const pts: Point[] = [[u, start[1]], [u, b.cv], corner];
        if (this.clearPath(pts, [a, b], label)) {
          options.push({ pts, side, cost: Math.abs(u - a.cu) });
          break;
        }
      }
    }
    options.sort((x, y) => x.cost - y.cost);
    const best = options[0];
    if (!best) return undefined;
    this.take(b, best.side);
    return best.pts;
  }

  /** A link back up the flow, around the side of everything between its ends. */
  private sideLoop(a: NBox, b: NBox, label?: string): Point[] | undefined {
    const v0 = Math.min(a.v0, b.v0);
    const v1 = Math.max(a.v1, b.v1);
    const between = [...this.nb.values()].filter((n) => n.v1 > v0 && n.v0 < v1);
    const groupsAround = [...this.gb.values()].filter((g) => {
      const ina = g.u0 <= a.u0 && g.u1 >= a.u1 && g.v0 <= a.v0 && g.v1 >= a.v1;
      const inb = g.u0 <= b.u0 && g.u1 >= b.u1 && g.v0 <= b.v0 && g.v1 >= b.v1;
      return !ina && !inb && g.v1 > v0 && g.v0 < v1;
    });
    const options: { pts: Point[]; side: Side; offA: number; offB: number }[] = [];
    for (const side of ['right', 'left'] as const) {
      // A corner already taken: meet the slanted side a quarter of the way up or down instead.
      const offA = this.corners.has(`${a.key}|${side}`) ? (a.v1 - a.v0) / 4 : 0;
      const offB = this.corners.has(`${b.key}|${side}`) ? -(b.v1 - b.v0) / 4 : 0;
      const extent =
        side === 'right'
          ? Math.max(...between.map((n) => n.u1), ...groupsAround.map((g) => g.u1))
          : Math.min(...between.map((n) => n.u0), ...groupsAround.map((g) => g.u0));
      let lane = side === 'right' ? extent + 24 : extent - 24;
      for (let k = 0; k < 8; k++) {
        const busy = this.lanes.some((l) => Math.abs(l.u - lane) < 10 && l.v0 < v1 && v0 < l.v1);
        if (!busy) break;
        lane += side === 'right' ? 12 : -12;
      }
      const sv = Math.round(a.cv + offA);
      const tv = Math.round(b.cv + offB);
      const p0 = this.port(a, side, sv);
      const p3 = this.port(b, side, tv);
      const pts: Point[] = [p0, [lane, sv], [lane, tv], p3];
      if (this.clearPath(pts, [a, b], label)) options.push({ pts, side, offA, offB });
    }
    if (!options.length) return undefined;
    const length = (pts: Point[]) =>
      pts
        .slice(1)
        .reduce((s, q, k) => s + Math.abs(q[0] - pts[k]![0]) + Math.abs(q[1] - pts[k]![1]), 0);
    options.sort((x, y) => length(x.pts) - length(y.pts));
    const best = options[0]!;
    this.lanes.push({ u: best.pts[1]![0], v0, v1 });
    if (!best.offA) this.take(a, best.side);
    if (!best.offB) this.take(b, best.side);
    return best.pts;
  }

  /** Two boxes level with each other: a straight line between the facing sides. */
  private sideways(a: NBox, b: NBox): Point[] {
    const right = b.cu > a.cu;
    const v = Math.round((Math.max(a.v0, b.v0) + Math.min(a.v1, b.v1)) / 2);
    return [this.port(a, right ? 'right' : 'left', v), this.port(b, right ? 'left' : 'right', v)];
  }

  /** A link to or from a whole group: out of one side and into the facing side. */
  private direct(a: NBox, b: NBox): Point[] {
    if (a.v1 <= b.v0 || b.v1 <= a.v0) {
      const down = a.v1 <= b.v0;
      const lo = Math.max(a.u0 + 12, b.u0 + 12);
      const hi = Math.min(a.u1 - 12, b.u1 - 12);
      const ua = lo <= hi ? Math.round((lo + hi) / 2) : a.cu;
      const ub = lo <= hi ? ua : b.cu;
      const pa = this.port(a, down ? 'bottom' : 'top', ua);
      const pb = this.port(b, down ? 'top' : 'bottom', ub);
      if (ua === ub)
        return [
          [ua, pa[1]],
          [ub, pb[1]],
        ];
      const mid = Math.round((pa[1] + pb[1]) / 2);
      return [
        [ua, pa[1]],
        [ua, mid],
        [ub, mid],
        [ub, pb[1]],
      ];
    }
    return this.sideways(a, b);
  }

  private selfLoop(a: NBox): Point[] {
    const d = Math.max(6, Math.min(12, (a.v1 - a.v0) / 4));
    const p0 = this.port(a, 'right', a.cv - d);
    const p3 = this.port(a, 'right', a.cv + d);
    const lane = a.u1 + 24;
    return [p0, [lane, a.cv - d], [lane, a.cv + d], p3];
  }
}

/** The outline point on a real side of a box, at a coordinate along that side. */
function realBoundary(r: R, shape: KitShape, side: Side, along: number): Point {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const hw = r.w / 2;
  const hh = r.h / 2;
  const vert = side === 'top' || side === 'bottom';
  const sign = side === 'top' || side === 'left' ? -1 : 1;
  const d = vert ? along - cx : along - cy;
  let depth: number; // distance from the centre to the outline, across the side
  switch (shape) {
    case 'diamond':
      depth = vert
        ? hh * (1 - Math.min(1, Math.abs(d) / hw))
        : hw * (1 - Math.min(1, Math.abs(d) / hh));
      break;
    case 'circle': {
      const t = Math.min(1, Math.abs(d) / (vert ? hw : hh));
      depth = (vert ? hh : hw) * Math.sqrt(1 - t * t);
      break;
    }
    case 'pill': {
      const rad = hh;
      if (vert) {
        const flat = hw - rad;
        const off = Math.max(0, Math.abs(d) - flat);
        depth = Math.sqrt(Math.max(0, rad * rad - off * off));
      } else {
        depth = hw - rad + Math.sqrt(Math.max(0, rad * rad - d * d));
      }
      break;
    }
    case 'cylinder': {
      if (vert) {
        const e = Math.min(10, (r.h - 1) / 6);
        const t = Math.min(1, Math.abs(d) / hw);
        const cap = e - e * Math.sqrt(1 - t * t);
        depth = side === 'top' ? hh - cap : hh - e + e * Math.sqrt(1 - t * t);
      } else depth = hw;
      break;
    }
    default:
      depth = vert ? hh : hw;
  }
  const p: Point = vert ? [along, cy + sign * depth] : [cx + sign * depth, along];
  return [Math.round(p[0]), Math.round(p[1])];
}

/** The stretch of a side a connector may meet: flat parts only; corners for diamonds and circles. */
function realPortRange(r: R, shape: KitShape, side: Side): [number, number] {
  const vert = side === 'top' || side === 'bottom';
  const c = vert ? r.x + r.w / 2 : r.y + r.h / 2;
  const len = vert ? r.w : r.h;
  const lo = vert ? r.x : r.y;
  switch (shape) {
    case 'diamond':
    case 'circle':
      // Heads may meet the slanted sides near the corner; departures keep to the corner.
      return [c - len / 5, c + len / 5];
    case 'pill':
      return vert ? [r.x + r.h / 2, r.x + r.w - r.h / 2] : [c, c];
    case 'cylinder':
      return vert ? [r.x + 14, r.x + r.w - 14] : [r.y + 16, r.y + r.h - 16];
    default:
      return len < 28 ? [c, c] : [lo + 12, lo + len - 12];
  }
}

function simplify(pts: Point[]): Point[] {
  const out: Point[] = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (last && Math.abs(last[0] - p[0]) < 0.5 && Math.abs(last[1] - p[1]) < 0.5) continue;
    out.push(p);
  }
  // Drop middle points on a straight run.
  for (let k = out.length - 2; k >= 1; k--) {
    const a = out[k - 1]!;
    const b = out[k]!;
    const c = out[k + 1]!;
    const sameX = Math.abs(a[0] - b[0]) < 0.5 && Math.abs(b[0] - c[0]) < 0.5;
    const sameY = Math.abs(a[1] - b[1]) < 0.5 && Math.abs(b[1] - c[1]) < 0.5;
    if (sameX || sameY) out.splice(k, 1);
  }
  return out;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

function overlaps(a: R, b: R, pad: number): boolean {
  return (
    a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad
  );
}

/** Whether an axis-aligned segment passes through a rectangle shrunk by `inset`. */
export function segHitsRect(a: Point, b: Point, r: R, inset = 0): boolean {
  const x0 = Math.min(a[0], b[0]);
  const x1 = Math.max(a[0], b[0]);
  const y0 = Math.min(a[1], b[1]);
  const y1 = Math.max(a[1], b[1]);
  return x1 > r.x + inset && x0 < r.x + r.w - inset && y1 > r.y + inset && y0 < r.y + r.h - inset;
}

function distToSeg(p: Point, a: Point, b: Point): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy || 1;
  const t = clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2, 0, 1);
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

// ---------------------------------------------------------------------------------------------
// The module
// ---------------------------------------------------------------------------------------------

export interface MermaidModule {
  source: string;
  warnings: string[];
}

/** Convert a Mermaid flowchart into a diagram module the person can edit word by word. */
export function mermaidToModule(text: string, opts: MermaidOptions = {}): MermaidModule {
  const layout = layoutMermaid(text, opts);
  return { source: emitModule(layout), warnings: layout.warnings };
}

/** A JSX attribute for words: a plain string when it reads back the same, else an expression. */
function attr(name: string, text: string): string {
  const plain = !text.includes('"') && !/[&\n\r\\{}]/.test(text) && text === text.trim();
  return plain ? `${name}="${text}"` : `${name}={${JSON.stringify(text)}}`;
}

export function emitModule(l: MermaidLayout): string {
  const used = [
    'Frame',
    'Box',
    ...(l.groups.length ? ['Group'] : []),
    ...(l.arrows.length ? ['Arrow'] : []),
  ];
  const lines: string[] = [];
  lines.push(`import { ${used.join(', ')} } from '@doc-canvas/diagram/kit';`);
  lines.push('');
  lines.push(`export const width = ${l.width};`);
  lines.push('');
  lines.push('export default function Diagram() {');
  lines.push('  return (');
  lines.push(`    <Frame height={${l.height}} ${attr('title', l.title)}>`);
  const I = '      ';
  for (const g of [...l.groups].sort((a, b) => a.depth - b.depth)) {
    const label = g.label ? ` ${attr('label', g.label)}` : '';
    lines.push(`${I}<Group id="${g.id}" x={${g.x}} y={${g.y}} w={${g.w}} h={${g.h}}${label} />`);
  }
  for (const b of l.boxes) {
    const shape = b.shape === 'rect' ? '' : ` shape="${b.shape}"`;
    const size = l.size === 13 ? '' : ` size={${l.size}}`;
    lines.push(
      `${I}<Box id="${b.id}" x={${b.x}} y={${b.y}} w={${b.w}} h={${b.h}} ${attr('label', b.label)}${shape}${size} />`,
    );
  }
  for (const a of l.arrows) {
    const parts = [`${I}<Arrow`];
    if (a.id) parts.push(`id="${a.id}"`);
    parts.push(`points={[${a.points.map((p) => `[${p[0]}, ${p[1]}]`).join(', ')}]}`);
    if (a.label && a.id) parts.push(attr('label', a.label));
    if (a.head !== 'end') parts.push(`head="${a.head}"`);
    if (a.dashed) parts.push('dashed');
    if (a.tone) parts.push(`tone="${a.tone}"`);
    lines.push(`${parts.join(' ')} />`);
  }
  lines.push('    </Frame>');
  lines.push('  );');
  lines.push('}');
  return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------------------------------------
// Convert and build
// ---------------------------------------------------------------------------------------------

export interface MermaidRendered {
  ok: boolean;
  svg: string;
  /** The diagram module, or '' when the text is not a flowchart. */
  source: string;
  issues: Built['issues'];
  warnings: string[];
}

/** Convert a flowchart and build it with the pipeline: validate, compile, run with `run`, render. */
export function renderMermaid(
  text: string,
  run: Runner,
  opts: MermaidOptions & Omit<RenderOptions, 'width'> = {},
): MermaidRendered {
  let mod: MermaidModule;
  try {
    mod = mermaidToModule(text, opts);
  } catch (e) {
    const message =
      e instanceof MermaidError
        ? e.message
        : `The chart could not be converted: ${(e as Error).message}`;
    const line = e instanceof MermaidError ? e.line : undefined;
    return {
      ok: false,
      svg: '',
      source: '',
      issues: [{ code: 'mermaid', message, ...(line ? { line } : {}) }],
      warnings: [],
    };
  }
  const { width: _w, ...render } = opts;
  const built = build(mod.source, run, render);
  return {
    ok: built.ok,
    svg: built.svg,
    source: mod.source,
    issues: built.issues,
    warnings: mod.warnings,
  };
}

/** Charts larger than this are refused before layout, which grows quickly with size. */
export const MAX_MERMAID_NODES = 150;
export const MAX_MERMAID_EDGES = 300;

/** A Mermaid chart as a diagram module, or why it could not be made. */
export type MermaidConversion =
  | { ok: true; source: string; warnings: string[] }
  | { ok: false; issues: { code: string; message: string; line?: number }[] };

/** Convert a chart that someone wrote. Layout can take seconds, so run it where that holds up nothing. */
export function convertMermaid(text: string): MermaidConversion {
  try {
    const chart = parseMermaidFlowchart(text);
    if (chart.nodes.length > MAX_MERMAID_NODES || chart.edges.length > MAX_MERMAID_EDGES)
      return {
        ok: false,
        issues: [
          {
            code: 'size',
            message: `The chart has ${chart.nodes.length} nodes and ${chart.edges.length} links; up to ${MAX_MERMAID_NODES} and ${MAX_MERMAID_EDGES} can be drawn. Split it into smaller charts.`,
          },
        ],
      };
    const layout = layoutMermaid(chart);
    return { ok: true, source: emitModule(layout), warnings: layout.warnings };
  } catch (e) {
    const line = e instanceof MermaidError ? e.line : undefined;
    const message =
      e instanceof MermaidError ? e.message : `The chart could not be converted: ${errorText(e)}`;
    return { ok: false, issues: [{ code: 'mermaid', message, ...(line ? { line } : {}) }] };
  }
}
