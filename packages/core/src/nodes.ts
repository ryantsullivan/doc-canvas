import { Mark, Node, mergeAttributes } from '@tiptap/core';

/**
 * Custom nodes and marks that doc-canvas adds on top of Tiptap's open-source extensions.
 * These definitions are headless: they carry the schema and the HTML parse/render rules only.
 * The web package extends them with React node views; the studio uses them to build the schema.
 */

export const CALLOUT_KINDS = ['note', 'tip', 'important', 'warning', 'caution'] as const;
export type CalloutKind = (typeof CALLOUT_KINDS)[number];

/** A GitHub alert (`> [!NOTE]`), so callouts render natively in the git host. */
export const Callout = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,
  addAttributes() {
    return {
      kind: {
        default: 'note',
        parseHTML: (el) => el.getAttribute('data-kind') ?? 'note',
        renderHTML: (attrs) => ({ 'data-kind': attrs.kind as string }),
      },
    };
  },
  parseHTML: () => [{ tag: 'aside[data-callout]' }],
  renderHTML: ({ HTMLAttributes }) => [
    'aside',
    mergeAttributes(HTMLAttributes, { 'data-callout': '', role: 'note' }),
    0,
  ],
});

/** A footnote marker in the text, `[^label]`. */
export const FootnoteRef = Node.create({
  name: 'footnoteRef',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return { label: { default: '1' } };
  },
  parseHTML: () => [
    { tag: 'sup[data-footnote-ref]', getAttrs: (el) => ({ label: el.getAttribute('data-label') }) },
  ],
  renderHTML: ({ node }) => [
    'sup',
    { 'data-footnote-ref': '', 'data-label': node.attrs.label as string },
    String(node.attrs.label),
  ],
  renderText: ({ node }) => `[^${String(node.attrs.label)}]`,
});

/** The note itself, `[^label]: text`. Kept where the author wrote it; the editor shows it at the end. */
export const FootnoteDef = Node.create({
  name: 'footnoteDef',
  group: 'block',
  content: 'block+',
  defining: true,
  addAttributes() {
    return { label: { default: '1' } };
  },
  parseHTML: () => [
    {
      tag: 'section[data-footnote-def]',
      getAttrs: (el) => ({ label: el.getAttribute('data-label') }),
    },
  ],
  renderHTML: ({ node, HTMLAttributes }) => [
    'section',
    mergeAttributes(HTMLAttributes, {
      'data-footnote-def': '',
      'data-label': node.attrs.label as string,
    }),
    0,
  ],
});

/** A diagram Claude draws: a module on disk at `<name>.canvas/diagrams/<id>.jsx`, shown as SVG. */
export const Diagram = Node.create({
  name: 'diagram',
  group: 'block',
  atom: true,
  draggable: true,
  addAttributes() {
    return {
      id: { default: '' },
      alt: { default: '' },
      /** The path of the rendered SVG written into the Markdown, relative to the doc. */
      src: { default: '' },
    };
  },
  parseHTML: () => [{ tag: 'figure[data-diagram]' }],
  renderHTML: ({ HTMLAttributes }) => [
    'figure',
    mergeAttributes(HTMLAttributes, { 'data-diagram': '' }),
  ],
});

/** A chart drawn from rows: a CSV in the repo (`src`) or inline CSV (`data`). */
export const Chart = Node.create({
  name: 'chart',
  group: 'block',
  atom: true,
  draggable: true,
  addAttributes() {
    return {
      kind: { default: 'bar' },
      src: { default: '' },
      data: { default: '' },
      x: { default: '' },
      y: { default: '' },
      title: { default: '' },
      subtitle: { default: '' },
      // What the chart points out. Each can name several, with `|` between them.
      highlight: { default: '' },
      notes: { default: '' },
      lines: { default: '' },
      zones: { default: '' },
    };
  },
  parseHTML: () => [{ tag: 'figure[data-chart]' }],
  renderHTML: ({ HTMLAttributes }) => [
    'figure',
    mergeAttributes(HTMLAttributes, { 'data-chart': '' }),
  ],
});

/**
 * An embedded HTML page, run in a sandboxed frame on the second origin. With a `kind`, it is a live part
 * of a file of that canvas instead: `src` is the file and `view` the part, in the words of its canvas.
 */
export const Embed = Node.create({
  name: 'embed',
  group: 'block',
  atom: true,
  draggable: true,
  addAttributes() {
    return {
      src: { default: '' },
      html: { default: '' },
      height: { default: 360 },
      title: { default: '' },
      kind: { default: '' },
      view: { default: '' },
    };
  },
  parseHTML: () => [{ tag: 'figure[data-embed]' }],
  renderHTML: ({ HTMLAttributes }) => [
    'figure',
    mergeAttributes(HTMLAttributes, { 'data-embed': '' }),
  ],
});

/**
 * Markdown the editor does not model (reference definitions, unknown directives, raw HTML blocks).
 * Kept byte for byte so a round trip never loses it.
 */
export const RawBlock = Node.create({
  name: 'rawBlock',
  group: 'block',
  atom: true,
  addAttributes() {
    return { source: { default: '' }, format: { default: 'markdown' } };
  },
  parseHTML: () => [{ tag: 'div[data-raw-block]' }],
  renderHTML: ({ HTMLAttributes }) => [
    'div',
    mergeAttributes(HTMLAttributes, { 'data-raw-block': '' }),
  ],
});

/** Inline Markdown or HTML the editor does not model, kept byte for byte. */
export const RawInline = Node.create({
  name: 'rawInline',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes() {
    return { source: { default: '' }, format: { default: 'markdown' } };
  },
  parseHTML: () => [{ tag: 'span[data-raw-inline]' }],
  renderHTML: ({ HTMLAttributes, node }) => [
    'span',
    mergeAttributes(HTMLAttributes, { 'data-raw-inline': '' }),
    String(node.attrs.source),
  ],
  renderText: ({ node }) => String(node.attrs.source),
});

/**
 * Suggestion marks. An insertion shows text Claude (or a person) proposes to add; a deletion marks text
 * proposed for removal. Neither is written into the Markdown: open suggestions live in side files.
 */
const suggestionAttrs = () => ({
  id: { default: '' },
  author: { default: 'claude' },
  reason: { default: '' },
  createdAt: { default: '' },
});

export const SuggestionInsert = Mark.create({
  name: 'suggestionInsert',
  inclusive: false,
  excludes: 'suggestionDelete',
  addAttributes: suggestionAttrs,
  parseHTML: () => [{ tag: 'ins[data-suggestion]' }],
  renderHTML: ({ HTMLAttributes }) => [
    'ins',
    mergeAttributes(HTMLAttributes, { 'data-suggestion': '' }),
    0,
  ],
});

export const SuggestionDelete = Mark.create({
  name: 'suggestionDelete',
  inclusive: false,
  excludes: 'suggestionInsert',
  addAttributes: suggestionAttrs,
  parseHTML: () => [{ tag: 'del[data-suggestion]' }],
  renderHTML: ({ HTMLAttributes }) => [
    'del',
    mergeAttributes(HTMLAttributes, { 'data-suggestion': '' }),
    0,
  ],
});

/** A comment anchor. The thread itself lives in `<name>.canvas/comments/<id>.json`. */
export const CommentMark = Mark.create({
  name: 'comment',
  inclusive: false,
  excludes: '',
  addAttributes: () => ({ id: { default: '' } }),
  parseHTML: () => [{ tag: 'span[data-comment]' }],
  renderHTML: ({ HTMLAttributes }) => [
    'span',
    mergeAttributes(HTMLAttributes, { 'data-comment': '' }),
    0,
  ],
});

/**
 * Display math (`$$…$$` or a `math` code fence), as LaTeX. Schema only: the canvas draws it with
 * its own node view and loads KaTeX when a doc first shows math, so docs without math never pay
 * for it. Same name, attribute and HTML as `@tiptap/extension-mathematics`.
 */
export const BlockMath = Node.create({
  name: 'blockMath',
  group: 'block',
  atom: true,
  addAttributes() {
    return {
      latex: {
        default: '',
        parseHTML: (element) => element.getAttribute('data-latex') ?? '',
        renderHTML: (attributes) => ({ 'data-latex': attributes.latex }),
      },
    };
  },
  parseHTML: () => [{ tag: 'div[data-type="block-math"]' }],
  renderHTML: ({ HTMLAttributes }) => [
    'div',
    mergeAttributes(HTMLAttributes, { 'data-type': 'block-math' }),
  ],
});

/** Inline math (`$…$`), as LaTeX. Schema only, like `BlockMath`. */
export const InlineMath = Node.create({
  name: 'inlineMath',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes() {
    return {
      latex: {
        default: '',
        parseHTML: (element) => element.getAttribute('data-latex') ?? '',
        renderHTML: (attributes) => ({ 'data-latex': attributes.latex }),
      },
    };
  },
  parseHTML: () => [{ tag: 'span[data-type="inline-math"]' }],
  renderHTML: ({ HTMLAttributes }) => [
    'span',
    mergeAttributes(HTMLAttributes, { 'data-type': 'inline-math' }),
  ],
});
