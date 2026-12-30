import type { Editor } from '@tiptap/core';
import { yUndoPluginKey } from '@tiptap/y-tiptap';
import type { Command } from '../../lib/commands';
import { announce } from '../../lib/announce';
import { selectedNode } from './selected';

/** The narrowest an image can be made, in px. */
export const MIN_WIDTH = 40;

/** The sizes an image can have, as a part of the text's width. */
const SIZES: { id: string; label: string; part: number | null }[] = [
  { id: 'small', label: 'Small', part: 0.25 },
  { id: 'medium', label: 'Medium', part: 0.5 },
  { id: 'large', label: 'Large', part: 0.75 },
  { id: 'full', label: 'As wide as the text', part: 1 },
  { id: 'original', label: 'Original size', part: null },
];

/** How wide the page's text is, in px. */
function textWidth(editor: Editor): number {
  const { width, paddingLeft, paddingRight } = getComputedStyle(editor.view.dom);
  return Math.round(parseFloat(width) - parseFloat(paddingLeft) - parseFloat(paddingRight));
}

/** Gives the image at `pos` a width in px, or its own with null. */
export function setImageWidth(editor: Editor, pos: number, width: number | null): void {
  // One step for undo, however soon after another change.
  const undo = yUndoPluginKey.getState(editor.state)?.undoManager;
  undo?.stopCapturing();
  editor.commands.command(({ tr }) => {
    const node = tr.doc.nodeAt(pos);
    if (node?.type.name !== 'image' || node.attrs.width === width) return false;
    tr.setNodeMarkup(pos, undefined, { ...node.attrs, width });
    return true;
  });
  undo?.stopCapturing();
}

/** One command for each size, for the selected image. */
export const SIZE_COMMANDS: Command[] = SIZES.map(({ id, label, part }) => ({
  id: `image.size.${id}`,
  title: `Image size: ${label.toLowerCase()}`,
  group: 'Format',
  keywords: ['picture', 'width', 'resize', 'smaller', 'larger'],
  when: (e) => selectedNode(e, ['image']) !== null,
  run: (e) => {
    const image = selectedNode(e, ['image']);
    if (!image) return;
    setImageWidth(e, image.pos, part && Math.round(textWidth(e) * part));
    announce(`Image size: ${label.toLowerCase()}.`);
  },
}));

/** The sizes for a menu, with a tick at the one that the selected image has. */
export function sizeItems(editor: Editor): { id: string; label: string; checked: boolean }[] {
  const width = (selectedNode(editor, ['image'])?.node.attrs.width as number | null) ?? null;
  const full = textWidth(editor);
  return SIZES.map(({ id, label, part }) => ({
    id: `image.size.${id}`,
    label,
    checked: width === (part && Math.round(full * part)),
  }));
}
