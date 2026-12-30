import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkFrontmatter from 'remark-frontmatter';
import remarkMath from 'remark-math';
import remarkDirective from 'remark-directive';
import type {
  Root,
  RootContent,
  PhrasingContent,
  BlockContent,
  DefinitionContent,
  ListItem,
  Table,
  Paragraph,
} from 'mdast';
import { parseSizedImage } from './sized-image.js';
import type { ParsedDocument, PMMark, PMNode } from './types.js';
import { CALLOUT_KINDS, type CalloutKind } from '../nodes.js';
import { remarkLinearHtml } from './linear-html.js';

/* Directive node shapes from mdast-util-directive, typed loosely so we do not depend on its types. */
interface DirectiveNode {
  type: 'containerDirective' | 'leafDirective' | 'textDirective';
  name: string;
  attributes?: Record<string, string | null | undefined> | null;
  children: (RootContent | PhrasingContent)[];
  position?: RootContent['position'];
}

interface MathNode {
  type: 'math' | 'inlineMath';
  value: string;
  position?: RootContent['position'];
}

type AnyNode = RootContent | PhrasingContent | DirectiveNode | MathNode;

const processor = unified()
  .use(remarkParse)
  .use(remarkFrontmatter, ['yaml'])
  .use(remarkGfm)
  .use(remarkMath)
  .use(remarkDirective)
  .use(remarkLinearHtml);

/** The same Markdown without frontmatter, for fragments such as the body of a `<details>`. */
const bodyProcessor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkMath)
  .use(remarkDirective)
  .use(remarkLinearHtml);

/** Parse a fragment of Markdown into blocks, with no frontmatter. */
function parseBlocks(source: string): PMNode[] {
  const tree = bodyProcessor.parse(source) as Root;
  return new Ctx(source).blocks(tree.children);
}

/** Directives the editor models. Anything else is kept as raw Markdown. */
const KNOWN_CONTAINER = new Set(['diagram', 'chart', 'embed']);

/** Parse a Markdown document into ProseMirror JSON for the doc-canvas schema. */
export function parseMarkdown(source: string): ParsedDocument {
  const { frontmatter, doc } = parseMarkdownWithSource(source);
  return { frontmatter, doc };
}

/** Where a top-level block came from in the source: `[from, to)` offsets, or null when unknown. */
export type SourceRange = { from: number; to: number } | null;

/**
 * Like {@link parseMarkdown}, and says where each top-level block came from, so a writer can keep
 * the original text of blocks nobody changed. Offsets are into the source with line endings
 * normalised to `\n` (`normalised`).
 */
export function parseMarkdownWithSource(source: string): ParsedDocument & {
  normalised: string;
  ranges: SourceRange[];
} {
  const src = source.replace(/\r\n?/g, '\n');
  const tree = processor.parse(src) as Root;
  const ctx = new Ctx(src);
  let frontmatter: string | null = null;
  const body = tree.children.filter((child) => {
    if (child.type !== 'yaml') return true;
    frontmatter = child.value;
    return false;
  });
  const ranges: SourceRange[] = [];
  const blocks = ctx.blocks(body, ranges);
  if (blocks.length === 0) {
    blocks.push({ type: 'paragraph' });
    ranges.push(null);
  }
  return { frontmatter, doc: { type: 'doc', content: blocks }, normalised: src, ranges };
}

class Ctx {
  constructor(private readonly src: string) {}

  /** The exact source text of a node, used to keep what the editor does not model. */
  slice(node: { position?: RootContent['position'] }): string {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) return '';
    return this.src.slice(start, end);
  }

  /**
   * The source of a block with its container's prefix (`> ` of a quote, the indent of a list item)
   * taken off every line after the first, so writing it back inside the same container does not add
   * the prefix twice.
   */
  blockSource(node: { position?: RootContent['position'] }): string {
    const text = this.slice(node);
    const start = node.position?.start.offset;
    if (start === undefined || !text.includes('\n')) return text;
    const lineStart = this.src.lastIndexOf('\n', start - 1) + 1;
    const prefix = this.src.slice(lineStart, start);
    if (!prefix) return text;
    const loose = prefix.replace(/[ \t]+$/, '');
    return text
      .split('\n')
      .map((line, i) => {
        if (i === 0) return line;
        if (line.startsWith(prefix)) return line.slice(prefix.length);
        if (loose && line.startsWith(loose)) return line.slice(loose.length);
        return line;
      })
      .join('\n');
  }

  raw(node: { position?: RootContent['position'] }, format = 'markdown'): PMNode {
    return { type: 'rawBlock', attrs: { source: this.blockSource(node), format } };
  }

  /** Blocks for `children`; with `ranges`, also where each block came from in the source. */
  blocks(children: readonly AnyNode[], ranges?: SourceRange[]): PMNode[] {
    const out: PMNode[] = [];
    let end = 0;
    const span = (a: AnyNode, b: AnyNode): SourceRange => {
      let from = (a as RootContent).position?.start.offset;
      const to = (b as RootContent).position?.end.offset;
      if (from === undefined || to === undefined) return null;
      // An underlined heading right under a link definition is said to start at the definition.
      if (from < end) {
        from = end;
        while (this.src[from] === '\n') from++;
      }
      end = to;
      return { from, to };
    };
    for (let i = 0; i < children.length; i++) {
      const c = children[i]!;
      if (c.type === 'html') {
        const grouped = this.detailsGroup(children, i);
        if (grouped) {
          out.push(grouped.node);
          ranges?.push(span(c, children[grouped.end]!));
          i = grouped.end;
          continue;
        }
      }
      const made = this.block(c as RootContent);
      out.push(...made);
      // Only a node that became exactly one block has a range of its own.
      ranges?.push(...made.map(() => (made.length === 1 ? span(c, c) : null)));
    }
    return out;
  }

  /**
   * `<details>` written the GitHub way spans several mdast siblings: an HTML block that opens it with
   * its `<summary>`, ordinary Markdown blocks, then an HTML block that closes it.
   */
  detailsGroup(children: readonly AnyNode[], start: number): { node: PMNode; end: number } | null {
    const open = children[start] as Extract<RootContent, { type: 'html' }>;
    const m = /^<details(\s+open)?\s*>\s*(?:<summary>([\s\S]*?)<\/summary>)?\s*$/i.exec(
      open.value.trim(),
    );
    if (!m) return null;
    let depth = 1;
    for (let k = start + 1; k < children.length; k++) {
      const c = children[k]!;
      if (c.type !== 'html') continue;
      const v = c.value.trim();
      if (/^<details[\s>]/i.test(v) && !/<\/details>\s*$/i.test(v)) depth++;
      else if (/^<\/details>$/i.test(v) && --depth === 0) {
        const summary = plainSummary(m[2] ?? '');
        if (summary === null) return null;
        const inner = this.blocks(children.slice(start + 1, k));
        return {
          end: k,
          node: {
            type: 'details',
            attrs: { open: Boolean(m[1]) },
            content: [
              {
                type: 'detailsSummary',
                ...withContent(summary ? [{ type: 'text', text: summary }] : []),
              },
              { type: 'detailsContent', content: inner.length ? inner : [{ type: 'paragraph' }] },
            ],
          },
        };
      }
    }
    return null;
  }

  /** Children of a container that must hold at least one block. */
  blockContent(children: readonly AnyNode[]): PMNode[] {
    const out = this.blocks(children);
    return out.length ? out : [{ type: 'paragraph' }];
  }

  block(node: RootContent | DirectiveNode | MathNode): PMNode[] {
    switch (node.type) {
      case 'paragraph':
        return this.paragraph(node);
      case 'heading':
        return [
          {
            type: 'heading',
            attrs: { level: node.depth },
            ...withContent(this.inlines(node.children)),
          },
        ];
      case 'thematicBreak':
        return [{ type: 'horizontalRule' }];
      case 'blockquote':
        return [this.blockquote(node)];
      case 'code':
        return [this.code(node.lang ?? null, node.meta ?? null, node.value)];
      case 'math':
        return [{ type: 'blockMath', attrs: { latex: node.value } }];
      case 'list':
        return [this.list(node)];
      case 'table':
        return [this.table(node)];
      case 'html':
        return [this.htmlBlock(node)];
      case 'footnoteDefinition':
        return [
          {
            type: 'footnoteDef',
            attrs: { label: node.label ?? node.identifier },
            content: this.blockContent(node.children),
          },
        ];
      case 'containerDirective':
        return [this.container(node as DirectiveNode)];
      case 'leafDirective':
        return [this.raw(node)];
      case 'definition':
      default:
        return [this.raw(node)];
    }
  }

  paragraph(node: Paragraph): PMNode[] {
    // A paragraph holding only an image becomes a block image, the common Markdown pattern.
    const only = node.children.length === 1 ? node.children[0] : undefined;
    if (only?.type === 'image') {
      return [
        { type: 'image', attrs: { src: only.url, alt: only.alt ?? '', title: only.title ?? null } },
      ];
    }
    return [{ type: 'paragraph', ...withContent(this.inlines(node.children)) }];
  }

  blockquote(node: Extract<RootContent, { type: 'blockquote' }>): PMNode {
    const first = node.children[0];
    if (first?.type === 'paragraph') {
      const lead = first.children[0];
      if (lead?.type === 'text') {
        const m = /^\[!(\w+)\][ \t]*(?:\n|$)/.exec(lead.value);
        const kind = m?.[1]?.toLowerCase() as CalloutKind | undefined;
        if (m && kind && (CALLOUT_KINDS as readonly string[]).includes(kind)) {
          const rest = lead.value.slice(m[0].length);
          const firstChildren: PhrasingContent[] = rest
            ? [{ ...lead, value: rest }, ...first.children.slice(1)]
            : first.children.slice(1);
          const children: AnyNode[] = firstChildren.length
            ? [{ ...first, children: firstChildren }, ...node.children.slice(1)]
            : node.children.slice(1);
          return { type: 'callout', attrs: { kind }, content: this.blockContent(children) };
        }
      }
    }
    return { type: 'blockquote', content: this.blockContent(node.children) };
  }

  code(lang: string | null, meta: string | null, value: string): PMNode {
    if (lang === 'math') return { type: 'blockMath', attrs: { latex: value } };
    const language = [lang, meta].filter(Boolean).join(' ') || null;
    return {
      type: 'codeBlock',
      attrs: { language },
      ...(value ? { content: [{ type: 'text', text: value }] } : {}),
    };
  }

  list(node: Extract<RootContent, { type: 'list' }>): PMNode {
    const isTask = node.children.some((i) => typeof i.checked === 'boolean');
    const spread = Boolean(node.spread) || node.children.some((i) => i.spread);
    if (isTask) {
      return {
        type: 'taskList',
        attrs: { spread, ordered: Boolean(node.ordered), start: node.start ?? 1 },
        content: node.children.map((i) => ({
          type: 'taskItem',
          attrs: { checked: Boolean(i.checked), plain: typeof i.checked !== 'boolean' },
          content: this.listItemContent(i),
        })),
      };
    }
    const items = node.children.map((i) => ({
      type: 'listItem',
      content: this.listItemContent(i),
    }));
    if (node.ordered) {
      return { type: 'orderedList', attrs: { start: node.start ?? 1, spread }, content: items };
    }
    return { type: 'bulletList', attrs: { spread }, content: items };
  }

  /** A list item must start with a paragraph in the schema. */
  listItemContent(item: ListItem): PMNode[] {
    const content = this.blocks(item.children);
    if (content[0]?.type !== 'paragraph') content.unshift({ type: 'paragraph' });
    return content;
  }

  table(node: Table): PMNode {
    const align = node.align ?? [];
    return {
      type: 'table',
      content: node.children.map((row, r) => ({
        type: 'tableRow',
        content: row.children.map((cell, c) => ({
          type: r === 0 ? 'tableHeader' : 'tableCell',
          attrs: { align: align[c] ?? null },
          content: this.cellParagraphs(cell.children),
        })),
      })),
    };
  }

  /** GFM cells hold inline content; `<br>` inside a cell starts a new paragraph. */
  cellParagraphs(children: PhrasingContent[]): PMNode[] {
    const groups: PhrasingContent[][] = [[]];
    for (const c of children) {
      if (c.type === 'html' && /^<br\s*\/?>$/i.test(c.value.trim())) groups.push([]);
      else groups[groups.length - 1]!.push(c);
    }
    return groups.map((g) => ({ type: 'paragraph', ...withContent(this.inlines(g)) }));
  }

  htmlBlock(node: Extract<RootContent, { type: 'html' }>): PMNode {
    return (
      this.details(node.value) ??
      parseSizedImage(node.value) ?? {
        type: 'rawBlock',
        attrs: { source: node.value, format: 'html' },
      }
    );
  }

  /** `<details><summary>Title</summary> … </details>` written as one HTML block. */
  details(html: string): PMNode | null {
    const m =
      /^<details(\s+open)?\s*>\s*<summary>([\s\S]*?)<\/summary>([\s\S]*)<\/details>\s*$/i.exec(
        html.trim(),
      );
    if (!m) return null;
    const summary = plainSummary(m[2]!);
    if (summary === null) return null;
    const inner = parseBlocks(m[3]!.trim());
    return {
      type: 'details',
      attrs: { open: Boolean(m[1]) },
      content: [
        {
          type: 'detailsSummary',
          ...withContent(summary ? [{ type: 'text', text: summary }] : []),
        },
        { type: 'detailsContent', content: inner.length ? inner : [{ type: 'paragraph' }] },
      ],
    };
  }

  container(node: DirectiveNode): PMNode {
    if (!KNOWN_CONTAINER.has(node.name) || !modelsFully(node)) return this.raw(node);
    const a = node.attributes ?? {};
    const str = (k: string) => (a[k] ?? '') as string;
    if (node.name === 'diagram') {
      const img = findImage(node.children as AnyNode[]);
      return {
        type: 'diagram',
        attrs: { id: str('id'), alt: img?.alt ?? '', src: img?.url ?? '' },
      };
    }
    if (node.name === 'chart') {
      const code = (node.children as AnyNode[]).find((c) => c.type === 'code');
      return {
        type: 'chart',
        attrs: {
          kind: str('type') || 'bar',
          src: str('src'),
          data: code && code.type === 'code' ? code.value : '',
          x: str('x'),
          y: str('y'),
          title: str('title'),
          subtitle: str('subtitle'),
          highlight: str('highlight'),
          notes: str('notes'),
          lines: str('lines'),
          zones: str('zones'),
        },
      };
    }
    // embed
    const code = (node.children as AnyNode[]).find((c) => c.type === 'code');
    const height = Number.parseInt(str('height'), 10);
    return {
      type: 'embed',
      attrs: {
        src: str('src'),
        html: code && code.type === 'code' ? code.value : '',
        height: Number.isFinite(height) ? height : 360,
        title: str('title'),
        kind: str('kind'),
        view: str('view'),
      },
    };
  }

  inlines(children: readonly PhrasingContent[], marks: PMMark[] = []): PMNode[] {
    const out: PMNode[] = [];
    const push = (n: PMNode) => {
      const last = out[out.length - 1];
      if (n.type === 'text' && last?.type === 'text' && sameMarks(last.marks, n.marks)) {
        last.text = (last.text ?? '') + (n.text ?? '');
      } else out.push(n);
    };
    const text = (value: string, m: PMMark[]) => {
      if (value) push({ type: 'text', text: value, ...(m.length ? { marks: m } : {}) });
    };
    // Pair `<mark>`…`</mark>` inline HTML into the highlight mark.
    let highlight = false;
    for (const child of children) {
      const m = highlight ? [...marks, { type: 'highlight' }] : marks;
      const marked = m.length ? { marks: m } : {};
      switch (child.type) {
        case 'text':
          text(child.value, m);
          break;
        case 'strong':
          for (const n of this.inlines(child.children, [...m, { type: 'bold' }])) push(n);
          break;
        case 'emphasis':
          for (const n of this.inlines(child.children, [...m, { type: 'italic' }])) push(n);
          break;
        case 'delete':
          for (const n of this.inlines(child.children, [...m, { type: 'strike' }])) push(n);
          break;
        case 'inlineCode':
          text(child.value, [...m, { type: 'code' }]);
          break;
        case 'link':
          for (const n of this.inlines(child.children, [
            ...m,
            { type: 'link', attrs: { href: child.url, title: child.title ?? null } },
          ]))
            push(n);
          break;
        case 'break':
          push({ type: 'hardBreak', ...marked });
          break;
        case 'image':
          // Inline images are rare in documents; keep them exactly as written.
          push({
            type: 'rawInline',
            attrs: { source: this.slice(child), format: 'markdown' },
            ...marked,
          });
          break;
        case 'footnoteReference':
          push({
            type: 'footnoteRef',
            attrs: { label: child.label ?? child.identifier },
            ...marked,
          });
          break;
        case 'html': {
          const v = child.value.trim().toLowerCase();
          if (v === '<mark>') highlight = true;
          else if (v === '</mark>') highlight = false;
          else if (/^<br\s*\/?>$/.test(v)) push({ type: 'hardBreak', ...marked });
          else
            push({ type: 'rawInline', attrs: { source: child.value, format: 'html' }, ...marked });
          break;
        }
        default: {
          const anyChild = child as AnyNode;
          if (anyChild.type === 'inlineMath') {
            push({ type: 'inlineMath', attrs: { latex: anyChild.value }, ...marked });
          } else if (anyChild.type === 'textDirective') {
            // `:name` in prose is almost always ordinary text ("note:this"), so keep it as text. One with
            // a label or attributes is real directive syntax: keep it exactly, unescaped.
            const source = this.slice(anyChild);
            if (/^:[\w-]+$/.test(source)) text(source, m);
            else
              push({
                type: 'rawInline',
                attrs: { source, format: 'markdown' },
                ...marked,
              });
          } else {
            // Reference images and links, and anything else unmodelled: kept as written, with the
            // marks around it (so a link around a reference image keeps its link).
            push({
              type: 'rawInline',
              attrs: { source: this.slice(anyChild), format: 'markdown' },
              ...marked,
            });
          }
        }
      }
    }
    return out;
  }
}

const DIRECTIVE_KEYS: Record<string, string[]> = {
  diagram: ['id'],
  chart: ['type', 'src', 'x', 'y', 'title', 'subtitle', 'highlight', 'notes', 'lines', 'zones'],
  embed: ['src', 'kind', 'view', 'height', 'title'],
};

/**
 * Whether the editor's block holds everything in this directive. A directive with extra attributes or
 * children (a caption, a second fence) is kept as raw Markdown so nothing in it is lost.
 */
function modelsFully(node: DirectiveNode): boolean {
  const keys = Object.keys(node.attributes ?? {});
  if (!keys.every((k) => DIRECTIVE_KEYS[node.name]?.includes(k))) return false;
  const kids = node.children as AnyNode[];
  if (node.name === 'diagram') {
    const p = kids[0];
    return (
      kids.length === 1 &&
      p?.type === 'paragraph' &&
      p.children.length === 1 &&
      p.children[0]?.type === 'image'
    );
  }
  if (kids.length === 0) return true;
  const want = node.name === 'chart' ? 'csv' : 'html';
  // A part of another file has nothing in it.
  if (node.name === 'embed' && node.attributes?.kind) return false;
  const c = kids[0];
  return kids.length === 1 && c?.type === 'code' && c.lang === want && !c.meta;
}

function withContent(content: PMNode[]): { content?: PMNode[] } {
  return content.length ? { content } : {};
}

function sameMarks(a: PMMark[] | undefined, b: PMMark[] | undefined): boolean {
  return JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
}

function findImage(children: AnyNode[]): { url: string; alt: string } | null {
  for (const c of children) {
    if (c.type === 'image') return { url: c.url, alt: c.alt ?? '' };
    if ('children' in c && Array.isArray(c.children)) {
      const found = findImage(c.children as AnyNode[]);
      if (found) return found;
    }
  }
  return null;
}

/**
 * A `<summary>` the toggle can hold as plain text, or null when it carries markup or entities beyond
 * the basic five; then the HTML is kept exactly as written instead.
 */
function plainSummary(html: string): string | null {
  const t = html.trim();
  if (/</.test(t) || /&(?!(?:lt|gt|quot|#39|amp);)/.test(t)) return null;
  return decodeEntities(t);
}

function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

export type { BlockContent, DefinitionContent };
