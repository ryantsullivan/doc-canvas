import { useEffect } from 'react';
import type { Editor } from '@tiptap/core';
import { registerCommands, type Command } from '../../lib/commands';
import { setTheme } from '@canvas/design';
import { announce } from '../../lib/announce';
import { BLOCKS, isAvailable } from './blocks';
import { hasTextSelection } from './bubble';
import { setMenus } from './store';

/** Opens the command menu also where Mod-K makes a link of the selected words. */
export const COMMAND_MENU_KEY = 'Mod-Shift-P';

function mark(
  id: string,
  title: string,
  shortcut: string,
  keywords: string[],
  toggle: (e: Editor) => void,
): Command {
  return { id, title, group: 'Format', shortcut, keywords, run: toggle };
}

/** Takes the look off the selected words. Comments and open suggestions on them stay. */
export function clearFormatting(editor: Editor): boolean {
  return editor
    .chain()
    .focus()
    .command(({ tr, state }) => {
      const looks = Object.values(state.schema.marks).filter(
        ({ name }) => name !== 'comment' && !name.startsWith('suggestion'),
      );
      for (const { $from, $to } of tr.selection.ranges)
        for (const type of looks) tr.removeMark($from.pos, $to.pos, type);
      return true;
    })
    .run();
}

/** The formatting, block, edit and view commands; the menus feature owns them. */
export function coreCommands(): Command[] {
  return [
    mark('format.bold', 'Bold', 'Mod-B', ['strong', 'weight'], (e) =>
      e.chain().focus().toggleBold().run(),
    ),
    mark('format.italic', 'Italic', 'Mod-I', ['emphasis', 'slant'], (e) =>
      e.chain().focus().toggleItalic().run(),
    ),
    mark(
      'format.strike',
      'Strikethrough',
      'Mod-Shift-S',
      ['strikeout', 'strike out', 'cross out'],
      (e) => e.chain().focus().toggleStrike().run(),
    ),
    mark('format.code', 'Inline code', 'Mod-E', ['monospace', 'code'], (e) =>
      e.chain().focus().toggleCode().run(),
    ),
    mark('format.highlight', 'Highlight', 'Mod-Shift-H', ['mark', 'marker'], (e) =>
      e.chain().focus().toggleHighlight().run(),
    ),
    {
      id: 'format.link',
      title: 'Link',
      group: 'Format',
      shortcut: 'Mod-K',
      keywords: ['url', 'href', 'hyperlink', 'anchor'],
      when: (e) => hasTextSelection(e.state),
      run: (e) => {
        e.commands.focus();
        setMenus({ link: true });
      },
    },
    {
      id: 'format.clear',
      title: 'Clear formatting',
      group: 'Format',
      shortcut: 'Mod-\\',
      keywords: ['remove', 'plain', 'reset'],
      run: clearFormatting,
    },
    ...BLOCKS.map((b): Command => ({
      id: b.id,
      title: b.section === 'Callouts' ? `${b.title} callout` : b.title,
      group: b.section === 'Insert' ? 'Insert' : 'Blocks',
      shortcut: b.shortcut,
      keywords: b.keywords,
      when: (e) => isAvailable(e, b),
      run: (e) => b.run(e),
    })),
    {
      id: 'edit.undo',
      title: 'Undo',
      group: 'Edit',
      shortcut: 'Mod-Z',
      keywords: ['back', 'revert'],
      when: (e) => e.can().undo(),
      run: (e) => e.chain().focus().undo().run(),
    },
    {
      id: 'edit.redo',
      title: 'Redo',
      group: 'Edit',
      shortcut: 'Mod-Shift-Z',
      keywords: ['again', 'forward'],
      when: (e) => e.can().redo(),
      run: (e) => e.chain().focus().redo().run(),
    },
    ...(
      [
        ['light', 'Light', 'Mod-Alt-Shift-L', ['day', 'bright']],
        ['dark', 'Dark', 'Mod-Alt-Shift-D', ['night']],
        ['system', 'Follow the system', 'Mod-Alt-Shift-A', ['automatic']],
      ] as const
    ).map(([choice, title, shortcut, keywords]): Command => ({
      id: `view.theme.${choice}`,
      title: `Theme: ${title}`,
      group: 'View',
      shortcut,
      keywords: ['theme', 'appearance', 'colour', 'color', 'mode', ...keywords],
      run: () => {
        setTheme(choice);
        announce(choice === 'system' ? 'Theme follows the system.' : `${title} theme.`);
      },
    })),
    {
      id: 'view.shortcuts',
      title: 'Keyboard shortcuts',
      group: 'View',
      shortcut: 'Mod-/',
      keywords: ['keys', 'help', 'hotkeys', 'bindings'],
      run: () => setMenus({ shortcuts: true, commandMenu: false }),
    },
    {
      id: 'view.commandMenu',
      title: 'Command menu',
      group: 'View',
      shortcut: 'Mod-K',
      keywords: ['palette', 'actions', 'search'],
      run: () => setMenus({ commandMenu: true }),
    },
  ];
}

/** Registers the menus' commands for as long as the canvas is open. */
export function useCoreCommands(): void {
  useEffect(() => registerCommands(coreCommands()), []);
}

/** Commands bound outside the editor, so their keys work wherever focus is. */
export const GLOBAL_KEYS = [
  'edit.undo',
  'edit.redo',
  'view.theme.light',
  'view.theme.dark',
  'view.theme.system',
  'view.shortcuts',
  'claude.undo',
  'review.open',
];
