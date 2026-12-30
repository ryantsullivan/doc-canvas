import {
  Extension,
  InputRule,
  markInputRule,
  markPasteRule,
  type AnyExtension,
  type Mark,
} from '@tiptap/core';
import { coreExtensions } from '@doc-canvas/core';
import { normalizeHref } from './links';

/** The signs that make each mark as they are typed. */
const SIGNS: Record<string, string[]> = {
  bold: ['**', '__'],
  italic: ['*', '_'],
  strike: ['~~'],
  highlight: ['=='],
};

/**
 * Words between two signs, with no space just inside them, as Markdown has it. Tiptap's own rules take
 * such a space, and so `5 * 3 * 2` lost its stars.
 */
export function between(signs: string, flags = ''): RegExp {
  const sign = signs[0]!.replace(/[*]/, '\\$&');
  const both = signs.replace(/[*]/g, '\\$&');
  return new RegExp(
    `(?:^|\\s)(${both}(?!\\s)([^${sign}]*[^${sign}\\s])${both})${flags ? `(?!${sign})` : '$'}`,
    flags,
  );
}

/** A typed `[words](address)`. One after `!` is an image, and one after a backslash is meant as typed. */
export const TYPED_LINK = /(?<![!\\])\[([^[\]]+)\]\(([^()\s]+)\)$/;

/** Makes a link of its Markdown as the last bracket is typed. */
export const TypedLinks = Extension.create({
  name: 'dcTypedLinks',
  addInputRules() {
    return [
      new InputRule({
        find: TYPED_LINK,
        handler: ({ state, range, match }) => {
          const href = normalizeHref(match[2]!);
          const type = state.schema.marks.link;
          if (!href || !type) return null;
          const { tr } = state;
          const open = range.from + 1;
          const close = open + match[1]!.length;
          // Around the words, so that bold and the like on them stay.
          tr.delete(close, range.to).delete(range.from, open);
          tr.addMark(range.from, close - 1, type.create({ href })).removeStoredMark(type);
          return undefined;
        },
      }),
    ];
  },
});

/** Core's marks, which are made by typing or pasting their signs around words. */
export function typedMarks(): AnyExtension[] {
  return coreExtensions()
    .filter((extension) => extension.name in SIGNS)
    .map((mark) =>
      (mark as Mark).extend({
        addInputRules() {
          return SIGNS[this.name]!.map((signs) =>
            markInputRule({ find: between(signs), type: this.type }),
          );
        },
        addPasteRules() {
          return SIGNS[this.name]!.map((signs) =>
            markPasteRule({ find: between(signs, 'g'), type: this.type }),
          );
        },
      }),
    );
}
