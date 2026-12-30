import { WIDE } from '../../lib/useMediaQuery';
import { useEffect, useRef } from 'react';
import { useCurrentEditor, useEditorState } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import type { Editor } from '@tiptap/core';
import type { EditorState } from '@tiptap/pm/state';
import { AllSelection, TextSelection, type Selection } from '@tiptap/pm/state';
import { CellSelection } from '@tiptap/pm/tables';
import { DropdownMenu } from 'radix-ui';
import {
  Bold,
  Check,
  ChevronDown,
  Code,
  MoreHorizontal,
  Highlighter,
  Italic,
  Link,
  MessageSquare,
  Sparkles,
  Strikethrough,
} from '@canvas/design/icons';
import { Kbd, MenuItem, Toolbar, ToolbarButton, ToolbarSeparator, Tooltip } from '@canvas/design';
import { runCommand, useCommands } from '../../lib/commands';
import { announce } from '../../lib/announce';
import { inTable } from '../blocks/table';
import { blockById, currentBlock, turnInto, TURN_INTO } from './blocks';
import { commandIcon } from './icons';
import { LinkEditor } from './linkEditor';
import { rovingKeys } from './rovingKeys';
import { getMenus, setMenus, useMenus } from './store';

export const BUBBLE_KEY = 'dcBubble';

/** Whether words are selected that can be formatted: not only code, and not a picture or a rule. */
export function hasTextSelection(state: EditorState): boolean {
  const { selection } = state;
  const { from, to } = selection;
  if (selection.empty) return false;
  if (!(selection instanceof TextSelection || selection instanceof AllSelection)) return false;
  if (!state.doc.textBetween(from, to, ' ').trim()) return false;
  let text = false;
  state.doc.nodesBetween(from, to, (node) => {
    if (node.isTextblock && !node.type.spec.code) text = true;
    return !text;
  });
  const atCode = selection.$from.parent.type.spec.code || selection.$to.parent.type.spec.code;
  return text && !atCode;
}

/** Whether several cells of a table are selected, with words in them. */
export const hasCellsWithWords = ({ selection, doc }: EditorState): boolean =>
  selection instanceof CellSelection &&
  selection.ranges.some(({ $from, $to }) => doc.textBetween($from.pos, $to.pos, ' ').trim());

/** Whether there are words selected, in the text or as cells. */
export const hasWords = (state: EditorState): boolean =>
  hasTextSelection(state) || hasCellsWithWords(state);

/**
 * Words the page selected by itself, to be typed over, or that a comment was just written on: a toolbar on
 * them would only be in the way.
 */
let selectedForTyping: Selection | null = null;

export const hideToolbarOn = (selection: Selection): void => void (selectedForTyping = selection);

/** Shown for a non-empty text selection outside code, while the page or the toolbar has focus. */
export function shouldShowBubble({
  editor,
  state,
  element,
}: {
  editor: Editor;
  state: EditorState;
  element: HTMLElement;
}): boolean {
  if (!editor.isEditable) return false;
  if (selectedForTyping?.eq(state.selection)) return false;
  selectedForTyping = null;
  const inMenu = element.contains(document.activeElement);
  if (!editor.view.hasFocus() && !inMenu) return false;
  return hasWords(state);
}

/** The height of the bar at the bottom of the window, which lies over the page. */
const STATUS_BAR = 32;

const topBarHeight = (): number =>
  document.querySelector('.dc-topbar')?.getBoundingClientRect().bottom ?? 0;

/** How much of the window the comments panel covers where it lies over the page. */
function panelWidth(): number {
  const panel = document.querySelector('.dc-side-panel[data-mode="panel"]:not([hidden])');
  return panel ? document.documentElement.clientWidth - panel.getBoundingClientRect().left : 0;
}

/** Asks the bubble to measure itself again after its contents change size. */
function reposition(editor: Editor) {
  if (!editor.isDestroyed)
    editor.view.dispatch(editor.state.tr.setMeta(BUBBLE_KEY, 'updatePosition'));
}

/**
 * The bubble toolbar over a text selection: turn the block into another, format, link, and the
 * Comment and Ask Claude actions when those features are present.
 */
export function BubbleToolbar() {
  const { editor } = useCurrentEditor();
  const { link } = useMenus();
  const cells = useEditorState({
    editor,
    selector: (s) => s.editor && hasCellsWithWords(s.editor.state),
  });
  useEffect(() => {
    if (editor) requestAnimationFrame(() => reposition(editor));
  }, [editor, link, cells]);
  if (!editor) return null;
  return (
    <BubbleMenu
      editor={editor}
      pluginKey={BUBBLE_KEY}
      shouldShow={shouldShowBubble}
      className="dc-bubble"
      options={{
        // The table has its own toolbar above it.
        placement: cells ? 'bottom' : 'top',
        offset: 8,
        // The top bar covers what is under it.
        flip: () => ({ padding: { top: topBarHeight() + 4, bottom: STATUS_BAR + 4 } }),
        // Within the page's column where the outline and the comments are beside it.
        shift: () => ({
          // In a window this low, as at a high zoom, there can be no room above or below the words.
          crossAxis: window.innerHeight < 400,
          padding: { top: 8, left: 8, bottom: STATUS_BAR + 4, right: 8 + panelWidth() },
          boundary:
            (window.matchMedia(WIDE).matches && document.querySelector('.dc-main')) ||
            'clippingAncestors',
        }),
        onHide: () => {
          if (getMenus().link) setMenus({ link: false });
        },
      }}
    >
      {link ? (
        <LinkEditor editor={editor} onDone={() => setMenus({ link: false })} />
      ) : (
        <FormatBar editor={editor} />
      )}
    </BubbleMenu>
  );
}

const MARKS = [
  { id: 'format.bold', mark: 'bold', label: 'Bold', shortcut: 'Mod-B', icon: Bold },
  { id: 'format.italic', mark: 'italic', label: 'Italic', shortcut: 'Mod-I', icon: Italic },
  {
    id: 'format.strike',
    mark: 'strike',
    label: 'Strikethrough',
    shortcut: 'Mod-Shift-S',
    icon: Strikethrough,
  },
  { id: 'format.code', mark: 'code', label: 'Inline code', shortcut: 'Mod-E', icon: Code },
  {
    id: 'format.highlight',
    mark: 'highlight',
    label: 'Highlight',
    shortcut: 'Mod-Shift-H',
    icon: Highlighter,
  },
] as const;

function FormatBar({ editor }: { editor: Editor }) {
  const active = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive('bold'),
      italic: e.isActive('italic'),
      strike: e.isActive('strike'),
      code: e.isActive('code'),
      highlight: e.isActive('highlight'),
      link: e.isActive('link'),
      block: currentBlock(e),
      table: inTable(e),
      cells: hasCellsWithWords(e.state),
    }),
  });
  const commands = useCommands();
  const comment = commands.find((c) => c.id === 'comment.add');
  const ask = commands.find((c) => c.id === 'claude.ask');
  const barRef = useRef<HTMLDivElement>(null);

  return (
    <Toolbar
      ref={barRef}
      role="toolbar"
      aria-label="Format selection"
      aria-orientation="horizontal"
      onMouseDown={(e) => {
        // Keep the selection and focus in the page while the pointer uses the toolbar.
        if (!(e.target as HTMLElement).closest('input')) e.preventDefault();
      }}
      onKeyDown={(e) => rovingKeys(e, barRef.current, editor)}
    >
      {!active.table && (
        <>
          <TurnInto editor={editor} current={active.block} />
          <ToolbarSeparator />
        </>
      )}
      {MARKS.map((m) => (
        <ToolbarButton
          key={m.id}
          label={m.label}
          shortcut={m.shortcut}
          pressed={active[m.mark]}
          onClick={() => runCommand(m.id, editor)}
        >
          <m.icon size={16} strokeWidth={2} aria-hidden="true" />
        </ToolbarButton>
      ))}
      {!active.cells && (
        <ToolbarButton
          label={active.link ? 'Edit link' : 'Link'}
          shortcut="Mod-K"
          pressed={active.link}
          onClick={() => setMenus({ link: true })}
        >
          <Link size={16} strokeWidth={2} aria-hidden="true" />
        </ToolbarButton>
      )}
      <More editor={editor} />
      {(comment || ask) && <ToolbarSeparator />}
      {comment && (
        <ToolbarButton
          label="Comment"
          shortcut={comment.shortcut}
          wide
          onClick={() => runCommand('comment.add', editor)}
        >
          <MessageSquare size={15} strokeWidth={2} aria-hidden="true" />
          <span>Comment</span>
        </ToolbarButton>
      )}
      {ask && (
        <ToolbarButton
          label="Ask AI"
          shortcut={ask.shortcut}
          wide
          tone="claude"
          onClick={() => runCommand('claude.ask', editor)}
        >
          <Sparkles size={15} strokeWidth={2} aria-hidden="true" />
          <span>Ask AI</span>
        </ToolbarButton>
      )}
    </Toolbar>
  );
}

/** Moves focus from the page to the toolbar at the selection or link, when one is showing (Alt-F10). */
export function focusBubble(): boolean {
  // The bubbles stay mounted while hidden; only take the key when one is on screen.
  const first = [
    ...document.querySelectorAll<HTMLElement>('.dc-bubble-bar > button:first-of-type'),
  ].find((b) => b.checkVisibility({ visibilityProperty: true, opacityProperty: true }));
  first?.focus();
  return !!first;
}

/** The rest of what can be done with the words, by the names that the command menu has for it. */
const MORE = [
  'format.clear',
  'clipboard.copyMarkdown',
  'block.duplicate',
  'block.moveUp',
  'block.moveDown',
];

function More({ editor }: { editor: Editor }) {
  const commands = useCommands();
  const listed = MORE.flatMap((id) => commands.find((c) => c.id === id) ?? []);
  return (
    <DropdownMenu.Root modal={false}>
      <Tooltip content="More" side="top">
        <DropdownMenu.Trigger asChild>
          <button type="button" className="dc-bubble-button" aria-label="More">
            <MoreHorizontal size={16} strokeWidth={2} aria-hidden="true" />
          </button>
        </DropdownMenu.Trigger>
      </Tooltip>
      <DropdownMenu.Content
        className="dc-menu dc-bubble-menu"
        align="start"
        side="bottom"
        sideOffset={6}
        aria-label="More"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          editor.commands.focus(undefined, { scrollIntoView: false });
        }}
      >
        {listed.map(({ id, title, shortcut, when }) => (
          <MenuItem
            key={id}
            icon={commandIcon(id)}
            shortcut={shortcut}
            disabled={!!when && !when(editor)}
            onSelect={() => runCommand(id, editor)}
          >
            {title}
          </MenuItem>
        ))}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );
}

function TurnInto({ editor, current }: { editor: Editor; current: (typeof TURN_INTO)[number] }) {
  const currentBlockAction = blockById(current);
  const restore = useRef(true);
  return (
    <DropdownMenu.Root modal={false}>
      <Tooltip content="Turn into" side="top">
        <DropdownMenu.Trigger asChild>
          <button
            type="button"
            className="dc-bubble-button dc-bubble-button-wide dc-bubble-turn"
            aria-label={`Turn into, now ${currentBlockAction?.title ?? 'Text'}`}
          >
            <span>{currentBlockAction?.title ?? 'Text'}</span>
            <ChevronDown size={14} aria-hidden="true" />
          </button>
        </DropdownMenu.Trigger>
      </Tooltip>
      <DropdownMenu.Content
        className="dc-menu dc-bubble-menu"
        align="start"
        side="bottom"
        sideOffset={6}
        aria-label="Turn into"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          if (restore.current) editor.commands.focus();
          restore.current = true;
        }}
      >
        {TURN_INTO.map((id) => {
          const b = blockById(id)!;
          return (
            <DropdownMenu.Item
              key={id}
              className="dc-menu-item"
              onSelect={() => {
                restore.current = false;
                turnInto(editor, id);
                announce(`Turned into ${b.title.toLowerCase()}.`);
              }}
            >
              <span className="dc-menu-icon">
                <b.icon size={16} strokeWidth={1.75} aria-hidden="true" />
              </span>
              <span className="dc-menu-label">{b.title}</span>
              <span className="dc-menu-check" aria-hidden="true">
                {id === current && <Check size={14} />}
              </span>
              {b.shortcut && <Kbd keys={b.shortcut} />}
            </DropdownMenu.Item>
          );
        })}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );
}
