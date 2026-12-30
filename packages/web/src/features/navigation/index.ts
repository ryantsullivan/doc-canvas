import type { AnyExtension } from '@tiptap/core';
import type { DocSession } from '../../lib/session';
import { BlockMoveKeys } from './blocks/blockOps';
import { Clipboard } from './clipboard/clipboardExtension';
import { FindReplace } from './find/findExtension';
import { DocLinks } from './links/docLinks';
import './navigation.css';

export { Outline } from './outline/Outline';
export { FindBar, findStore } from './find/FindBar';
export { Backlinks } from './links/Backlinks';
export { NavigationLayer } from './NavigationLayer';

/** Editor behaviour for outline, find, blocks, clipboard and doc links. Adds no schema. */
export function navigationExtensions(session: DocSession): AnyExtension[] {
  return [FindReplace, BlockMoveKeys, Clipboard, DocLinks.configure({ path: session.path })];
}
