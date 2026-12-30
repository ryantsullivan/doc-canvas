import { Extension, getSchema, type AnyExtension } from '@tiptap/core';
import Document from '@tiptap/extension-document';
import Paragraph from '@tiptap/extension-paragraph';
import Text from '@tiptap/extension-text';
import Heading from '@tiptap/extension-heading';
import Blockquote from '@tiptap/extension-blockquote';
import CodeBlock from '@tiptap/extension-code-block';
import HorizontalRule from '@tiptap/extension-horizontal-rule';
import HardBreak from '@tiptap/extension-hard-break';
import Bold from '@tiptap/extension-bold';
import Italic from '@tiptap/extension-italic';
import Strike from '@tiptap/extension-strike';
import Code from '@tiptap/extension-code';
import Link from '@tiptap/extension-link';
import Image from '@tiptap/extension-image';
import Highlight from '@tiptap/extension-highlight';
import { BulletList, OrderedList, ListItem, TaskList, TaskItem } from '@tiptap/extension-list';
import { Table, TableRow, TableHeader, TableCell } from '@tiptap/extension-table';
import { Details, DetailsSummary, DetailsContent } from '@tiptap/extension-details';
import type { Schema } from '@tiptap/pm/model';
import {
  BlockMath,
  Callout,
  Chart,
  CommentMark,
  Diagram,
  Embed,
  FootnoteDef,
  FootnoteRef,
  InlineMath,
  RawBlock,
  RawInline,
  SuggestionDelete,
  SuggestionInsert,
} from './nodes.js';
import { BlockIds } from './block-ids.js';

/** Lists remember whether they were tight or loose in the source so a round trip keeps blank lines. */
const spread = {
  spread: {
    default: false,
    rendered: false,
  },
};

/** Table cells remember the column alignment from the GFM delimiter row. */
const align = {
  align: {
    default: null,
    parseHTML: (el: HTMLElement) => el.style.textAlign || el.getAttribute('align') || null,
    renderHTML: (attrs: Record<string, unknown>) =>
      attrs.align ? { style: `text-align: ${String(attrs.align)}` } : {},
  },
};

/** Endings of files that are also those of websites. */
const FILES = /\.(?:bz|cab|cc|do|java|md|ml|mov|pl|ps|pub|py|rs|sh|so|st|tf|zip)$/i;

/**
 * Whether typed words that look like an address become a link: not `README.md`, which is a file, nor an
 * address in numbers or a name without an ending. With `https://` or `www.` in front they always do.
 */
export function isWebAddress(text: string): boolean {
  if (/^(?:[a-z][a-z0-9+.-]*:\/\/|www\.)/i.test(text)) return true;
  if (text.includes('@')) return /@[^@]*\.[^@]+$/.test(text);
  if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(text)) return true;
  const [host] = text.split(/[/?#:]/) as [string];
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || !host.includes('.')) return false;
  // `docs/plan.md` is not taken for an address, and `site.example/plan.md` is.
  return !FILES.test(host);
}

/**
 * The headless extension list. Every surface (browser editor, studio, tests) builds its schema from
 * this list, so the live Yjs document always means the same thing everywhere.
 */
export function coreExtensions(): AnyExtension[] {
  return [
    Document,
    Paragraph,
    Text,
    Heading.configure({ levels: [1, 2, 3, 4, 5, 6] }),
    Blockquote,
    CodeBlock,
    HorizontalRule,
    HardBreak,
    Bold,
    Italic,
    Strike,
    // Code may carry other marks, as `**`x`**` and [`x`](url) do in Markdown.
    Code.extend({ excludes: '' }),
    Highlight,
    Link.configure({
      openOnClick: false,
      autolink: true,
      linkOnPaste: true,
      shouldAutoLink: isWebAddress,
    }),
    Image.configure({ inline: false, allowBase64: false }),
    BulletList.extend({ addAttributes: () => ({ ...spread }) }),
    OrderedList.extend({
      addAttributes() {
        return { ...this.parent?.(), ...spread };
      },
    }),
    ListItem,
    TaskList.extend({
      addAttributes: () => ({
        ...spread,
        ordered: { default: false, rendered: false },
        start: { default: 1, rendered: false },
      }),
    }),
    TaskItem.extend({
      addAttributes() {
        // `plain` marks an item without a checkbox in a list that mixes both.
        return { ...this.parent?.(), plain: { default: false, rendered: false } };
      },
    }).configure({ nested: true }),
    Table.configure({ resizable: false }),
    TableRow,
    // GFM cells hold one line of inline content, so a cell holds paragraphs only.
    TableHeader.extend({
      content: 'paragraph+',
      addAttributes() {
        return { ...this.parent?.(), ...align };
      },
    }),
    TableCell.extend({
      content: 'paragraph+',
      addAttributes() {
        return { ...this.parent?.(), ...align };
      },
    }),
    Details.configure({ persist: true }),
    DetailsSummary,
    DetailsContent,
    BlockMath,
    InlineMath,
    Callout,
    FootnoteRef,
    FootnoteDef,
    Diagram,
    Chart,
    Embed,
    RawBlock,
    RawInline,
    SuggestionInsert,
    SuggestionDelete,
    CommentMark,
    BlockSuggestion,
    BlockIds,
  ];
}

/**
 * Blocks that cannot carry inline marks (code, rules, images, math, diagrams, charts, embeds, raw
 * Markdown) are tracked as proposed with a node attribute instead of a suggestion mark.
 */
export const BLOCK_SUGGESTION_TYPES = [
  'codeBlock',
  'horizontalRule',
  'image',
  'blockMath',
  'diagram',
  'chart',
  'embed',
  'rawBlock',
] as const;

const BlockSuggestion = Extension.create({
  name: 'blockSuggestion',
  addGlobalAttributes: () => [
    {
      types: [...BLOCK_SUGGESTION_TYPES],
      attributes: {
        suggestion: {
          default: null,
          parseHTML: () => null,
          renderHTML: (attrs: Record<string, unknown>) => {
            const s = attrs.suggestion as { id: string; kind: string } | null;
            return s ? { 'data-suggestion-id': s.id, 'data-suggestion-kind': s.kind } : {};
          },
        },
      },
    },
  ],
});

let cached: Schema | undefined;

/** The ProseMirror schema for a doc-canvas document. */
export function docSchema(): Schema {
  cached ??= getSchema(coreExtensions());
  return cached;
}
