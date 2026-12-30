import type { AnyExtension } from '@tiptap/core';
import { BubbleToolbar } from './bubble';
import { CommandMenu, ShortcutsDialog } from './commandMenu';
import { useCoreCommands } from './commands';
import { BlocksKeymap, MenusKeymap, StepsKeymap } from './keymap';
import { FactCard } from '../facts';
import { LinkCard } from './linkCard';
import { SlashMenu } from './slash';
import { TypedLinks, typedMarks } from './typedMarks';
import './menus.css';

export { menuCommands, runInPage } from './commandMenu';
export { commandIcon, picture } from './icons';

/** The menus' editor extensions: marks by typing, the slash menu, and the keys for blocks and the link field. */
export function menusExtensions(): AnyExtension[] {
  return [...typedMarks(), TypedLinks, SlashMenu, MenusKeymap, StepsKeymap, BlocksKeymap];
}

/** The menus' UI: the bubble toolbar, the command menu and the shortcuts dialog. */
export function Menus() {
  useCoreCommands();
  return (
    <>
      <BubbleToolbar />
      <LinkCard />
      <FactCard />
      <CommandMenu />
      <ShortcutsDialog />
    </>
  );
}
