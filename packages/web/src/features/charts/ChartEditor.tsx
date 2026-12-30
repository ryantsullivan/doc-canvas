import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from 'react';
import { Dialog } from 'radix-ui';
import { Button, Radio, sendsWords } from '@canvas/design';
import { useCurrentEditor } from '@tiptap/react';
import type { Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { CHART_KINDS, chartFromBlock } from '@doc-canvas/diagram/chart';
import { useSession } from '../../editor/Editor';
import { fileUrl } from '../blocks/paths';
import { asOneStep } from '../../lib/pageSteps';
import { insertBlock } from '../blocks/insertBlock';
import { onEditRequest } from '../blocks/bus';
import { cleanSvg } from '../diagrams/sanitize';
import { RowsTable } from './RowsTable';
import { cellsOf, csvOf, keptColumns, leftOut, type Cells } from './table';

const KIND_NAMES: Record<string, string> = {
  bar: 'Bars',
  'stacked-bar': 'Stacked bars',
  line: 'Lines',
  area: 'Area',
  scatter: 'Dots',
  pie: 'Pie',
};

interface Target {
  /** The chart as it was when the editor opened; null for a new one. */
  node: PMNode | null;
  pos: number;
}

/** Makes and edits charts: the kind, the title and the numbers, with the chart drawn as you type. */
export function ChartEditor() {
  const { editor } = useCurrentEditor();
  const [target, setTarget] = useState<Target | null>(null);
  const changed = useRef(false);
  /** Whether to ask before what was typed is lost. */
  const [asking, setAsking] = useState(false);
  const close = () => {
    setTarget(null);
    setAsking(false);
  };
  useEffect(() => {
    if (!editor) return;
    return onEditRequest(editor, ({ kind, pos }) => {
      if (kind !== 'chart') return;
      const node = pos < 0 ? null : editor.state.doc.nodeAt(pos);
      if (pos < 0 || node?.type.name === 'chart') setTarget({ node, pos });
    });
  }, [editor]);
  return (
    <Dialog.Root open={!!target} onOpenChange={(open) => !open && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="dc-dialog-overlay" />
        <Dialog.Content
          className="dc-dialog dc-chart-editor"
          aria-describedby={undefined}
          onEscapeKeyDown={(e) => {
            if (!changed.current) return;
            e.preventDefault();
            setAsking((asked) => !asked);
          }}
          // A click beside it would lose the rows that were typed.
          onInteractOutside={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            editor?.commands.focus(null, { scrollIntoView: false });
          }}
        >
          <Dialog.Title className="dc-chart-editor-title">
            {target?.node ? 'Edit chart' : 'New chart'}
          </Dialog.Title>
          {editor && target && (
            <ChartForm
              editor={editor}
              target={target}
              changed={changed}
              asking={asking}
              onKeep={() => setAsking(false)}
              onDone={close}
            />
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Puts the chart in the document: in place of the one that was edited, or at the cursor. */
/** What a chart can say beside its title, in the words of its file. */
const SAID = [
  { name: 'subtitle', label: 'Subtitle', hint: 'What is measured, for whom and when' },
  { name: 'highlight', label: 'Highlight', hint: 'June | July' },
  { name: 'notes', label: 'Notes', hint: 'June: First test | July: Second test' },
  { name: 'lines', label: 'Lines to compare with', hint: '20: Target | 34: Last year' },
  { name: 'zones', label: 'Shaded parts', hint: 'bad below 20: Too few | June to July: Test' },
];

function save(editor: Editor, { node, pos }: Target, attrs: Record<string, string>): void {
  const type = editor.schema.nodes.chart!;
  if (!node) return void insertBlock(editor, type.create(attrs));
  // Someone may have typed above it since: it is found again by its id.
  let at: number | null = editor.state.doc.nodeAt(pos)?.attrs.bid === node.attrs.bid ? pos : null;
  if (at === null)
    editor.state.doc.descendants((n, p) => {
      if (n.type === type && n.attrs.bid === node.attrs.bid) at = p;
      return at === null;
    });
  if (at === null) return void insertBlock(editor, type.create(attrs));
  const now = editor.state.doc.nodeAt(at)!;
  if (Object.entries(attrs).every(([k, v]) => now.attrs[k] === v)) return;
  editor.view.dispatch(editor.state.tr.setNodeMarkup(at, undefined, { ...now.attrs, ...attrs }));
}

function ChartForm({
  editor,
  target,
  changed,
  asking,
  onKeep,
  onDone,
}: {
  editor: Editor;
  target: Target;
  /** Kept up to date: whether there is something to lose. */
  changed: RefObject<boolean>;
  asking: boolean;
  onKeep: () => void;
  onDone: () => void;
}) {
  const session = useSession();
  const was = target.node?.attrs as Record<string, string> | undefined;
  const [kind, setKind] = useState(was?.kind || 'bar');
  const [title, setTitle] = useState(was?.title ?? '');
  const [said, setSaid] = useState<Record<string, string>>(() =>
    Object.fromEntries(SAID.map(({ name }) => [name, was?.[name] ?? ''])),
  );
  const [src, setSrc] = useState(was?.src ?? '');
  const [cells, setCells] = useState<Cells>(() => cellsOf(was?.data ?? ''));
  const [fileText, setFileText] = useState<string | null>(null);
  const [edited, setEdited] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const id = useId();

  useEffect(() => {
    if (!src) return;
    let live = true;
    void fetch(fileUrl(session.path, src), { cache: 'no-store' })
      .then((res) => (res.ok ? res.text() : null))
      .catch(() => null)
      .then((text) => live && setFileText(text));
    return () => {
      live = false;
    };
  }, [src, session.path]);

  const attrs = useMemo(() => {
    // Rows nobody touched are written back as they were.
    const data = src ? '' : was && !edited && !was.src ? (was.data ?? '') : csvOf(cells);
    const header = cells[0] ?? [];
    return {
      kind,
      title: title.trim(),
      ...Object.fromEntries(SAID.map(({ name }) => [name, said[name]!.trim()])),
      src,
      data,
      x: src || !edited ? (was?.x ?? '') : keptColumns(was?.x ?? '', header),
      y: src || !edited ? (was?.y ?? '') : keptColumns(was?.y ?? '', header),
    };
  }, [kind, title, said, src, cells, edited, was]);

  const first = useRef(attrs);
  useEffect(() => {
    changed.current = JSON.stringify(attrs) !== JSON.stringify(first.current);
  }, [attrs, changed]);
  // Back to where the person was typing.
  const typing = useRef<HTMLElement | null>(null);
  const wasAsking = useRef(asking);
  useEffect(() => {
    if (wasAsking.current && !asking) typing.current?.focus();
    wasAsking.current = asking;
  }, [asking]);

  const change = (next: Cells) => {
    setEdited(true);
    setCells(next);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    asOneStep(editor, () => save(editor, target, attrs));
    onDone();
  };

  return (
    <form
      ref={form}
      className="dc-chart-form"
      onBlur={(e) => {
        if (e.target instanceof HTMLInputElement) typing.current = e.target;
      }}
      onSubmit={submit}
      onKeyDown={(e) => {
        if (sendsWords(e.nativeEvent)) submit(e);
      }}
    >
      <Preview attrs={attrs} fileText={src ? fileText : undefined} />
      <fieldset className="dc-chart-kinds">
        <legend className="dc-field-label">Kind</legend>
        {CHART_KINDS.map((k) => (
          <Radio key={k} name={`${id}-kind`} checked={kind === k} onChange={() => setKind(k)}>
            {KIND_NAMES[k]}
          </Radio>
        ))}
      </fieldset>
      <label className="dc-field-label" htmlFor={`${id}-title`}>
        Title
      </label>
      <input
        id={`${id}-title`}
        className="dc-input"
        value={title}
        autoFocus
        placeholder="What the chart shows"
        onChange={(e) => setTitle(e.target.value)}
      />
      <details className="dc-chart-said" open={SAID.some(({ name }) => was?.[name])}>
        <summary className="dc-field-label">Point things out</summary>
        {SAID.map(({ name, label, hint }) => (
          <label key={name} className="dc-field-label">
            {label}
            <input
              className="dc-input"
              value={said[name]}
              placeholder={hint}
              onChange={(e) => setSaid({ ...said, [name]: e.target.value })}
            />
          </label>
        ))}
      </details>
      {src ? (
        <div className="dc-chart-file">
          <p className="dc-popover-hint">
            The numbers come from <code>{src}</code>. The chart follows that file, so change them
            there.
          </p>
          <Button
            size="sm"
            type="button"
            disabled={fileText === null}
            onClick={() => {
              change(cellsOf(fileText ?? ''));
              setSrc('');
            }}
          >
            Copy the numbers here instead
          </Button>
        </div>
      ) : (
        <>
          <p className="dc-field-label" id={`${id}-numbers`}>
            Numbers
          </p>
          <p className="dc-popover-hint" id={`${id}-hint`}>
            The first row names the columns, and the first column names what each number is for. You
            can paste rows from a spreadsheet.
          </p>
          <RowsTable
            cells={cells}
            onChange={change}
            isNew={!target.node && !edited}
            labelledBy={`${id}-numbers`}
            describedBy={`${id}-hint`}
          />
        </>
      )}
      <div className="dc-chart-actions">
        {asking ? (
          <div role="alertdialog" aria-labelledby={`${id}-ask`} className="dc-chart-ask">
            <p id={`${id}-ask`}>
              {target.node ? 'Close without your changes?' : 'Close without adding this chart?'}
            </p>
            <Button type="button" onClick={onDone}>
              Discard
            </Button>
            <Button type="button" variant="primary" autoFocus onClick={onKeep}>
              Keep editing
            </Button>
          </div>
        ) : (
          <>
            <Dialog.Close asChild>
              <Button variant="ghost">Cancel</Button>
            </Dialog.Close>
            <Button type="submit" variant="primary">
              {target.node ? 'Save' : 'Add chart'}
            </Button>
          </>
        )}
      </div>
    </form>
  );
}

/** The chart as it will look, or why it cannot be drawn yet. */
function Preview({ attrs, fileText }: { attrs: Record<string, string>; fileText?: string | null }) {
  const host = useRef<HTMLDivElement>(null);
  const result = useMemo(() => {
    if (fileText === null) return null;
    try {
      return chartFromBlock(attrs, fileText, { width: 560 });
    } catch {
      return null;
    }
  }, [attrs, fileText]);
  useLayoutEffect(() => {
    const svg = result?.svg ? cleanSvg(result.svg) : null;
    svg?.removeAttribute('width');
    svg?.removeAttribute('height');
    svg?.classList.add('dc-diagram-svg');
    host.current?.replaceChildren(...(svg ? [svg] : []));
  }, [result]);
  return (
    <div className="dc-chart-preview">
      <div ref={host} className="dc-diagram-host" />
      <p role="status" className="dc-popover-hint">
        {/* What cannot be drawn at all is said in the picture's place. */}
        {result?.y.length
          ? [
              ...result.issues.map((i) => i.message),
              leftOut(fileText ?? attrs.data ?? '', result.x, attrs.y ?? ''),
            ].join(' ')
          : ''}
      </p>
    </div>
  );
}
