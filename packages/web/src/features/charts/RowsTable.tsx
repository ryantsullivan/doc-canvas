import { useRef, type ClipboardEvent, type KeyboardEvent } from 'react';
import { Button, IconButton } from '@canvas/design';
import { Plus, X } from '@canvas/design/icons';
import { hasHeader, pasteAt, pastedCells, pasteUnder, withHeader, type Cells } from './table';

/** Rows of numbers to type in, as in a spreadsheet: the names of the columns first. */
export function RowsTable({
  cells,
  onChange: change,
  isNew = false,
  isFixed = false,
  labelledBy,
  describedBy,
}: {
  cells: Cells;
  onChange: (next: Cells) => void;
  /** Whether nobody has typed in it yet: what is pasted then takes the place of all rows. */
  isNew?: boolean;
  /** Whether the columns stay as they are, because something is drawn from them by name. */
  isFixed?: boolean;
  labelledBy: string;
  describedBy: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const focusCell = (row: number, col: number) =>
    requestAnimationFrame(() =>
      root.current?.querySelector<HTMLInputElement>(`[data-cell="${row},${col}"]`)?.focus(),
    );

  const onKeyDown = (e: KeyboardEvent, row: number, col: number) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) {
      // As in a spreadsheet: down a row, and a new one after the last.
      e.preventDefault();
      if (row === cells.length - 1) change([...cells, cells[0]!.map(() => '')]);
      focusCell(row + 1, col);
    } else if (e.key === 'ArrowDown' && row < cells.length - 1) {
      e.preventDefault();
      focusCell(row + 1, col);
    } else if (e.key === 'ArrowUp' && row > 0) {
      e.preventDefault();
      focusCell(row - 1, col);
    }
  };
  const onPaste = (e: ClipboardEvent, row: number, col: number) => {
    const pasted = pastedCells(e.clipboardData.getData('text/plain'));
    if (!pasted) return;
    e.preventDefault();
    if (isFixed) return change(pasteUnder(cells, pasted, row, col));
    // A whole table, or the first rows of a new chart, takes the place of what is there.
    const isTable = row <= 1 && col === 0 && hasHeader(pasted);
    const isWhole = isNew || isTable;
    change(isWhole && pasted.length > 1 ? withHeader(pasted) : pasteAt(cells, pasted, row, col));
  };

  return (
    <div ref={root}>
      <div className="dc-chart-cells">
        <table aria-labelledby={labelledBy} aria-describedby={describedBy}>
          <tbody>
            {cells.map((row, r) => (
              <tr key={r}>
                {row.map((cell, c) => (
                  <td key={c}>
                    <input
                      data-cell={`${r},${c}`}
                      data-head={r === 0 || undefined}
                      aria-label={
                        r === 0
                          ? `Name of column ${c + 1}`
                          : `${cells[0]![c] || `Column ${c + 1}`}, row ${r}`
                      }
                      value={cell}
                      readOnly={isFixed && r === 0}
                      onChange={(e) =>
                        change(
                          cells.map((old, i) =>
                            i === r ? old.map((v, j) => (j === c ? e.target.value : v)) : old,
                          ),
                        )
                      }
                      onKeyDown={(e) => onKeyDown(e, r, c)}
                      onPaste={(e) => onPaste(e, r, c)}
                    />
                  </td>
                ))}
                <td className="dc-chart-remove">
                  {r > 0 && cells.length > 2 && (
                    <IconButton
                      size="sm"
                      type="button"
                      label={`Remove row ${r}`}
                      onClick={() => {
                        change(cells.filter((_, i) => i !== r));
                        focusCell(Math.min(r, cells.length - 2), 0);
                      }}
                    >
                      <X size={14} aria-hidden="true" />
                    </IconButton>
                  )}
                </td>
              </tr>
            ))}
            {!isFixed && cells[0]!.length > 2 && (
              <tr>
                {cells[0]!.map((name, c) => (
                  <td key={c} className="dc-chart-remove">
                    {c > 0 && (
                      <IconButton
                        size="sm"
                        type="button"
                        label={`Remove column ${name || c + 1}`}
                        onClick={() => {
                          change(cells.map((row) => row.filter((_, j) => j !== c)));
                          focusCell(0, Math.min(c, cells[0]!.length - 2));
                        }}
                      >
                        <X size={14} aria-hidden="true" />
                      </IconButton>
                    )}
                  </td>
                ))}
                <td />
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="dc-chart-add">
        <Button
          size="sm"
          variant="ghost"
          type="button"
          onClick={() => {
            change([...cells, cells[0]!.map(() => '')]);
            focusCell(cells.length, 0);
          }}
        >
          <Plus size={14} aria-hidden="true" /> Row
        </Button>
        {!isFixed && (
          <Button
            size="sm"
            variant="ghost"
            type="button"
            onClick={() => {
              change(cells.map((row) => [...row, '']));
              focusCell(0, cells[0]!.length);
            }}
          >
            <Plus size={14} aria-hidden="true" /> Column
          </Button>
        )}
      </div>
    </div>
  );
}
