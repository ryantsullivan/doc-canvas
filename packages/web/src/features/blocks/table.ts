import { Extension, type Command, type Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin, TextSelection, type EditorState } from '@tiptap/pm/state';
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import {
  addColumnAfter,
  addColumnBefore,
  addRowAfter,
  addRowBefore,
  isInTable,
  selectedRect,
  TableMap,
} from '@tiptap/pm/tables';
import { SKIP_TRACKING } from '@doc-canvas/core';
import { allOf } from '../../lib/inDoc';

export type Align = 'left' | 'center' | 'right';

export function inTable(editor: Editor): boolean {
  return isInTable(editor.state);
}

/** Puts the cursor in a new line after the table it is in, for a block that no cell can hold. */
export const leaveTable: Command = ({ tr, dispatch }) => {
  const { $from } = tr.selection;
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type.name !== 'table') continue;
    const after = $from.after(d);
    if (dispatch) {
      tr.insert(after, tr.doc.type.schema.nodes.paragraph!.create());
      tr.setSelection(TextSelection.create(tr.doc, after + 1));
    }
    break;
  }
  return true;
};

/** The alignment of the column(s) the selection is in, when they all agree. */
export function columnAlign(state: EditorState): Align | null {
  if (!isInTable(state)) return null;
  const rect = selectedRect(state);
  let value: Align | null | undefined;
  for (let col = rect.left; col < rect.right; col++) {
    const cell = rect.table.nodeAt(rect.map.map[col]!);
    const a = (cell?.attrs.align as Align | null) ?? null;
    if (value === undefined) value = a;
    else if (value !== a) return null;
  }
  return value ?? null;
}

/** Sets the alignment of every cell in the selected column(s); the same alignment again clears it. */
export function setColumnAlign(editor: Editor, align: Align): boolean {
  if (!inTable(editor)) return false;
  const next = columnAlign(editor.state) === align ? null : align;
  return editor
    .chain()
    .focus()
    .command(({ tr, state }) => {
      const rect = selectedRect(state);
      const seen = new Set<number>();
      for (let col = rect.left; col < rect.right; col++) {
        for (let row = 0; row < rect.map.height; row++) {
          const rel = rect.map.map[row * rect.map.width + col]!;
          if (seen.has(rel)) continue;
          seen.add(rel);
          const pos = rect.tableStart + rel;
          const cell = tr.doc.nodeAt(pos);
          if (cell) tr.setNodeMarkup(pos, undefined, { ...cell.attrs, align: next });
        }
      }
      return true;
    })
    .run();
}

type Line = 'row' | 'column';

/** Adds a row or a column beside the selected ones, with the cursor in its cell beside the one it was in. */
export function addLine(editor: Editor, line: Line, dir: -1 | 1): boolean {
  if (!inTable(editor)) return false;
  const { top, bottom, left, right } = selectedRect(editor.state);
  const row = line === 'column' ? top : dir < 0 ? top : bottom;
  const column = line === 'row' ? left : dir < 0 ? left : right;
  const add = {
    row: dir < 0 ? addRowBefore : addRowAfter,
    column: dir < 0 ? addColumnBefore : addColumnAfter,
  }[line];
  return editor
    .chain()
    .focus()
    .command(({ state, dispatch, tr }) => {
      if (!add(state, dispatch && (() => {}))) return false;
      const { tableStart } = selectedRect(state);
      const table = tr.doc.nodeAt(tableStart - 1)!;
      const cell = tableStart + TableMap.get(table).positionAt(row, column, table);
      tr.setSelection(TextSelection.near(tr.doc.resolve(cell + 1)));
      return true;
    })
    .run();
}

/** Whether the rows or columns that the selection is in can move one place. The header row stays first. */
export function canMoveLine(editor: Editor, line: Line, dir: -1 | 1): boolean {
  if (!inTable(editor)) return false;
  const { top, bottom, left, right, map } = selectedRect(editor.state);
  if (line === 'column') return dir < 0 ? left > 0 : right < map.width;
  return top > 0 && (dir < 0 ? top > 1 : bottom < map.height);
}

/**
 * Moves the rows or columns that the selection is in one place, by taking what they pass to their other
 * side: so their own words, comments and the cursor stay as they are.
 */
export function moveLine(editor: Editor, line: Line, dir: -1 | 1): boolean {
  if (!canMoveLine(editor, line, dir)) return false;
  return editor
    .chain()
    .focus()
    .command(({ tr, state }) => {
      const { tableStart, table, top, bottom, left, right } = selectedRect(state);
      const pass = (parent: PMNode, start: number, first: number, end: number) => {
        const from = dir < 0 ? first - 1 : end;
        const at = (index: number) => {
          let pos = start;
          for (let i = 0; i < index; i++) pos += parent.child(i).nodeSize;
          return pos;
        };
        const passed = parent.child(from);
        const [gone, place] = [at(from), at(dir < 0 ? end : first)];
        // The later of the two first, so that the other place stays true.
        const take = () => tr.delete(gone, gone + passed.nodeSize);
        if (dir < 0) {
          tr.insert(place, passed);
          take();
        } else {
          take();
          tr.insert(place, passed);
        }
      };
      if (line === 'row') pass(table, tableStart, top, bottom);
      else {
        const starts: number[] = [];
        table.forEach((_, offset) => starts.push(tableStart + offset + 1));
        for (let i = starts.length - 1; i >= 0; i--) pass(table.child(i), starts[i]!, left, right);
      }
      // As with new rows and columns: a suggestion holds words.
      tr.setMeta(SKIP_TRACKING, true);
      return true;
    })
    .run();
}

/**
 * The first row of a table is its header, and no other row is. Markdown has no other tables, so a pasted
 * one, or one that lost its first row, shows at once what the file will say. A new cell is aligned as its
 * column for the same reason.
 */
export const HeaderRows = Extension.create({
  name: 'dcHeaderRows',
  addProseMirrorPlugins: () => [
    new Plugin({
      appendTransaction(trs, _, { doc, schema, tr }) {
        const own = trs.some((t) => t.docChanged && !t.getMeta(ySyncPluginKey));
        if (!own) return null;
        const { tableHeader, tableCell } = schema.nodes;
        for (const { node: table, pos: start } of allOf(doc, 'table')) {
          const aligns: Align[] = [];
          table.forEach((row) =>
            row.forEach((cell, _, column) => {
              aligns[column] ??= cell.attrs.align as Align;
            }),
          );
          table.forEach((row, offset, index) => {
            const type = index ? tableCell! : tableHeader!;
            row.forEach((cell, at, column) => {
              const pos = start + 1 + offset + 1 + at;
              const align = aligns[column] ?? null;
              if (cell.type !== type || cell.attrs.align !== align)
                tr.setNodeMarkup(pos, type, { ...cell.attrs, align }, cell.marks);
            });
          });
        }
        return tr.docChanged ? tr : null;
      },
    }),
  ],
});

/** The DOM element of the table holding the selection. */
export function tableElement(editor: Editor): HTMLTableElement | null {
  if (!inTable(editor)) return null;
  const rect = selectedRect(editor.state);
  const dom = editor.view.nodeDOM(rect.tableStart - 1) as HTMLElement | null;
  if (!dom) return null;
  return dom instanceof HTMLTableElement ? dom : dom.querySelector('table');
}
