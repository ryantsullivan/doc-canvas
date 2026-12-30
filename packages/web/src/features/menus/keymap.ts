import { Extension } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';
import { pressesKeys } from '@canvas/design';
import { BLOCKS, isAvailable } from './blocks';
import { clearFormatting } from './commands';
import { setMenus } from './store';
import { focusBubble, hasTextSelection } from './bubble';
import { editLinkAtCursor } from './linkCard';

/**
 * The editor's keys for the menus: Mod-K opens the link field when text is selected or the cursor
 * is in a link, and the command menu otherwise.
 */
export const MenusKeymap = Extension.create({
  name: 'menusKeymap',
  addKeyboardShortcuts() {
    return {
      'Mod-k': () => {
        if (hasTextSelection(this.editor.state)) setMenus({ link: true });
        else if (editLinkAtCursor(this.editor)) return true;
        else setMenus({ commandMenu: true });
        return true;
      },
      'Mod-\\': () => clearFormatting(this.editor),
      'Alt-F10': () => focusBubble(),
    };
  },
});

/**
 * Undo and redo by their keys, before those that the live document binds: they also bring what they
 * changed into view, as the buttons do, or a person who has scrolled on takes back more than they see.
 */
export const StepsKeymap = Extension.create({
  name: 'stepsKeymap',
  priority: 1100,
  addKeyboardShortcuts() {
    const step = (kind: 'undo' | 'redo') => () => {
      // Handled either way: with nothing to redo, Shift-Mod-z would go on to the key without Shift, and undo.
      if (this.editor.commands[kind]()) this.editor.commands.scrollIntoView();
      return true;
    };
    return { 'Mod-z': step('undo'), 'Mod-y': step('redo'), 'Shift-Mod-z': step('redo') };
  },
});

/**
 * The key of every block, as the menus show it. They go by the letter, wherever a layout has it and
 * whatever Shift makes of it, and before the keys that Tiptap binds: `Mod-Shift-B` was bold there.
 */
export const BlocksKeymap = Extension.create({
  name: 'blocksKeymap',
  priority: 1100,
  addProseMirrorPlugins() {
    const { editor } = this;
    return [
      new Plugin({
        props: {
          handleKeyDown: (_view, event) => {
            if (event.isComposing) return false;
            const block = BLOCKS.find((b) => b.shortcut && pressesKeys(event, b.shortcut));
            if (!block) return false;
            // Its key does nothing else where the block does not fit.
            if (isAvailable(editor, block)) block.run(editor);
            return true;
          },
        },
      }),
    ];
  },
});
