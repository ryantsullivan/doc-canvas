import katex from 'katex';
import {
  AI,
  type Author,
  isRightToLeft,
  commentedBlock,
  findAnchor,
  findCommentedBlock,
  OBJECT_CHAR,
  type CommentThread,
  type PMMark,
  type PMNode,
} from '@doc-canvas/core';
import {
  escapeHtml,
  escapeText,
  htmlHeadings,
  htmlTokens,
  safeHref,
  sanitizeHtml,
  sanitizeTag,
  LinkNesting,
} from './sanitize.js';
import { mermaidText, type ChartPicture } from './mermaid.js';
import { REVIEW_APP } from './review-app.js';
import { REVIEW_LIMITS } from './review.js';
import { EXPORT_CSS } from './styles.js';
import { chartRows } from './csv.js';
import {
  plainText,
  docRefDefs,
  docTitle,
  headingSlugs,
  isExternal,
  normalizeLabel,
  partOf,
  resolveRepoPath,
  scanRefDefs,
  splitHref,
} from './walk.js';
import { leftOut } from './nodes.js';
import { isSvg } from './image-size.js';
import { settledView, type SettledView, type SuggestionView } from './settle.js';

export interface HtmlExportInput {
  doc: PMNode;
  frontmatter?: string | null;
  /** The doc's POSIX path relative to the repo root. */
  path: string;
  threads?: CommentThread[];
  /** `show` (default) marks open suggestions; `original` and `accepted` settle them first. */
  suggestions?: SuggestionView;
  /** Reads a repo file, for images, diagrams and chart data. Null when it cannot be read. */
  readAsset?: (repoPath: string) => Uint8Array | null;
  /** Draws a chart as SVG (the diagram package's `chartToSvg`); without it a chart is a table. */
  renderChart?: (attrs: Record<string, unknown>) => string | null;
  /** Draws a Mermaid block; without a picture only its code shows. */
  renderMermaid?: (text: string) => ChartPicture | null;
  /** Draws a part of another canvas's file, for an embed with a `kind`. Null when it cannot be. */
  renderPart?: (attrs: Record<string, unknown>) => { svg: string; title: string } | null;
  title?: string;
  /** The person whose copy it is. */
  author?: string | null;
  exportedAt?: string;
  /** Identifies this copy, so reviews of it are told apart. Random by default. */
  exportId?: string;
}

/** The data the page script reads. */
export interface ExportData {
  exportId: string;
  doc: string;
  title: string;
  exportedAt: string;
  /** The doc's plain text as core's `indexText` gives it; `data-o` offsets point into it. */
  text: string;
  threads: CommentThread[];
  /** Where each thread's text starts, or null when its quote is no longer in the document. */
  positions: Record<string, number | null>;
  /** How this copy shows open suggestions; a review records it, so its anchors are found back. */
  view: SuggestionView;
  /** Threads whose text is still in the doc but on a suggestion this copy leaves out. */
  leftOut: string[];
}

export interface RenderedDoc {
  html: string;
  data: ExportData;
  /** Each text block's offset and text, in document order, for checking offsets against `text`. */
  blocks: { o: number; text: string }[];
  /** How many characters of `data.text` the renderer counted; equal to its length when all is well. */
  counted: number;
}

/** One self-contained HTML file: the doc, its comments, and a way for a reviewer to add their own. */
export function exportHtml(input: HtmlExportInput): string {
  return renderExport(input).html;
}

export function renderExport(input: HtmlExportInput): RenderedDoc {
  const view = input.suggestions ?? 'show';
  const settled = settledView(input.doc, view);
  const doc = settled.doc;
  const title = input.title ?? docTitle(doc, input.frontmatter, input.path);
  const { text } = settled;
  const threads = (input.threads ?? []).map((t) => structuredClone(t));
  const r = new Renderer(doc, input, settled, threads);
  const body = r.render();
  const data: ExportData = {
    exportId: input.exportId ?? randomId(),
    doc: input.path,
    title,
    exportedAt: input.exportedAt ?? new Date().toISOString(),
    text,
    threads,
    positions: r.positions,
    view,
    leftOut: r.leftOut,
  };
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="doc-canvas">
${input.author ? `<meta name="author" content="${escapeHtml(input.author)}">\n` : ''}<title>${escapeHtml(title)}</title>
<style>${EXPORT_CSS}</style>
</head>
<body>
<a class="dc-skip" href="#dc:doc" data-ui>Skip to the document</a>
<header class="dc-bar" data-ui role="banner">
<div class="dc-bar-title"><span class="dc-bar-name">${escapeHtml(title)}</span><span class="dc-bar-meta">Review copy of ${escapeHtml(input.path)}, exported ${escapeHtml(data.exportedAt.slice(0, 10))}</span></div>
<div class="dc-bar-actions" id="dc:actions" hidden>
<label class="dc-name">Your name <input id="dc:reviewer" type="text" autocomplete="name" maxlength="${REVIEW_LIMITS.name}"></label>
<button type="button" id="dc:add" disabled aria-keyshortcuts="Control+Alt+M">Comment on selection</button>
<label class="dc-check"><input id="dc:print-comments" type="checkbox"> Print comments</label>
<button type="button" id="dc:download">Download review</button>
</div>
</header>
<div class="dc-layout">
<main id="dc:doc" class="dc-page" tabindex="-1">
<article class="dc-doc" aria-label="${escapeHtml(title)}">
${body}
</article>
</main>
<aside class="dc-rail" id="dc:rail" data-ui aria-label="Comments">
<h2 class="dc-rail-title">Comments</h2>
<p class="dc-rail-empty" id="dc:empty">No comments yet. Select text in the document to add one.</p>
<div id="dc:threads"></div>
<noscript><p>Comments need JavaScript to show here.</p></noscript>
</aside>
</div>
<p class="dc-status" id="dc:status" role="status" aria-live="polite" data-ui></p>
<script type="application/json" id="dc:data">${jsonForScript(data)}</script>
<script>${REVIEW_APP}</script>
</body>
</html>
`;
  return { html, data, blocks: r.blocks, counted: r.counted };
}

const CALLOUT_LABELS: Record<string, string> = {
  note: 'Note',
  tip: 'Tip',
  important: 'Important',
  warning: 'Warning',
  caution: 'Caution',
};

/**
 * Renders the doc and tracks, for every text block and atom, its offset in `indexText`'s text. The
 * walk follows `indexText` exactly: a text block or block atom after any text starts with a `\n`,
 * text counts its characters, and each atom counts one object character.
 */
class Renderer {
  blocks: { o: number; text: string }[] = [];
  private len = 0;
  get counted(): number {
    return this.len;
  }
  private slugs: string[];
  private slugAt = 0;
  /** Ids on the page so far: heading slugs first, then those raw HTML claims. */
  private ids: Set<string>;
  /** Raw `<a>` nesting in the text block being written. */
  private links = new LinkNesting();
  private refs: Map<string, { url: string; title: string | null }>;
  private footnoteNumbers = new Map<string, number>();
  /** Each note's body, and the suggestion marks for its `<li>` when the note is a suggestion. */
  private footnoteDefs = new Map<string, { body: string; attrs: string }>();
  private footnoteRefCount = new Map<string, number>();
  /** Comment ranges in text offsets, from threads found by their anchors. */
  private ranges: CommentRange[] = [];
  private current: { o: number; text: string } | null = null;
  positions: Record<string, number | null> = Object.create(null) as Record<string, number | null>;
  leftOut: string[] = [];
  /** Threads on parts of a diagram, by the diagram's id. */
  private partThreads = new Map<string, { id: string; resolved: boolean }[]>();
  private assetUrls = new Map<string, string | null>();
  /**
   * The ranges by where they start, the next one not yet reached, and the ones that may still
   * cover text, in thread order. Offsets only grow, so each range joins and leaves `live` once.
   */
  private byStart: (CommentRange & { n: number })[] = [];
  private nextRange = 0;
  private live: (CommentRange & { n: number })[] = [];

  constructor(
    private doc: PMNode,
    private input: HtmlExportInput,
    settled: SettledView,
    threads: CommentThread[],
  ) {
    this.slugs = headingSlugs(doc);
    this.ids = new Set(this.slugs);
    this.refs = docRefDefs(doc);
    this.numberFootnotes(doc);
    for (const t of threads) {
      const part = partOf(t);
      if (part) {
        // A comment on a named part of a diagram has no text to find: it sits on the diagram,
        // whose offset is known once it is drawn.
        const list = this.partThreads.get(part.diagram) ?? [];
        list.push({ id: t.id, resolved: t.status === 'resolved' });
        this.partThreads.set(part.diagram, list);
        this.positions[t.id] = null;
        continue;
      }
      // Threads are anchored on the live doc's text, suggestions and all; the copy may show less.
      const found = commentedBlock(t.anchor)
        ? findCommentedBlock(input.doc, t.anchor)
        : findAnchor(settled.liveText, t.anchor);
      if (!found) {
        this.positions[t.id] = null;
        continue;
      }
      const at = settled.toSettled(found.from, found.to);
      this.positions[t.id] = at.from;
      if (at.removed) this.leftOut.push(t.id);
      else if (at.to > at.from)
        this.ranges.push({ from: at.from, to: at.to, id: t.id, resolved: t.status === 'resolved' });
    }
    this.byStart = this.ranges.map((r, n) => ({ ...r, n })).sort((a, b) => a.from - b.from);
  }

  /** The ranges that start before `end` and end after `start`, in thread order. */
  private rangesNear(start: number, end: number): CommentRange[] {
    let added = false;
    while (this.nextRange < this.byStart.length && this.byStart[this.nextRange]!.from < end) {
      this.live.push(this.byStart[this.nextRange++]!);
      added = true;
    }
    if (added) this.live.sort((a, b) => a.n - b.n);
    this.live = this.live.filter((r) => r.to > start);
    return this.live;
  }

  render(): string {
    const body = this.blocksOf(this.doc.content ?? []);
    return body + this.footnotesSection();
  }

  private numberFootnotes(doc: PMNode) {
    const visit = (n: PMNode) => {
      if (n.type === 'footnoteRef') {
        const label = normalizeLabel(String(n.attrs?.label ?? ''));
        if (!this.footnoteNumbers.has(label))
          this.footnoteNumbers.set(label, this.footnoteNumbers.size + 1);
      }
      n.content?.forEach(visit);
    };
    visit(doc);
  }

  // Offsets ----------------------------------------------------------------------------------

  private startBlock(): number {
    if (this.len > 0) this.len += 1;
    return this.len;
  }

  /**
   * Counts a block atom (one object character) and returns the attributes its element carries:
   * its class, its offset and, when a comment covers it, the comment's highlight and thread ids,
   * as the review page draws it for a new comment.
   */
  private blockAtom(cls = '', parts: { id: string; resolved: boolean }[] = []): string {
    const o = this.startBlock();
    this.len += 1;
    for (const p of parts) this.positions[p.id] = o;
    const ids: { id: string; resolved: boolean }[] = [...this.rangesNear(o, o + 1), ...parts];
    const classes = [cls];
    let thread = '';
    if (ids.length) {
      classes.push('dc-comment-block');
      if (ids.every((r) => r.resolved)) classes.push('dc-resolved');
      thread = ` data-thread="${escapeHtml(ids.map((r) => r.id).join(' '))}"`;
    }
    const c = classes.filter(Boolean).join(' ');
    return `${c ? ` class="${c}"` : ''} data-o="${o}" data-block-atom${thread}`;
  }

  // Blocks -----------------------------------------------------------------------------------

  private blocksOf(nodes: PMNode[]): string {
    return nodes.map((n) => this.block(n)).join('\n');
  }

  private block(node: PMNode): string {
    const html = this.blockInner(node);
    const s = node.attrs?.suggestion as
      { id: string; kind: string; author?: string; reason?: string } | null | undefined;
    // A block that writes nothing here (a note moved to the Notes list) leaves no empty box.
    if (!s || html === '') return html;
    const tag = s.kind === 'insert' ? 'ins' : 'del';
    const cls = `dc-sugg-block dc-${tag}`;
    const rest = ` data-suggestion="${escapeHtml(s.id)}" title="${escapeHtml(suggestionTitle(s.kind, s.author, s.reason))}"`;
    // A list item or a summary must stay a direct child of its list or details, so it carries
    // the suggestion itself instead of being wrapped.
    const own = /^<(li|summary)(?=[\s>])( class="([^"]*)")?/.exec(html);
    if (own) {
      const classes = own[3] ? `${own[3]} ${cls}` : cls;
      return `<${own[1]} class="${classes}"${rest}${html.slice(own[0].length)}`;
    }
    return `<div class="${cls}"${rest}>${html}</div>`;
  }

  private blockInner(node: PMNode): string {
    const a = node.attrs ?? {};
    switch (node.type) {
      case 'paragraph':
        return `<p${this.textBlock(node)}</p>`;
      case 'heading': {
        const level = Math.min(6, Math.max(1, Number(a.level) || 1));
        const id = this.slugs[this.slugAt++] ?? '';
        return `<h${level} id="${escapeHtml(id)}"${this.textBlock(node)}</h${level}>`;
      }
      case 'codeBlock': {
        const lang = String(a.language ?? '');
        const cls = lang ? ` class="language-${escapeHtml(lang)}"` : '';
        const code = `<pre class="dc-code"${lang ? ` data-lang="${escapeHtml(lang)}"` : ''}><code${cls}${this.textBlock(node)}</code></pre>`;
        // The doc is settled by now, so what is still marked shows as a change.
        const chart = mermaidText(node, 'show');
        const drawn = chart === null ? null : this.input.renderMermaid?.(chart);
        if (!drawn) return code;
        // Its code stays in the copy, closed: comments can be on it.
        return `<figure class="dc-figure dc-mermaid"><img src="${svgDataUri(drawn.svg)}" alt="${escapeHtml(drawn.alt || 'Chart')}"><details class="dc-source"><summary data-ui>Code of this chart</summary>${code}</details></figure>`;
      }
      case 'blockquote':
        return `<blockquote${dirOf(node)}>${this.blocksOf(node.content ?? [])}</blockquote>`;
      case 'callout': {
        const kind = Object.hasOwn(CALLOUT_LABELS, String(a.kind)) ? String(a.kind) : 'note';
        return `<aside class="dc-callout dc-callout-${kind}" role="note"><p class="dc-callout-label" data-ui>${CALLOUT_LABELS[kind]}</p>${this.blocksOf(node.content ?? [])}</aside>`;
      }
      case 'bulletList':
        return `<ul${dirOf(node)}${a.spread ? '' : ' class="dc-tight"'}>${this.items(node)}</ul>`;
      case 'orderedList': {
        const start = Number(a.start ?? 1);
        return `<ol${dirOf(node)}${start !== 1 ? ` start="${start}"` : ''}${a.spread ? '' : ' class="dc-tight"'}>${this.items(node)}</ol>`;
      }
      case 'taskList': {
        const tag = a.ordered ? 'ol' : 'ul';
        const start = Number(a.start ?? 1);
        return `<${tag} class="dc-tasks${a.spread ? '' : ' dc-tight'}"${a.ordered && start !== 1 ? ` start="${start}"` : ''}>${this.items(node)}</${tag}>`;
      }
      case 'listItem':
        return `<li>${this.blocksOf(node.content ?? [])}</li>`;
      case 'taskItem': {
        if (a.plain) return `<li class="dc-task-plain">${this.blocksOf(node.content ?? [])}</li>`;
        const checked = Boolean(a.checked);
        return `<li class="dc-task${checked ? ' dc-done' : ''}"><input type="checkbox" disabled${checked ? ' checked' : ''} aria-label="${checked ? 'Done' : 'Not done'}" data-ui>${this.blocksOf(node.content ?? [])}</li>`;
      }
      case 'table':
        return this.table(node);
      case 'horizontalRule':
        return `<hr${this.blockAtom()}>`;
      case 'image':
        return this.figure(node, 'image');
      case 'diagram':
        return this.figure(node, 'diagram');
      case 'chart':
        return this.chart(node);
      case 'embed': {
        const part = a.kind ? (this.input.renderPart?.(a) ?? null) : null;
        if (part) {
          const title = String(a.title || part.title);
          return `<figure${this.blockAtom('dc-figure dc-part')}><img src="${svgDataUri(part.svg)}" alt="${escapeHtml(title)}"><figcaption>${escapeHtml(title)}</figcaption></figure>`;
        }
        return `<figure${this.blockAtom('dc-embed')}><p data-ui>${escapeHtml(leftOut(a))}</p></figure>`;
      }
      case 'blockMath': {
        const attrs = this.blockAtom('dc-math-block');
        return `<div${attrs}>${math(String(a.latex ?? ''), true)}</div>`;
      }
      case 'details':
        return `<details class="dc-details"${a.open ? ' open' : ''}>${this.blocksOf(node.content ?? [])}</details>`;
      case 'detailsSummary':
        return `<summary${this.textBlock(node)}</summary>`;
      case 'detailsContent':
        return `<div class="dc-details-body">${this.blocksOf(node.content ?? [])}</div>`;
      case 'footnoteDef': {
        // Labels match without regard to case or spacing, as Markdown reads them.
        const written = String(a.label ?? '');
        const label = normalizeLabel(written);
        if (!this.footnoteNumbers.has(label))
          this.footnoteNumbers.set(label, this.footnoteNumbers.size + 1);
        const body = this.blocksOf(node.content ?? []);
        // The first definition of a label is the note, as the git host reads it. A later one stays
        // where it was written, so its text, and any comment on it, is still shown.
        if (!this.footnoteDefs.has(label)) {
          // The note's suggestion goes with it to its item in the Notes list.
          this.footnoteDefs.set(label, { body, attrs: suggestionAttrs(node) });
          return '';
        }
        return `<aside class="dc-fn-dup" aria-label="A second note named ${escapeHtml(written)}, not used">${body}</aside>`;
      }
      case 'rawBlock':
        return this.rawBlock(node);
      default:
        // An unknown block: show its text, never drop it silently.
        if (node.content) return `<div>${this.blocksOf(node.content)}</div>`;
        return `<div${this.blockAtom()}></div>`;
    }
  }

  private items(list: PMNode): string {
    return (list.content ?? []).map((i) => this.block(i)).join('');
  }

  private table(node: PMNode): string {
    const rows = node.content ?? [];
    const head = rows[0]?.content?.every((c) => c.type === 'tableHeader') ? rows[0] : undefined;
    const row = (r: PMNode, header: boolean) =>
      `<tr${suggestionAttrs(r)}>${(r.content ?? [])
        .map((c) => {
          const tag = c.type === 'tableHeader' ? 'th' : 'td';
          const a = c.attrs ?? {};
          const attrs = [
            header && tag === 'th' ? ' scope="col"' : '',
            Number(a.colspan) > 1 ? ` colspan="${Number(a.colspan)}"` : '',
            Number(a.rowspan) > 1 ? ` rowspan="${Number(a.rowspan)}"` : '',
            ALIGN.has(String(a.align)) ? ` style="text-align:${String(a.align)}"` : '',
            suggestionAttrs(c),
          ].join('');
          return `<${tag}${attrs}>${this.blocksOf(c.content ?? [])}</${tag}>`;
        })
        .join('')}</tr>`;
    // Rendered in document order: offsets are counted as the rows are written.
    const thead = head ? `<thead>${row(head, true)}</thead>` : '';
    const body = (head ? rows.slice(1) : rows).map((r) => row(r, false)).join('');
    return `<div class="dc-table" role="region" tabindex="0" aria-label="Table"><table${dirOf(node)}>${thead}<tbody>${body}</tbody></table></div>`;
  }

  private figure(node: PMNode, kind: 'image' | 'diagram'): string {
    const a = node.attrs ?? {};
    // Comments on parts of a diagram go on the first diagram with that id, as the canvas does.
    const id = kind === 'diagram' ? String(a.id ?? '') : '';
    const parts = (id && this.partThreads.get(id)) || [];
    if (id) this.partThreads.delete(id);
    const attrs = this.blockAtom(`dc-figure dc-${kind}`, parts);
    const alt = String(a.alt ?? '');
    const src = String(a.src ?? '');
    const url = this.assetUrl(src);
    const titleAttr = a.title ? ` title="${escapeHtml(String(a.title))}"` : '';
    const width = Number(a.width);
    const widthAttr = Number.isInteger(width) && width > 0 ? ` width="${width}"` : '';
    const img = url
      ? `<img src="${escapeHtml(url)}" alt="${escapeHtml(alt)}"${titleAttr}${widthAttr}>`
      : `<span class="dc-missing" role="img" aria-label="${escapeHtml(alt || 'Image')}">${escapeHtml(alt || 'An image')} (not included in this copy)</span>`;
    return `<figure${attrs}>${img}</figure>`;
  }

  private chart(node: PMNode): string {
    const attrs = this.blockAtom('dc-figure dc-chart');
    const a = node.attrs ?? {};
    const title = String(a.title ?? '');
    const caption = title ? `<figcaption>${escapeHtml(title)}</figcaption>` : '';
    const svg = this.input.renderChart?.(a) ?? null;
    if (svg) {
      // Its title is drawn in it.
      return `<figure${attrs}><img src="${svgDataUri(svg)}" alt="${escapeHtml(title || 'Chart')}"></figure>`;
    }
    const rows = chartRows(a, (src) => {
      const bytes = this.readRepo(src);
      return bytes ? new TextDecoder().decode(bytes) : null;
    });
    if (rows.length === 0) {
      return `<figure${attrs}><span class="dc-missing">The chart's data is not included in this copy.</span>${caption}</figure>`;
    }
    const [head, ...rest] = rows;
    const cells = (r: string[], tag: string) =>
      `<tr>${r.map((c) => `<${tag}${tag === 'th' ? ' scope="col"' : ''}>${escapeHtml(c)}</${tag}>`).join('')}</tr>`;
    return `<figure${attrs}>${caption}<div class="dc-table" role="region" tabindex="0" aria-label="${escapeHtml(title || 'Chart data')}"><table><thead>${cells(head!, 'th')}</thead><tbody>${rest.map((r) => cells(r, 'td')).join('')}</tbody></table></div></figure>`;
  }

  private rawBlock(node: PMNode): string {
    const src = String(node.attrs?.source ?? '');
    if (node.attrs?.format === 'html') {
      const attrs = this.blockAtom('dc-raw-html');
      // HTML headings take their slugs in order, as `headingSlugs` counts them.
      const tokens = htmlTokens(src);
      const count = htmlHeadings(tokens).length;
      const ids = this.slugs.slice(this.slugAt, this.slugAt + count);
      this.slugAt += count;
      const html = sanitizeHtml(tokens, {
        image: (s) => this.assetUrl(s),
        headingIds: ids,
        ids: this.ids,
      });
      return `<div${attrs}>${html}</div>`;
    }
    // Reference definitions are read for the links that use them; they are not content.
    // They are read with the same line-by-line reader the links use, so the two agree.
    const { defs, rest } = scanRefDefs(src);
    if (defs.length > 0 && !rest.trim()) {
      return `<div hidden${this.blockAtom()}></div>`;
    }
    return `<pre${this.blockAtom('dc-raw')}>${escapeHtml(src)}</pre>`;
  }

  private footnotesSection(): string {
    if (this.footnoteNumbers.size === 0) return '';
    const items = [...this.footnoteNumbers.entries()]
      .sort((x, y) => x[1] - y[1])
      .map(([label, n]) => {
        const def = this.footnoteDefs.get(label);
        const body = def?.body ?? '<p data-ui>This note is missing.</p>';
        const refs = this.footnoteRefCount.get(label) ?? 0;
        const back = Array.from(
          { length: refs },
          (_, i) =>
            ` <a class="dc-fn-back" href="#fnref:${n}${i ? `-${i}` : ''}" data-ui aria-label="Back to the text for note ${n}">↩</a>`,
        ).join('');
        return `<li id="fn:${n}" value="${n}"${def?.attrs ?? ''}>${body}${back}</li>`;
      })
      .join('');
    return `\n<section class="dc-footnotes" aria-label="Notes"><h2 data-ui>Notes</h2><ol>${items}</ol></section>`;
  }

  // Inline -----------------------------------------------------------------------------------

  /** Opens a text block: returns ` data-o="n">` and the rendered content, ready for the close tag. */
  private textBlock(node: PMNode): string {
    const o = this.startBlock();
    const rec = { o, text: '' };
    this.blocks.push(rec);
    this.current = rec;
    const html = this.inlines(node.content ?? []);
    this.current = null;
    return ` data-o="${o}">${html}`;
  }

  private inlines(nodes: PMNode[]): string {
    let out = '';
    const openTags: string[] = [];
    this.links = new LinkNesting();
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i]!;
      const link = n.marks?.find((m) => m.type === 'link');
      if (link) {
        // A link split by other marks is one link: group the run.
        let j = i;
        let inner = '';
        // Tags opened inside the link close inside it, so the markup stays nested.
        const linkTags: string[] = [];
        while (j < nodes.length && sameLink(nodes[j]!.marks, link)) {
          inner += this.inline(nodes[j]!, linkTags, true);
          j++;
        }
        while (linkTags.length) inner += `</${linkTags.pop()!}>`;
        // Inside a raw `<a>` already open, a Markdown link would nest anchors: it shows as text.
        out += openTags.includes('a')
          ? `<span class="dc-link">${inner}</span>`
          : this.linkTag(link, inner);
        i = j - 1;
        continue;
      }
      out += this.inline(n, openTags, false);
    }
    while (openTags.length) out += `</${openTags.pop()!}>`;
    return out;
  }

  private linkTag(link: PMMark, inner: string): string {
    const href = safeHref(String(link.attrs?.href ?? ''));
    const title = link.attrs?.title ? ` title="${escapeHtml(String(link.attrs.title))}"` : '';
    if (href === null) return `<span class="dc-link">${inner}</span>`;
    const ext = isExternal(href) ? ' class="dc-ext" rel="noopener noreferrer"' : '';
    return `<a href="${escapeHtml(href)}"${title}${ext}>${inner}</a>`;
  }

  private inline(n: PMNode, openTags: string[], inLink: boolean): string {
    if (n.type === 'text') return this.wrapMarks(n.marks, this.text(n.text ?? ''), inLink);
    const a = n.attrs ?? {};
    const atom = (html: string, cls = '') => {
      this.len += 1;
      if (this.current) this.current.text += OBJECT_CHAR;
      return `<span data-atom${cls ? ` class="${cls}"` : ''}>${html}</span>`;
    };
    switch (n.type) {
      case 'hardBreak':
        this.len += 1;
        if (this.current) this.current.text += OBJECT_CHAR;
        return '<br data-atom>';
      case 'footnoteRef': {
        const label = normalizeLabel(String(a.label ?? ''));
        const num = this.footnoteNumbers.get(label) ?? 0;
        const seen = this.footnoteRefCount.get(label) ?? 0;
        this.footnoteRefCount.set(label, seen + 1);
        // Ids come from the note's number, so any label, spaces and all, gives a plain id.
        const id = `fnref:${num}${seen ? `-${seen}` : ''}`;
        // Inside a link, Markdown or a raw `<a>`, the marker cannot be a link of its own (no `<a>`
        // in an `<a>`): it shows the number only, and keeps its id so the back link lands on it.
        const marker =
          inLink || openTags.includes('a')
            ? `<sup id="${id}" aria-label="Note ${num}">${num}</sup>`
            : `<sup><a href="#fn:${num}" id="${id}" aria-label="Note ${num}">${num}</a></sup>`;
        return this.wrapMarks(n.marks, atom(marker, 'dc-fnref'), inLink);
      }
      case 'inlineMath':
        return this.wrapMarks(n.marks, atom(math(String(a.latex ?? ''), false), 'dc-math'), inLink);
      case 'rawInline': {
        const src = String(a.source ?? '');
        if (a.format === 'html') {
          const tag = sanitizeTag(src, {
            image: (s) => this.assetUrl(s),
            inline: true,
            ids: this.ids,
          });
          // The tag itself is the object character; its text follows as ordinary text. Anything the
          // tag shows itself (a refused tag as text, an image's alt) sits inside the atom, so it
          // counts as that one character and offsets stay true.
          if (!tag) return atom(src.startsWith('<!--') ? '' : escapeHtml(src));
          // A link inside a link is not allowed in HTML: inside one, Markdown or a raw `<a>`, an
          // `<a>` is shown as text, and so is the `</a>` that closes it.
          if (tag.name === 'a' && this.links.asText(tag.kind, inLink || openTags.includes('a'))) {
            // Shown as text, so the id it claimed is not written: give it back.
            if (tag.id) this.ids.delete(tag.id);
            return atom(escapeHtml(src));
          }
          // A stray `</a>` inside a Markdown link closes nothing.
          if (inLink && tag.name === 'a') return atom('');
          if (tag.kind === 'void') return atom(tag.html);
          const marker = atom('');
          if (tag.kind === 'open') {
            openTags.push(tag.name);
            return marker + tag.html;
          }
          const at = openTags.lastIndexOf(tag.name);
          if (at < 0) return marker;
          let close = '';
          while (openTags.length > at) close += `</${openTags.pop()!}>`;
          return marker + close;
        }
        // Inside a raw `<a>` a reference link shows its text only, as inside a Markdown link.
        return this.wrapMarks(
          n.marks,
          atom(this.rawMarkdown(src, inLink || openTags.includes('a'))),
          inLink,
        );
      }
      default:
        return atom('');
    }
  }

  /** Inline Markdown kept as source: images and reference links render; anything else is text. */
  private rawMarkdown(src: string, inLink: boolean): string {
    const img = src.match(/^!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"([^"]*)")?\s*\)$/);
    if (img) {
      const url = this.assetUrl(img[2]!);
      return url
        ? `<img class="dc-inline-img" src="${escapeHtml(url)}" alt="${escapeText(img[1]!)}">`
        : `<span class="dc-missing">${escapeText(img[1] || 'An image')}</span>`;
    }
    const ref = src.match(/^(!?)\[([^\]]*)\](?:\[([^\]]*)\])?$/);
    if (ref) {
      const def = this.refs.get(normalizeLabel(ref[3] || ref[2]!));
      if (def && ref[1]) {
        const url = this.assetUrl(def.url);
        if (url)
          return `<img class="dc-inline-img" src="${escapeHtml(url)}" alt="${escapeText(ref[2]!)}">`;
      } else if (def && !inLink) {
        return this.linkTag(
          { type: 'link', attrs: { href: def.url, title: def.title } },
          escapeText(ref[2]!),
        );
      }
    }
    return escapeHtml(src);
  }

  private text(t: string): string {
    const start = this.len;
    this.len += t.length;
    if (this.current) this.current.text += t;
    const near = this.rangesNear(start, start + t.length);
    if (near.length === 0) return escapeHtml(t);
    // Split at every comment boundary inside this run and wrap the covered pieces.
    const cuts = new Set([0, t.length]);
    for (const r of near) {
      if (r.from > start && r.from < start + t.length) cuts.add(r.from - start);
      if (r.to > start && r.to < start + t.length) cuts.add(r.to - start);
    }
    const points = [...cuts].sort((x, y) => x - y);
    let out = '';
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i]!;
      const b = points[i + 1]!;
      const piece = escapeHtml(t.slice(a, b));
      const ids = near.filter((r) => r.from <= start + a && r.to >= start + b);
      if (ids.length === 0) out += piece;
      else {
        const resolved = ids.every((r) => r.resolved);
        out += `<mark class="dc-comment${resolved ? ' dc-resolved' : ''}" data-thread="${escapeHtml(ids.map((r) => r.id).join(' '))}">${piece}</mark>`;
      }
    }
    return out;
  }

  private wrapMarks(marks: PMMark[] | undefined, html: string, inLink: boolean): string {
    let out = html;
    for (const m of [...(marks ?? [])].reverse()) {
      switch (m.type) {
        case 'bold':
          out = `<strong>${out}</strong>`;
          break;
        case 'italic':
          out = `<em>${out}</em>`;
          break;
        case 'strike':
          out = `<s>${out}</s>`;
          break;
        case 'code':
          out = `<code>${out}</code>`;
          break;
        case 'highlight':
          out = `<mark class="dc-hl">${out}</mark>`;
          break;
        case 'suggestionInsert':
        case 'suggestionDelete': {
          const tag = m.type === 'suggestionInsert' ? 'ins' : 'del';
          const a = m.attrs ?? {};
          const author = (a.author as Partial<Author> | string | undefined) ?? '';
          const name =
            typeof author === 'string'
              ? author
              : author.kind === 'claude'
                ? AI
                : (author.name ?? '');
          out = `<${tag} class="dc-${tag}" data-suggestion="${escapeHtml(String(a.id ?? ''))}" title="${escapeHtml(suggestionTitle(tag === 'ins' ? 'insert' : 'delete', name, String(a.reason ?? '')))}">${out}</${tag}>`;
          break;
        }
        case 'link':
          if (!inLink) out = this.linkTag(m, out);
          break;
        default:
        // Comment marks are drawn from the threads' anchors; unknown marks add nothing.
      }
    }
    return out;
  }

  // Assets -----------------------------------------------------------------------------------

  private readRepo(src: string): Uint8Array | null {
    if (!this.input.readAsset || isExternal(src)) return null;
    const { path } = splitHref(src);
    const repoPath = resolveRepoPath(this.input.path, path);
    return repoPath === null ? null : this.input.readAsset(repoPath);
  }

  /** A data URI for a repo image, so the copy works offline. Remote images are left out on purpose. */
  private assetUrl(src: string): string | null {
    // A picture used again is read and encoded once.
    let url = this.assetUrls.get(src);
    if (url === undefined) {
      url = this.readAssetUrl(src);
      this.assetUrls.set(src, url);
    }
    return url;
  }

  private readAssetUrl(src: string): string | null {
    if (/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(src)) return src;
    const bytes = this.readRepo(src);
    if (!bytes) return null;
    const type = imageType(bytes);
    if (!type) return null;
    return `data:${type};base64,${Buffer.from(bytes).toString('base64')}`;
  }
}

/** A comment's highlight in the copy's text offsets. */
interface CommentRange {
  from: number;
  to: number;
  id: string;
  resolved: boolean;
}

function sameLink(marks: PMMark[] | undefined, link: PMMark): boolean {
  const m = marks?.find((x) => x.type === 'link');
  return !!m && m.attrs?.href === link.attrs?.href && m.attrs?.title === link.attrs?.title;
}

/** The class, id and title that mark a suggested row, cell or note, or '' when it has none. */
function suggestionAttrs(node: PMNode): string {
  const s = node.attrs?.suggestion as
    { id: string; kind: string; author?: string; reason?: string } | null | undefined;
  if (!s) return '';
  const tag = s.kind === 'insert' ? 'ins' : 'del';
  return ` class="dc-sugg-block dc-${tag}" data-suggestion="${escapeHtml(s.id)}" title="${escapeHtml(suggestionTitle(s.kind, s.author, s.reason))}"`;
}

function suggestionTitle(kind: string, author = '', reason = ''): string {
  const who = author ? ` by ${author === 'claude' ? AI : author}` : '';
  const what = kind === 'insert' ? `Suggested addition${who}` : `Suggested removal${who}`;
  return reason ? `${what}: ${reason}` : what;
}

function math(latex: string, display: boolean): string {
  return katex.renderToString(latex, {
    output: 'mathml',
    throwOnError: false,
    displayMode: display,
  });
}

/** The only cell alignments written: any other value is dropped, so no other style gets in. */
const ALIGN = new Set(['left', 'center', 'right']);

function imageType(bytes: Uint8Array): string | null {
  const b = bytes;
  // Full signatures, so a text file cannot pass for an image by its first bytes.
  const starts = (sig: number[], at = 0) => sig.every((x, i) => b[at + i] === x);
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (starts([0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (starts([0x47, 0x49, 0x46, 0x38]) && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61)
    return 'image/gif';
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
  // SVG shown through <img> cannot run script, so it is safe to inline as is. It is known by its
  // bytes, never by its name, so no other file can pass as an image.
  return isSvg(b) ? 'image/svg+xml' : null;
}

function svgDataUri(svg: string): string {
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

/** JSON inside a script element: `<` is escaped so the text can never close the element. */
function jsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function randomId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
}

/** Lists, quotes and tables whose words run from right to left have their other side first. */
function dirOf(node: PMNode): string {
  return isRightToLeft(plainText(node)) ? ' dir="rtl"' : '';
}
