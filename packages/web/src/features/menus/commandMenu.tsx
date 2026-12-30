import { useEffect, useMemo, useRef } from 'react';
import { useCurrentEditor } from '@tiptap/react';
import type { Editor } from '@tiptap/core';
import {
  CommandMenu as CommandMenuView,
  ShortcutSheet,
  pressesKeys,
  projectFiles,
  typesIn,
  type Command as MenuCommand,
} from '@canvas/design';
import { placeCursor } from '../../lib/cursorPlace';
import { getCommands, runCommand, useCommands, type Command } from '../../lib/commands';
import { COMMAND_MENU_KEY, GLOBAL_KEYS } from './commands';
import { DELEGATED_IDS } from './blocks';
import { commandIcon } from './icons';
import { getMenus, setMenus, useMenus } from './store';

const GROUP_ORDER = ['Format', 'Blocks', 'Insert', 'Edit', 'Review', 'AI', 'Navigate', 'View'];

function groupRank(g: string): number {
  const i = GROUP_ORDER.indexOf(g);
  return i < 0 ? GROUP_ORDER.length : i;
}

/** The registry as the shared menus take it: group by group, what can be done now first. */
export function menuCommands(
  editor: Editor,
  list: readonly Command[],
  run: (id: string) => void = (id) => runCommand(id, editor),
): MenuCommand[] {
  return list
    .map((c) => ({
      id: c.id,
      title: c.title,
      group: c.group,
      icon: commandIcon(c.id),
      keys: c.shortcut ?? '',
      keywords: c.keywords,
      enabled: !c.when || c.when(editor),
      run: () => run(c.id),
    }))
    .sort(
      (a, b) => groupRank(a.group) - groupRank(b.group) || Number(b.enabled) - Number(a.enabled),
    );
}

/** Without the commands behind a block that is in the list itself. */
const listed = (all: readonly Command[]) => all.filter((c) => !DELEGATED_IDS.has(c.id));

/**
 * The command menu (Mod-K with nothing selected, or Mod-Shift-P anywhere): every registered command,
 * found by typing part of its name. What cannot be done now is dimmed.
 */
export function CommandMenu() {
  const { editor } = useCurrentEditor();
  const { commandMenu } = useMenus();
  const all = useCommands();

  // Keys for commands that live outside the editor; they work wherever focus is.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !editor) return;
      if (pressesKeys(e, 'Mod-K') || pressesKeys(e, COMMAND_MENU_KEY)) {
        e.preventDefault();
        setMenus({ commandMenu: !getMenus().commandMenu });
        return;
      }
      const c = getCommands().find(
        (x) => GLOBAL_KEYS.includes(x.id) && x.shortcut && pressesKeys(e, x.shortcut),
      );
      if (!c) return;
      // Without Mod the key may be one the person types in a field, and a field undoes its own typing.
      const inPage = e.target instanceof Node && editor.view.dom.contains(e.target);
      const inField = !c.shortcut!.startsWith('Mod') || c.id.startsWith('edit.');
      if (inField && typesIn(e.target) && !inPage) return;
      e.preventDefault();
      runCommand(c.id, editor);
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [editor]);

  // As they were when it opened; they stay in place while the menu goes.
  const shown = useRef<MenuCommand[]>([]);
  const commands = useMemo(() => {
    if (!editor || !commandMenu) return shown.current;
    return (shown.current = menuCommands(
      editor,
      listed(all).filter(
        // The kinds of callout are of no use away from one, and there are five.
        (c) => c.id !== 'view.commandMenu' && (!c.id.startsWith('callout.') || c.when?.(editor)),
      ),
      (id) => runInPage(editor, id),
    ));
  }, [all, editor, commandMenu]);

  return (
    <CommandMenuView
      commands={commands}
      open={commandMenu}
      onOpenChange={(open) => setMenus({ commandMenu: open })}
      files={projectFiles}
    />
  );
}

/** Groups, and single commands of others, that have nothing to do with where the cursor is. */
const AWAY_FROM_CURSOR = new Set([
  'View',
  'Export',
  'Navigate',
  'review.suggesting',
  'review.open',
  'claude.undo',
]);

/** What adds to the page at the cursor, beside the Insert commands. */
const AT_CURSOR = new Set(['claude.diagram', 'claude.chart', 'claude.askHere']);

/** Runs a command chosen away from the page, as in a menu, with the page in focus. */
export function runInPage(editor: Editor, id: string) {
  if (editor.isDestroyed) return;
  // At once: Tiptap's own focus command waits a frame, and would take it back from what the command opens.
  editor.view.focus();
  const group = getCommands().find((c) => c.id === id)?.group ?? '';
  if (group === 'Insert' || AT_CURSOR.has(id)) placeCursor(editor);
  // A theme or a panel leaves the page where it is. What acts at the cursor, or opens a field there,
  // brings it into view.
  if (!AWAY_FROM_CURSOR.has(group) && !AWAY_FROM_CURSOR.has(id)) editor.commands.scrollIntoView();
  const before = editor.state;
  runCommand(id, editor);
  if (editor.isDestroyed) return;
  const { doc, selection } = editor.state;
  if (doc !== before.doc || !selection.eq(before.selection)) editor.commands.scrollIntoView();
}

/** Every key in the canvas, from the registry, plus the Markdown that works as you type. */
export function ShortcutsDialog() {
  const { editor } = useCurrentEditor();
  const { shortcuts } = useMenus();
  const all = useCommands();
  const commands = useMemo(() => (editor ? menuCommands(editor, listed(all)) : []), [all, editor]);
  return (
    <ShortcutSheet
      commands={commands}
      more={[['On the page', PAGE_KEYS]]}
      typed={[['Markdown as you type', MARKDOWN_SHORTCUTS]]}
      open={shortcuts}
      onOpenChange={(open) => setMenus({ shortcuts: open })}
    />
  );
}

/** Keys that are no commands: what they do depends on where they are pressed. */
const PAGE_KEYS: [string, string][] = [
  ['Menu for what is at the cursor', 'Shift-F10'],
  ['Indent a list item', 'Tab'],
  ['Move a list item back out', 'Shift-Tab'],
  ['Post a comment or a reply', 'Mod-Enter'],
  ['Close what is open', 'Escape'],
];

export const MARKDOWN_SHORTCUTS: [string, string][] = [
  ['Heading 1 to 6', '# to ######'],
  ['Bulleted list', '- or *'],
  ['Numbered list', '1.'],
  ['Task list', '[ ]'],
  ['Quote', '>'],
  ['Code block', '```'],
  ['Divider', '---'],
  ['Bold', '**text**'],
  ['Italic', '*text*'],
  ['Strikethrough', '~~text~~'],
  ['Inline code', '`text`'],
  ['Highlight', '==text=='],
  ['Block menu', '/'],
];
