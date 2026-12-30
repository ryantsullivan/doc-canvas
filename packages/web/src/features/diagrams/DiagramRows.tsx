import { useId, useRef, useState, type FormEvent } from 'react';
import { Dialog } from 'radix-ui';
import { Button, sendsWords } from '@canvas/design';
import { RowsTable } from '../charts/RowsTable';
import { cellsOf, csvOf, type Cells } from '../charts/table';

/** The numbers that a diagram draws from. It is drawn again when they are saved. */
export function DiagramRows({
  csv,
  onSave,
  onClose,
  onLeave,
}: {
  csv: string;
  /** Gives what stops the diagram from drawing, if anything, and nothing is saved then. */
  onSave: (csv: string) => Promise<string | null>;
  onClose: () => void;
  /** Puts the keys back where they were. */
  onLeave: () => void;
}) {
  const [cells, setCells] = useState<Cells>(() => cellsOf(csv));
  const [first] = useState(() => csvOf(cells));
  const [isSaving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  /** Whether to ask before what was typed is lost. */
  const [isAsking, setAsking] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const id = useId();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (isSaving) return;
    const next = csvOf(cells);
    if (next === first) return onClose();
    setSaving(true);
    const said = await onSave(next);
    setSaving(false);
    if (said === null) onClose();
    else setProblem(said);
  };
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="dc-dialog-overlay" />
        <Dialog.Content
          className="dc-dialog dc-chart-editor"
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            form.current?.querySelector<HTMLInputElement>('[data-cell="1,1"], input')?.focus();
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            onLeave();
          }}
          onEscapeKeyDown={(e) => {
            if (csvOf(cells) === first) return;
            e.preventDefault();
            setAsking(!isAsking);
          }}
          // A click beside it would lose the rows that were typed.
          onInteractOutside={(e) => e.preventDefault()}
        >
          <Dialog.Title className="dc-chart-editor-title">Edit numbers</Dialog.Title>
          <form
            ref={form}
            className="dc-chart-form"
            onSubmit={(e) => void submit(e)}
            onKeyDown={(e) => {
              if (sendsWords(e.nativeEvent)) void submit(e);
            }}
          >
            <p className="dc-popover-hint" id={`${id}-hint`}>
              The drawing follows these rows. You can paste rows from a spreadsheet.
            </p>
            <span id={`${id}-name`} hidden>
              Numbers
            </span>
            <RowsTable
              cells={cells}
              onChange={(next) => {
                setCells(next);
                setProblem('');
              }}
              isFixed
              labelledBy={`${id}-name`}
              describedBy={`${id}-hint`}
            />
            {problem && (
              <p className="dc-diagram-error" role="alert">
                {problem}
              </p>
            )}
            <div className="dc-chart-actions">
              {isAsking ? (
                <div role="alertdialog" aria-labelledby={`${id}-ask`} className="dc-chart-ask">
                  <p id={`${id}-ask`}>Close without your changes?</p>
                  <Button type="button" onClick={onClose}>
                    Discard
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    autoFocus
                    onClick={() => setAsking(false)}
                  >
                    Keep editing
                  </Button>
                </div>
              ) : (
                <>
                  <Dialog.Close asChild>
                    <Button variant="ghost">Cancel</Button>
                  </Dialog.Close>
                  <Button type="submit" variant="primary" disabled={isSaving}>
                    Save
                  </Button>
                </>
              )}
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
