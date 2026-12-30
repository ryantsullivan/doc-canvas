import type { Editor } from '@tiptap/core';
import { NodeSelection } from '@tiptap/pm/state';
import {
  Check,
  ClipboardPaste,
  ClipboardType,
  Copy,
  Eye,
  ExternalLink,
  Link,
  GripVertical,
  MessageSquare,
  MoveHorizontal,
  PencilLine,
  Pilcrow,
  Plus,
  Scissors,
  Sparkles,
  TextAlignCenter,
  Type,
  Unlink,
  Trash2,
  X,
} from '@canvas/design/icons';
import { getCommands, runCommand } from '../../lib/commands';
import { announce } from '../../lib/announce';
import { notify } from '../../lib/notice';
import type { ContextMenuSpec, MenuEntry } from '../../lib/contextMenu';
import type { DocSession } from '../../lib/session';
import { sizeItems } from '../blocks/imageSize';
import { selectedNode } from '../blocks/selected';
import { columnAlign, inTable, setColumnAlign } from '../blocks/table';
import { blockName, commentsAt, isWordless } from '../comments/marks';
import { diagramPositions, startPartThread } from '../comments/parts';
import { commentsUi } from '../comments/store';
import { setStatus, threadsMap } from '../comments/threads';
import { commandIcon, picture } from '../menus/icons';
import { blockById, currentBlock, turnInto, TURN_INTO } from '../menus/blocks';
import { hasWords } from '../menus/bubble';
import { editLinkAtCursor } from '../menus/linkCard';
import { changeLink } from '../menus/links';
import { canOpenLink, openLink } from '../navigation/links/openLink';
import { acceptOne, rejectOne, suggestionAtCursor } from '../suggestions/actions';
import { SHORTCUTS } from '../suggestions/extension';
import { cutOrCopy, paste, pasteBlocked } from './clipboard';
import { commentableBlock } from './place';

/** Where the menu was opened: under the pointer, or at the cursor from the keyboard. */
export interface Place {
  target: Element | null;
  /** The position in the document, if the pointer was on one. */
  pos: number | null;
  keyboard: boolean;
}

/**
 * What a right-click in the page offers, in the order every canvas has: the clipboard, then what is
 * special to the suggestion, comment, link or diagram part under it, formatting and the table, then
 * comments and Claude, and last the block and what deletes. The selection has already moved there.
 */
export function pageMenu(editor: Editor, session: DocSession, place: Place): ContextMenuSpec {
  const cells = inTable(editor);
  return {
    label: 'Page actions',
    sections: [
      editor.state.selection.empty ? steps(editor) : [],
      clipboard(editor),
      suggestion(editor, place),
      thread(editor, session, place),
      link(editor, session.path),
      diagramPart(editor, session, place.target),
      [...commands(editor, HERE), ...imageSize(editor)],
      text(editor),
      cells ? table(editor) : [],
      discuss(editor),
      [
        { label: 'Block', icon: picture(GripVertical), items: commands(editor, BLOCK) },
        ...(cells
          ? [
              {
                label: 'Delete from table',
                icon: picture(Trash2),
                items: commands(editor, DELETE_TABLE),
              },
            ]
          : []),
      ],
    ],
    note: pasteBlocked()
      ? 'This browser does not let a menu paste. Use the paste keys.'
      : 'For spelling, hold Shift and right-click.',
    restoreFocus: () => editor.view.focus(),
  };
}

/** What a right-click offers anywhere that has no menu of its own. What changes the page is left out while it is hidden. */
export function shellMenu(editor: Editor, pageHidden: boolean): ContextMenuSpec {
  return {
    label: 'This page',
    sections: [
      pageHidden ? [] : steps(editor),
      commands(editor, ['workspace.new']),
      pageHidden ? [] : discussOrDimmed(editor),
      commands(editor, ['view.commandMenu', 'view.shortcuts']),
    ],
    restoreFocus: () => editor.view.focus(),
  };
}

/** Comment and Ask Claude, dimmed while the cursor is on nothing that they could be about. */
function discussOrDimmed(editor: Editor): MenuEntry[] {
  const entries = discuss(editor, false);
  if (entries.length) return entries;
  return [
    { label: 'Comment', icon: picture(MessageSquare), disabled: true, run: () => {} },
    { label: 'Ask AI', icon: picture(Sparkles), disabled: true, run: () => {} },
  ];
}

/** Undo and redo, dimmed when there is nothing to step to. */
const steps = (editor: Editor): MenuEntry[] =>
  ['edit.undo', 'edit.redo'].flatMap((id) => {
    const c = getCommands().find((x) => x.id === id);
    if (!c) return [];
    return [
      {
        label: c.title,
        icon: commandIcon(id),
        shortcut: c.shortcut,
        disabled: !!c.when && !c.when(editor),
        run: () => runCommand(id, editor),
      },
    ];
  });

/** Commands for the thing at the cursor. Each is listed only where it applies. */
const HERE = [
  'math.edit',
  'image.alt',
  'image.replace',
  'chart.edit',
  'diagram.rows',
  'diagram.labels',
  'list.toggleTask',
  'toggle.open',
  'footnote.jump',
];
const BLOCK = ['block.duplicate', 'block.moveUp', 'block.moveDown', 'block.delete'];
const DELETE_TABLE = ['table.deleteRow', 'table.deleteColumn', 'table.deleteTable'];
const FORMAT = [
  ['bold', 'format.bold'],
  ['italic', 'format.italic'],
  ['strike', 'format.strike'],
  ['code', 'format.code'],
  ['highlight', 'format.highlight'],
] as const;

/** Entries for registered commands, with the names and keys the command menu shows. */
function commands(editor: Editor, ids: readonly string[]): MenuEntry[] {
  return ids.flatMap((id) => {
    const c = getCommands().find((x) => x.id === id);
    if (!c || (c.when && !c.when(editor))) return [];
    return [
      {
        label: c.title,
        icon: commandIcon(id),
        shortcut: c.shortcut,
        run: () => runCommand(id, editor),
      },
    ];
  });
}

/** The sizes of the selected image. */
function imageSize(editor: Editor): MenuEntry[] {
  if (!selectedNode(editor, ['image'])) return [];
  return [
    {
      label: 'Image size',
      icon: picture(MoveHorizontal),
      items: sizeItems(editor).map(({ id, ...item }) => ({
        ...item,
        run: () => runCommand(id, editor),
      })),
    },
  ];
}

function suggestion(editor: Editor, { target, keyboard }: Place): MenuEntry[] {
  const id = keyboard
    ? suggestionAtCursor(editor)?.id
    : target?.closest('[data-suggestion-id]')?.getAttribute('data-suggestion-id');
  if (!id) return [];
  return [
    {
      label: 'Accept this suggestion',
      icon: picture(Check),
      shortcut: SHORTCUTS.accept,
      run: () => acceptOne(editor, id),
    },
    {
      label: 'Reject this suggestion',
      icon: picture(X),
      shortcut: SHORTCUTS.reject,
      run: () => rejectOne(editor, id),
    },
  ];
}

/** The open comment thread on the text there. */
function thread(editor: Editor, session: DocSession, { pos }: Place): MenuEntry[] {
  if (pos === null) return [];
  const threads = threadsMap(session.ydoc);
  const id = commentsAt(editor.state.doc, pos).findLast((t) => {
    const found = threads.get(t);
    return found?.status === 'open' && !!found.comments[0]?.body;
  });
  if (!id) return [];
  const store = commentsUi(editor);
  return [
    {
      label: 'Show the comment',
      icon: picture(Eye),
      run: () => store.set({ active: id, panelOpen: true }),
    },
    {
      label: 'Resolve the comment',
      icon: picture(Check),
      run: () => {
        setStatus(session.ydoc, id, 'resolved');
        if (store.get().active === id) store.set({ active: null });
        announce('Thread resolved.');
      },
    },
  ];
}

function link(editor: Editor, from: string): MenuEntry[] {
  if (!editor.isActive('link')) return [];
  const href = String(editor.getAttributes('link').href ?? '');
  if (!href) return [];
  const opens = canOpenLink(from, href);
  return [
    ...(opens
      ? [
          {
            label: 'Open link',
            icon: picture(ExternalLink),
            run: () => void openLink(from, href),
          },
        ]
      : []),
    { label: 'Link', icon: picture(Link), items: linkChanges(editor, href) },
  ];
}

function linkChanges(editor: Editor, href: string): MenuEntry[] {
  return [
    {
      label: 'Copy link',
      icon: picture(Copy),
      run: () =>
        void navigator.clipboard.writeText(href).then(
          () => notify('Link copied.'),
          () => notify('The link could not be copied.'),
        ),
    },
    {
      label: 'Edit link',
      icon: picture(PencilLine),
      shortcut: 'Mod-K',
      run: () => {
        if (!editLinkAtCursor(editor)) runCommand('format.link', editor);
      },
    },
    {
      label: 'Remove link',
      icon: picture(Unlink),
      run: () => {
        changeLink(editor, null);
        announce('Link removed.');
      },
    },
  ];
}

/** A named part of a diagram: its label, and comments on that part alone. */
function diagramPart(editor: Editor, session: DocSession, target: Element | null): MenuEntry[] {
  const part = target?.closest('[data-anchor]');
  const diagram = part?.closest('[data-diagram-id]')?.getAttribute('data-diagram-id');
  const name = part?.getAttribute('data-anchor');
  if (!part || !name) return [];
  const label = target?.closest('text[data-label]') ?? part.querySelector('text[data-label]');
  const words = part.querySelector('text[data-label]')?.textContent?.trim();
  const start = (kind: 'comment' | 'claude') => () => {
    const at = diagram && diagramPositions(editor.state.doc).get(diagram);
    if (!at) return;
    startPartThread(
      editor,
      session.ydoc,
      commentsUi(editor),
      at.from,
      { diagram, name, ...(words ? { text: words } : {}) },
      kind,
    );
  };
  const entries: MenuEntry[] = [];
  // A click on a label is how the drawing opens it for editing.
  if (label)
    entries.push({
      label: 'Edit label',
      icon: picture(PencilLine),
      run: () => void label.dispatchEvent(new MouseEvent('click', { bubbles: true })),
    });
  if (diagram)
    entries.push(
      {
        label: 'Comment on this part',
        icon: picture(MessageSquare),
        run: start('comment'),
      },
      {
        label: 'Ask AI about this part',
        icon: picture(Sparkles),
        run: start('claude'),
      },
    );
  return entries;
}

function clipboard(editor: Editor): MenuEntry[] {
  const { empty, $from } = editor.state.selection;
  const code = empty && $from.parent.type.name === 'codeBlock' ? $from.parent.textContent : '';
  const disabled = pasteBlocked();
  // With nothing selected there is nothing to cut or copy.
  return [
    ...(empty
      ? []
      : [
          {
            label: 'Cut',
            icon: picture(Scissors),
            shortcut: 'Mod-X',
            run: () => cutOrCopy(editor, 'cut'),
          },
          {
            label: 'Copy',
            icon: picture(Copy),
            shortcut: 'Mod-C',
            run: () => cutOrCopy(editor, 'copy'),
          },
          ...commands(editor, ['clipboard.copyMarkdown']),
        ]),
    ...(code
      ? [
          {
            label: 'Copy all the code',
            icon: picture(Copy),
            run: () =>
              void navigator.clipboard.writeText(code).then(
                () => notify('Code copied.'),
                () => notify('The code could not be copied.'),
              ),
          },
        ]
      : []),
    {
      label: 'Paste',
      icon: picture(ClipboardPaste),
      shortcut: 'Mod-V',
      disabled,
      run: () => void paste(editor, false),
    },
    {
      label: 'Paste as plain text',
      icon: picture(ClipboardType),
      shortcut: 'Mod-Shift-V',
      disabled,
      run: () => void paste(editor, true),
    },
  ];
}

/**
 * Comment and Ask Claude: on the selected text, or else on the whole paragraph at the cursor, which is
 * named unless the menu opened away from it.
 */
function discuss(editor: Editor, named = true): MenuEntry[] {
  const { state } = editor;
  const find = (id: string) => getCommands().find((c) => c.id === id);
  const comment = find('comment.add');
  const ask = find('claude.ask');
  if (!comment || !ask) return [];
  const icons = [commandIcon(comment.id), commandIcon(ask.id)];
  if (state.selection instanceof NodeSelection && isWordless(state.selection.node)) {
    const name = blockName(state.selection.node);
    return [
      {
        label: `Comment on this ${name}`,
        icon: icons[0],
        shortcut: comment.shortcut,
        run: () => comment.run(editor),
      },
      {
        label: `Ask AI about this ${name}`,
        icon: icons[1],
        shortcut: ask.shortcut,
        run: () => ask.run(editor),
      },
    ];
  }
  if (hasWords(state)) {
    return [
      {
        label: 'Comment',
        icon: icons[0],
        shortcut: comment.shortcut,
        run: () => comment.run(editor),
      },
      { label: 'Ask AI', icon: icons[1], shortcut: ask.shortcut, run: () => ask.run(editor) },
    ];
  }
  const block = commentableBlock(state);
  if (!block) return [];
  const onBlock = (run: (e: Editor) => void) => () => {
    // Someone may have typed in it while the menu was open.
    const now = commentableBlock(editor.state);
    if (!now) return;
    editor.commands.setTextSelection({ from: now.from, to: now.to });
    run(editor);
  };
  return [
    {
      label: named ? `Comment on this ${block.noun}` : 'Comment',
      icon: icons[0],
      run: onBlock(comment.run),
    },
    {
      label: named ? `Ask AI about this ${block.noun}` : 'Ask AI',
      icon: icons[1],
      run: onBlock(ask.run),
    },
  ];
}

function text(editor: Editor): MenuEntry[] {
  const { selection } = editor.state;
  if (selection instanceof NodeSelection || selection.$from.parent.type.spec.code) return [];
  const entries: MenuEntry[] = [];
  if (hasWords(editor.state)) {
    entries.push({
      label: 'Format',
      icon: picture(Type),
      items: [
        ...FORMAT.flatMap(([mark, id]) =>
          commands(editor, [id]).map((c) => ({ ...c, checked: editor.isActive(mark) })),
        ),
        ...commands(editor, ['format.clear']),
      ],
    });
    if (!editor.isActive('link')) entries.push(...commands(editor, ['format.link']));
  }
  // Turning a cell's text into another block would take it out of its table.
  if (!inTable(editor)) {
    const now = currentBlock(editor);
    entries.push({
      label: 'Turn into',
      icon: picture(Pilcrow),
      items: TURN_INTO.map((id) => {
        const b = blockById(id)!;
        return {
          label: b.title,
          shortcut: b.shortcut,
          checked: id === now,
          run: () => {
            turnInto(editor, id);
            announce(`Turned into ${b.title.toLowerCase()}.`);
          },
        };
      }),
    });
  }
  return entries;
}

function table(editor: Editor): MenuEntry[] {
  const align = columnAlign(editor.state);
  return [
    {
      label: 'Insert row or column',
      icon: picture(Plus),
      items: commands(editor, [
        'table.addRowBefore',
        'table.addRowAfter',
        'table.addColumnBefore',
        'table.addColumnAfter',
      ]),
    },
    {
      label: 'Move row or column',
      icon: picture(GripVertical),
      items: commands(editor, [
        'table.moveRowUp',
        'table.moveRowDown',
        'table.moveColumnLeft',
        'table.moveColumnRight',
      ]),
    },
    {
      label: 'Align column',
      icon: picture(TextAlignCenter),
      items: (
        [
          ['left', 'Left'],
          ['center', 'Center'],
          ['right', 'Right'],
        ] as const
      ).map(([value, label]) => ({
        label,
        checked: align === value,
        run: () => void setColumnAlign(editor, value),
      })),
    },
  ];
}
