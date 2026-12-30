import { toMarkdown, type Handle, type Options as ToMarkdownOptions } from 'mdast-util-to-markdown';
import { gfmToMarkdown } from 'mdast-util-gfm';
import { mathToMarkdown } from 'mdast-util-math';
import { directiveToMarkdown } from 'mdast-util-directive';
import { frontmatterToMarkdown } from 'mdast-util-frontmatter';
import type {
  Nodes,
  Blockquote,
  Root,
  RootContent,
  PhrasingContent,
  TableRow,
  TableCell,
  ListItem,
} from 'mdast';
import { sizedImage } from './sized-image.js';
import type { PMMark, PMNode } from './types.js';

export interface SerializeOptions {
  frontmatter?: string | null;
  /**
   * How to write open suggestions. `original` (the default, used for the file on disk) writes the text
   * as it was before any suggestion: insertions left out, deletions kept. `accepted` writes the text as
   * if every suggestion were accepted.
   */
  suggestions?: 'original' | 'accepted';
}

/**
 * Writes a callout as a GitHub alert: the marker on the first quoted line, the content right below.
 * Mirrors mdast-util-to-markdown's blockquote handler.
 */
const calloutHandler: Handle = (node, _parent, state, info) => {
  const kind = String((node as unknown as { kind: string }).kind).toUpperCase();
  const exit = state.enter('blockquote');
  const tracker = state.createTracker(info);
  tracker.move('> ');
  tracker.shift(2);
  const inner = state.indentLines(
    state.containerFlow(node as unknown as Blockquote, tracker.current()),
    (line, _i, blank) => '>' + (blank ? '' : ' ') + line,
  );
  exit();
  return `> [!${kind}]` + (inner ? '\n' + inner : '');
};

/**
 * Directive syntax, without escaping `:` in prose. doc-canvas reads `:name` in text as plain text, so
 * "10:30" and "note:this" stay readable in the file instead of turning into `10\:30`.
 */
function directives() {
  const ext = directiveToMarkdown({
    preferShortcut: false,
    preferUnquoted: true,
    collapseEmptyAttributes: true,
  });
  ext.unsafe = (ext.unsafe ?? []).filter((u) => {
    const where = ([] as string[]).concat(u.inConstruct ?? []);
    return !(u.character === ':' && where.includes('phrasing'));
  });
  return ext;
}

const markdownOptions: ToMarkdownOptions = {
  bullet: '-',
  emphasis: '*',
  strong: '*',
  fence: '`',
  fences: true,
  rule: '-',
  listItemIndent: 'one',
  incrementListMarker: true,
  handlers: { callout: calloutHandler } as ToMarkdownOptions['handlers'],
  extensions: [gfmToMarkdown(), mathToMarkdown(), directives(), frontmatterToMarkdown(['yaml'])],
};

/** Write ProseMirror JSON for the doc-canvas schema as Markdown. */
export function serializeMarkdown(doc: PMNode, options: SerializeOptions = {}): string {
  const w = new Writer(options.suggestions ?? 'original');
  const children: RootContent[] = [];
  if (options.frontmatter != null) children.push({ type: 'yaml', value: options.frontmatter });
  children.push(...w.blocks(doc.content ?? []));
  const root: Root = { type: 'root', children };
  const out = toMarkdown(root, markdownOptions);
  // An empty document is an empty file, not a lone newline.
  return out.trim() === '' ? (options.frontmatter != null ? out : '') : out;
}

const INLINE_LEAVES = new Set(['text', 'hardBreak', 'footnoteRef', 'inlineMath', 'rawInline']);
const BLOCK_ATOMS = new Set([
  'codeBlock',
  'horizontalRule',
  'image',
  'blockMath',
  'diagram',
  'chart',
  'embed',
  'rawBlock',
]);

const MARK_ORDER = ['link', 'bold', 'italic', 'strike', 'highlight', 'code'];

class Writer {
  constructor(private readonly mode: 'original' | 'accepted') {}

  /** Whether a run of inline content is dropped from the output under the current suggestion mode. */
  private hidden(marks: PMMark[] | undefined): boolean {
    if (!marks) return false;
    if (this.mode === 'original') return marks.some((m) => m.type === 'suggestionInsert');
    return marks.some((m) => m.type === 'suggestionDelete');
  }

  /** Whether a block tracked by its `suggestion` attribute is left out under the current mode. */
  private attrHidden(node: PMNode): boolean {
    const s = node.attrs?.suggestion as { kind?: string } | null | undefined;
    if (!s) return false;
    return this.mode === 'original' ? s.kind === 'insert' : s.kind === 'delete';
  }

  /**
   * A block that exists only as a proposed insertion (or an accepted deletion) is left out whole: all
   * of its inline content, and every mark-less block inside it, is hidden.
   */
  private blockHidden(node: PMNode): boolean {
    if (this.attrHidden(node)) return true;
    let seen = 0;
    let visible = 0;
    const walk = (n: PMNode) => {
      if (n.attrs && 'suggestion' in n.attrs && n.attrs.suggestion != null) {
        seen++;
        if (!this.attrHidden(n)) visible++;
        return;
      }
      if (INLINE_LEAVES.has(n.type)) {
        seen++;
        if (!this.hidden(n.marks)) visible++;
        return;
      }
      if (!n.content?.length && BLOCK_ATOMS.has(n.type)) {
        seen++;
        visible++;
        return;
      }
      for (const c of n.content ?? []) walk(c);
    };
    walk(node);
    return seen > 0 && visible === 0;
  }

  /** The text of a node as it is written under the current suggestion mode. */
  visibleText(node: PMNode): string {
    if (node.type === 'text') return this.hidden(node.marks) ? '' : (node.text ?? '');
    if (node.type === 'hardBreak') return this.hidden(node.marks) ? '' : '\n';
    return (node.content ?? []).map((c) => this.visibleText(c)).join('');
  }

  blocks(nodes: PMNode[]): RootContent[] {
    const out: RootContent[] = [];
    for (const n of nodes) {
      if (this.blockHidden(n)) continue;
      out.push(...this.block(n));
    }
    return out;
  }

  block(node: PMNode): RootContent[] {
    const a = node.attrs ?? {};
    switch (node.type) {
      case 'paragraph':
        return [{ type: 'paragraph', children: this.inlines(node.content ?? []) }];
      case 'heading':
        return [
          {
            type: 'heading',
            depth: clampDepth(Number(a.level ?? 1)),
            children: this.inlines(node.content ?? []),
          },
        ];
      case 'horizontalRule':
        return [{ type: 'thematicBreak' }];
      case 'blockquote':
        return [{ type: 'blockquote', children: this.blocks(node.content ?? []) as never }];
      case 'callout':
        return [
          {
            type: 'callout',
            kind: String(a.kind ?? 'note'),
            children: this.blocks(node.content ?? []),
          } as unknown as RootContent,
        ];
      case 'codeBlock': {
        const lang = typeof a.language === 'string' && a.language ? a.language : null;
        const [l, ...meta] = lang ? lang.split(' ') : [];
        return [
          {
            type: 'code',
            lang: l ?? null,
            meta: meta.length ? meta.join(' ') : null,
            value: this.visibleText(node),
          },
        ];
      }
      case 'blockMath':
        return [{ type: 'math', value: String(a.latex ?? '') } as never];
      case 'image': {
        const sized = sizedImage(a);
        if (sized) return [{ type: 'html', value: sized }];
        return [
          {
            type: 'paragraph',
            children: [
              {
                type: 'image',
                url: String(a.src ?? ''),
                alt: String(a.alt ?? ''),
                title: (a.title as string | null) ?? null,
              },
            ],
          },
        ];
      }
      case 'bulletList':
      case 'orderedList':
      case 'taskList':
        return [this.list(node)];
      case 'table':
        return [this.table(node)];
      case 'details':
        return this.details(node);
      case 'footnoteDef':
        return [
          {
            type: 'footnoteDefinition',
            identifier: String(a.label ?? '1').toLowerCase(),
            label: String(a.label ?? '1'),
            children: this.blocks(node.content ?? []) as never,
          },
        ];
      case 'diagram':
        return [
          directive('diagram', { id: String(a.id ?? '') }, [
            {
              type: 'paragraph',
              children: [
                { type: 'image', url: String(a.src ?? ''), alt: String(a.alt ?? ''), title: null },
              ],
            },
          ]),
        ];
      case 'chart': {
        const { subtitle, highlight, notes, lines, zones } = a;
        const said = { title: a.title, subtitle, highlight, notes, lines, zones };
        const attrs = pick(a, { type: a.kind, src: a.src, x: a.x, y: a.y, ...said });
        const data = String(a.data ?? '');
        return [
          directive(
            'chart',
            attrs,
            data
              ? [{ type: 'code', lang: 'csv', meta: null, value: data.replace(/\n+$/, '') }]
              : [],
          ),
        ];
      }
      case 'embed': {
        const attrs = pick(a, {
          src: a.src,
          kind: a.kind,
          view: a.view,
          height: a.height != null && Number(a.height) !== 360 ? String(a.height) : '',
          title: a.title,
        });
        const html = String(a.html ?? '');
        return [
          directive(
            'embed',
            attrs,
            html
              ? [{ type: 'code', lang: 'html', meta: null, value: html.replace(/\n+$/, '') }]
              : [],
          ),
        ];
      }
      case 'rawBlock':
        return [{ type: 'html', value: String(a.source ?? '') }];
      default:
        // An unknown node never silently disappears: keep its text.
        return [{ type: 'paragraph', children: [{ type: 'text', value: this.visibleText(node) }] }];
    }
  }

  list(node: PMNode): RootContent {
    const spread = Boolean(node.attrs?.spread);
    const items: ListItem[] = [];
    const task = node.type === 'taskList';
    for (const item of node.content ?? []) {
      if (this.blockHidden(item)) continue;
      let content = item.content ?? [];
      // The schema needs a paragraph first; one added for an item that starts with another block
      // (an image, a code fence) is empty and is not written.
      if (content.length > 1 && content[0]?.type === 'paragraph' && !content[0].content?.length) {
        content = content.slice(1);
      }
      items.push({
        type: 'listItem',
        spread,
        checked: task && !item.attrs?.plain ? Boolean(item.attrs?.checked) : null,
        children: this.blocks(content) as never,
      });
    }
    const ordered = node.type === 'orderedList' || (task && Boolean(node.attrs?.ordered));
    return {
      type: 'list',
      ordered,
      start: ordered ? Number(node.attrs?.start ?? 1) : null,
      spread,
      children: items,
    };
  }

  table(node: PMNode): RootContent {
    const rows = node.content ?? [];
    const align = (rows[0]?.content ?? []).map(
      (c) => (c.attrs?.align as 'left' | 'right' | 'center' | null) ?? null,
    );
    return {
      type: 'table',
      align,
      children: rows
        .filter((row, i) => i === 0 || !this.blockHidden(row))
        .map((row): TableRow => ({
          type: 'tableRow',
          children: (row.content ?? []).map((cell): TableCell => ({
            type: 'tableCell',
            children: this.cell(cell),
          })),
        })),
    };
  }

  cell(cell: PMNode): PhrasingContent[] {
    const out: PhrasingContent[] = [];
    (cell.content ?? []).forEach((block, i) => {
      if (i > 0) out.push({ type: 'html', value: '<br>' });
      if (block.type === 'paragraph' || block.type === 'heading')
        out.push(...this.inlines(block.content ?? []));
      else out.push({ type: 'text', value: this.visibleText(block).replace(/\n/g, ' ') });
    });
    // A line break in a cell cannot be a Markdown hard break, which would end the row.
    const toBr = (n: PhrasingContent): PhrasingContent =>
      n.type === 'break'
        ? { type: 'html', value: '<br>' }
        : 'children' in n
          ? ({ ...n, children: (n.children as PhrasingContent[]).map(toBr) } as PhrasingContent)
          : n;
    return out.map(toBr);
  }

  details(node: PMNode): RootContent[] {
    const [summary, content] = node.content ?? [];
    const open = node.attrs?.open ? ' open' : '';
    const title = escapeHtml(summary ? this.visibleText(summary) : '');
    return [
      { type: 'html', value: `<details${open}>\n<summary>${title}</summary>` },
      ...this.blocks(content?.content ?? []),
      { type: 'html', value: '</details>' },
    ];
  }

  /** Turn a flat run of marked inline nodes into nested mdast phrasing content. */
  inlines(nodes: PMNode[]): PhrasingContent[] {
    const items = nodes.filter((n) => !this.hidden(n.marks));
    // A hard break at the very end of a paragraph has no Markdown form (it reads back as a backslash).
    while (items.length && items[items.length - 1]!.type === 'hardBreak') items.pop();
    return withoutLead(withoutTrail(this.nest(items)));
  }

  private nest(nodes: PMNode[]): PhrasingContent[] {
    const out: PhrasingContent[] = [];
    let i = 0;
    while (i < nodes.length) {
      const node = nodes[i]!;
      const mark = outerMark(nodes, i);
      if (!mark) {
        out.push(...this.leaf(node));
        i++;
        continue;
      }
      // Group the longest run of siblings sharing this outer mark.
      let j = i + 1;
      while (j < nodes.length && hasMark(nodes[j]!, mark)) j++;
      const run = nodes.slice(i, j).map((n) => withoutMark(n, mark));
      out.push(...wrap(mark, this.nest(run)));
      i = j;
    }
    return out;
  }

  private leaf(node: PMNode): PhrasingContent[] {
    const a = node.attrs ?? {};
    switch (node.type) {
      case 'text':
        return [{ type: 'text', value: node.text ?? '' }];
      case 'hardBreak':
        return [{ type: 'break' }];
      case 'footnoteRef':
        return [
          {
            type: 'footnoteReference',
            identifier: String(a.label ?? '1').toLowerCase(),
            label: String(a.label ?? '1'),
          },
        ];
      case 'inlineMath':
        return [{ type: 'inlineMath', value: String(a.latex ?? '') } as never];
      case 'rawInline':
        return [{ type: 'html', value: String(a.source ?? '') }];
      default:
        return [{ type: 'text', value: textOf(node) }];
    }
  }
}

/**
 * The mark to write around the node at `at`, ignoring collaboration marks: the one that goes on for the
 * most nodes, so that bold words that start with a link stay one run, and by a fixed order among equals.
 */
function outerMark(nodes: PMNode[], at: number): PMMark | undefined {
  const marks = (nodes[at]!.marks ?? []).filter((m) => MARK_ORDER.includes(m.type));
  marks.sort((x, y) => MARK_ORDER.indexOf(x.type) - MARK_ORDER.indexOf(y.type));
  let [outer] = marks;
  let longest = 0;
  for (const mark of marks) {
    // Code is a leaf in mdast; when it is the only mark left it is handled in `wrap`.
    if (mark.type === 'code') break;
    let end = at + 1;
    while (end < nodes.length && hasMark(nodes[end]!, mark)) end++;
    if (end - at > longest) {
      longest = end - at;
      outer = mark;
    }
  }
  return outer;
}

function hasMark(node: PMNode, mark: PMMark): boolean {
  return (node.marks ?? []).some(
    (m) =>
      m.type === mark.type && JSON.stringify(m.attrs ?? {}) === JSON.stringify(mark.attrs ?? {}),
  );
}

function withoutMark(node: PMNode, mark: PMMark): PMNode {
  const marks = (node.marks ?? []).filter((m) => m.type !== mark.type);
  return { ...node, marks };
}

function wrap(mark: PMMark, children: PhrasingContent[]): PhrasingContent[] {
  switch (mark.type) {
    case 'bold':
      return [{ type: 'strong', children }];
    case 'italic':
      return [{ type: 'emphasis', children }];
    case 'strike':
      return [{ type: 'delete', children }];
    case 'highlight':
      return [{ type: 'html', value: '<mark>' }, ...children, { type: 'html', value: '</mark>' }];
    case 'link':
      return [
        {
          type: 'link',
          url: String(mark.attrs?.href ?? ''),
          title: (mark.attrs?.title as string | null) ?? null,
          children,
        },
      ];
    case 'code':
      return [{ type: 'inlineCode', value: children.map(phrasingText).join('') }];
    default:
      return children;
  }
}

/**
 * Without the spaces at the end of a line, which Markdown shows nowhere and could only keep as
 * `&#x20;`. They are there while a person is between two words.
 */
function withoutTrail(nodes: PhrasingContent[]): PhrasingContent[] {
  const last = nodes.at(-1);
  if (last?.type === 'text') {
    const value = last.value.replace(/[ \t]+$/, '');
    if (value === last.value) return nodes;
    const rest = nodes.slice(0, -1);
    return value ? [...rest, { ...last, value }] : withoutTrail(rest);
  }
  if (last?.type === 'break') return withoutTrail(nodes.slice(0, -1));
  if (last && 'children' in last) {
    const children = withoutTrail(last.children as PhrasingContent[]);
    if (children === last.children) return nodes;
    const rest = nodes.slice(0, -1);
    return children.length
      ? [...rest, { ...last, children } as PhrasingContent]
      : withoutTrail(rest);
  }
  return nodes;
}

/** Without the spaces at the start of a line, for the same reason: a new line can begin before one. */
function withoutLead(nodes: PhrasingContent[]): PhrasingContent[] {
  const [first, ...rest] = nodes;
  if (first?.type === 'text') {
    const value = first.value.replace(/^[ \t]+/, '');
    if (value === first.value) return nodes;
    return value ? [{ ...first, value }, ...rest] : withoutLead(rest);
  }
  if (first && 'children' in first) {
    const children = withoutLead(first.children as PhrasingContent[]);
    if (children === first.children) return nodes;
    return children.length
      ? [{ ...first, children } as PhrasingContent, ...rest]
      : withoutLead(rest);
  }
  return nodes;
}

function phrasingText(n: PhrasingContent): string {
  if ('value' in n && typeof n.value === 'string') return n.value;
  if ('children' in n) return (n.children as PhrasingContent[]).map(phrasingText).join('');
  return '';
}

function directive(
  name: string,
  attributes: Record<string, string>,
  children: RootContent[],
): RootContent {
  return { type: 'containerDirective', name, attributes, children } as unknown as RootContent;
}

function pick(
  _a: Record<string, unknown>,
  values: Record<string, unknown>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(values)) if (v != null && v !== '') out[k] = String(v);
  return out;
}

function clampDepth(n: number): 1 | 2 | 3 | 4 | 5 | 6 {
  return Math.min(6, Math.max(1, Math.round(n) || 1)) as 1 | 2 | 3 | 4 | 5 | 6;
}

export function textOf(node: PMNode): string {
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'hardBreak') return '\n';
  return (node.content ?? []).map(textOf).join('');
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export type { Nodes };
