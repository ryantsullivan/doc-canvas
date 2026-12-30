import {
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { useCurrentEditor, useEditorState } from '@tiptap/react';
import {
  ChevronDown,
  TextAlignCenter,
  TextAlignEnd,
  TextAlignStart,
  Trash,
} from '@canvas/design/icons';
import { IconButton, MenuItem, MenuLabel } from '@canvas/design';
import { BlockMenu } from './BlockMenu';
import {
  canMoveLine,
  columnAlign,
  inTable,
  setColumnAlign,
  tableElement,
  type Align,
} from './table';
import { runCommand } from '../../lib/commands';

const ALIGN: { value: Align; label: string; icon: typeof TextAlignStart }[] = [
  { value: 'left', label: 'Align column left', icon: TextAlignStart },
  { value: 'center', label: 'Align column center', icon: TextAlignCenter },
  { value: 'right', label: 'Align column right', icon: TextAlignEnd },
];

/** The toolbar that floats above a table while the cursor is in it. */
export function TableToolbar() {
  const { editor } = useCurrentEditor();
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => (e && inTable(e) ? { align: columnAlign(e.state) } : null),
    equalityFn: (a, b) => a === b || (!!a && !!b && a.align === b.align),
  });
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const [tick, bump] = useReducer((n: number) => n + 1, 0);
  const visible = !!state;

  useEffect(() => {
    if (!editor || !visible) return;
    editor.on('transaction', bump);
    addEventListener('scroll', bump, true);
    addEventListener('resize', bump);
    return () => {
      editor.off('transaction', bump);
      removeEventListener('scroll', bump, true);
      removeEventListener('resize', bump);
    };
  }, [editor, visible]);

  useLayoutEffect(() => {
    if (!editor || !visible) return setPos(null);
    const table = tableElement(editor);
    if (!table) return setPos(null);
    const r = table.getBoundingClientRect();
    const h = ref.current?.offsetHeight ?? 36;
    // Above the table; when that is out of sight, below it rather than over its first rows.
    const above = r.top - h - 8;
    const below = r.bottom + 8;
    const fits = below + h < document.documentElement.clientHeight - 32;
    const top = above >= 56 ? above : fits ? below : 56;
    if (top > r.bottom + 8 || r.bottom < 56) return setPos(null);
    // Against the right edge, since the line above most often ends before it.
    const w = ref.current?.offsetWidth ?? 0;
    const right = Math.min(r.right, document.documentElement.clientWidth - 8);
    setPos({ top, left: Math.max(8, right - w) });
  }, [editor, visible, tick]);

  if (!editor || !state || !visible) return null;

  const run = (id: string) => () => runCommand(id, editor);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = [...(ref.current?.querySelectorAll<HTMLElement>('button') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      editor.commands.focus();
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const next = items[(i + (e.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length];
      next?.focus();
    }
  };

  return (
    <div
      ref={ref}
      className="dc-table-toolbar"
      role="toolbar"
      aria-label="Table"
      style={pos ? { top: pos.top, left: pos.left } : { visibility: 'hidden' }}
      onKeyDown={onKeyDown}
      onMouseDown={(e) => {
        if ((e.target as HTMLElement).closest('button')) return;
        e.preventDefault();
      }}
    >
      <BlockMenu
        label="Rows"
        onPicked={() => editor.commands.focus()}
        trigger={
          <button type="button" className="dc-toolbar-menu" aria-label="Rows">
            Rows <ChevronDown size={12} aria-hidden="true" />
          </button>
        }
      >
        {(pick) => (
          <>
            <MenuLabel>Rows</MenuLabel>
            <MenuItem onSelect={pick(run('table.addRowBefore'))}>Insert row above</MenuItem>
            <MenuItem onSelect={pick(run('table.addRowAfter'))}>Insert row below</MenuItem>
            <MenuItem
              disabled={!canMoveLine(editor, 'row', -1)}
              onSelect={pick(run('table.moveRowUp'))}
            >
              Move row up
            </MenuItem>
            <MenuItem
              disabled={!canMoveLine(editor, 'row', 1)}
              onSelect={pick(run('table.moveRowDown'))}
            >
              Move row down
            </MenuItem>
            <MenuItem onSelect={pick(run('table.deleteRow'))}>Delete row</MenuItem>
          </>
        )}
      </BlockMenu>
      <BlockMenu
        label="Columns"
        onPicked={() => editor.commands.focus()}
        trigger={
          <button type="button" className="dc-toolbar-menu" aria-label="Columns">
            Columns <ChevronDown size={12} aria-hidden="true" />
          </button>
        }
      >
        {(pick) => (
          <>
            <MenuLabel>Columns</MenuLabel>
            <MenuItem onSelect={pick(run('table.addColumnBefore'))}>Insert column left</MenuItem>
            <MenuItem onSelect={pick(run('table.addColumnAfter'))}>Insert column right</MenuItem>
            <MenuItem
              disabled={!canMoveLine(editor, 'column', -1)}
              onSelect={pick(run('table.moveColumnLeft'))}
            >
              Move column left
            </MenuItem>
            <MenuItem
              disabled={!canMoveLine(editor, 'column', 1)}
              onSelect={pick(run('table.moveColumnRight'))}
            >
              Move column right
            </MenuItem>
            <MenuItem onSelect={pick(run('table.deleteColumn'))}>Delete column</MenuItem>
          </>
        )}
      </BlockMenu>
      <span className="dc-toolbar-sep" aria-hidden="true" />
      {ALIGN.map(({ value, label, icon: Icon }) => (
        <IconButton
          key={value}
          label={label}
          size="sm"
          pressed={state.align === value}
          onClick={() => setColumnAlign(editor, value)}
        >
          <Icon size={15} aria-hidden="true" />
        </IconButton>
      ))}
      <span className="dc-toolbar-sep" aria-hidden="true" />
      <IconButton label="Delete table" size="sm" onClick={run('table.deleteTable')}>
        <Trash size={15} aria-hidden="true" />
      </IconButton>
    </div>
  );
}
