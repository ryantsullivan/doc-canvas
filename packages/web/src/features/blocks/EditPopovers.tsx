import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Popover } from 'radix-ui';
import type { Editor } from '@tiptap/core';
import type { Transaction } from '@tiptap/pm/state';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import { useCurrentEditor } from '@tiptap/react';
import { Button, Kbd } from '@canvas/design';
import { announce } from '../../lib/announce';
import { onEditRequest, type BlockRequest } from './bus';
import { renderMath } from './math';

/** The node a popover edits, followed through other people's edits while it is open. */
function useTarget(editor: Editor | null, kind: BlockRequest['kind'], types: string[]) {
  const [pos, setPos] = useState<number | null>(null);
  const posRef = useRef<number | null>(null);
  useEffect(() => {
    if (!editor) return;
    const offRequest = onEditRequest(editor, (r) => {
      if (r.kind !== kind) return;
      const node = editor.state.doc.nodeAt(r.pos);
      if (!node || !types.includes(node.type.name)) return;
      posRef.current = r.pos;
      setPos(r.pos);
    });
    const onTr = ({ transaction }: { transaction: Transaction }) => {
      if (posRef.current === null || !transaction.docChanged) return;
      const mapped = transaction.mapping.mapResult(posRef.current);
      const node = mapped.deleted ? null : editor.state.doc.nodeAt(mapped.pos);
      const next = node && types.includes(node.type.name) ? mapped.pos : null;
      posRef.current = next;
      setPos(next);
    };
    editor.on('transaction', onTr);
    return () => {
      offRequest();
      editor.off('transaction', onTr);
    };
    // `types` is a constant list per caller.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, kind]);
  const close = () => {
    posRef.current = null;
    setPos(null);
  };
  return { pos, close };
}

function AnchoredPopover({
  editor,
  pos,
  onClose,
  onEscape,
  label,
  className,
  children,
}: {
  editor: Editor;
  pos: number | null;
  onClose: () => void;
  onEscape?: () => void;
  label: string;
  className: string;
  children: ReactNode;
}) {
  const anchor = useRef<{ getBoundingClientRect: () => DOMRect }>({
    getBoundingClientRect: () => new DOMRect(),
  });
  /** The block it was on, which is no longer given once the popover closes. */
  const at = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (pos !== null) at.current = pos;
    anchor.current = {
      getBoundingClientRect: () => {
        const dom = pos === null ? null : (editor.view.nodeDOM(pos) as HTMLElement | null);
        // A picture is narrower than the line it stands on.
        const seen = dom?.querySelector?.('.dc-image img, .dc-image-missing') ?? dom;
        return seen?.getBoundingClientRect() ?? new DOMRect();
      },
    };
  }, [editor, pos]);
  return (
    <Popover.Root open={pos !== null} onOpenChange={(o) => !o && onClose()}>
      <Popover.Anchor virtualRef={anchor} />
      <Popover.Portal>
        <Popover.Content
          className={`dc-popover ${className}`}
          side="bottom"
          align="start"
          sideOffset={8}
          collisionPadding={12}
          aria-label={label}
          onEscapeKeyDown={(e) => {
            if (!onEscape) return;
            e.preventDefault();
            onEscape();
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            backToBlock(editor, at.current);
          }}
        >
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Edits a formula: LaTeX on the left of the keyboard, the rendering right below as you type. */
export function MathEditor() {
  const { editor } = useCurrentEditor();
  const { pos, close } = useTarget(editor, 'math', ['blockMath', 'inlineMath']);
  const [value, setValue] = useState('');
  const original = useRef('');
  const preview = useRef<HTMLDivElement>(null);
  const id = useId();
  const node = editor && pos !== null ? editor.state.doc.nodeAt(pos) : null;
  const display = node?.type.name === 'blockMath';

  useEffect(() => {
    if (pos === null || !editor) return;
    const latex = String(editor.state.doc.nodeAt(pos)?.attrs.latex ?? '');
    original.current = latex;
    setValue(latex);
    // Read the formula once, when the editor opens on it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pos === null]);

  useLayoutEffect(() => {
    if (preview.current) renderMath(preview.current, value, display);
  }, [value, display, pos]);

  if (!editor) return null;

  const finish = (save: boolean) => {
    if (pos === null) return;
    const latex = save ? value.trim() : original.current;
    editor
      .chain()
      .command(({ tr }) => {
        const n = tr.doc.nodeAt(pos);
        if (!n) return false;
        if (!latex) tr.delete(pos, pos + n.nodeSize);
        else if (latex !== n.attrs.latex) tr.setNodeMarkup(pos, undefined, { ...n.attrs, latex });
        return true;
      })
      .run();
    if (save && !latex) announce('Formula removed.');
    close();
  };

  return (
    <AnchoredPopover
      editor={editor}
      pos={pos}
      onClose={() => finish(true)}
      onEscape={() => finish(false)}
      label="Edit formula"
      className="dc-math-editor"
    >
      <label className="dc-field-label" htmlFor={id}>
        {display ? 'Formula (LaTeX)' : 'Inline formula (LaTeX)'}
      </label>
      <textarea
        id={id}
        className="dc-input dc-math-input"
        value={value}
        rows={display ? 3 : 1}
        spellCheck={false}
        autoFocus
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (
            e.key === 'Enter' &&
            (!display || e.metaKey || e.ctrlKey) &&
            !e.shiftKey &&
            !e.altKey
          ) {
            e.preventDefault();
            finish(true);
          }
        }}
      />
      <div className="dc-math-preview" ref={preview} aria-hidden="true" />
      <div className="dc-popover-actions">
        <span className="dc-popover-hint">
          <Kbd keys={display ? 'Mod-Enter' : 'Enter'} /> to save, <Kbd keys="Escape" /> to cancel
        </span>
        <Button size="sm" variant="primary" onClick={() => finish(true)}>
          Done
        </Button>
      </div>
    </AnchoredPopover>
  );
}

/** Edits an image's alt text. */
export function AltEditor() {
  const { editor } = useCurrentEditor();
  const { pos, close } = useTarget(editor, 'alt', ['image']);
  const [value, setValue] = useState('');
  const id = useId();
  const hint = useMemo(() => `${id}-hint`, [id]);

  useEffect(() => {
    if (pos === null || !editor) return;
    setValue(String(editor.state.doc.nodeAt(pos)?.attrs.alt ?? ''));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pos === null]);

  if (!editor) return null;

  const save = () => {
    if (pos === null) return;
    const alt = value.trim();
    editor
      .chain()
      .command(({ tr }) => {
        const n = tr.doc.nodeAt(pos);
        if (!n || n.attrs.alt === alt) return false;
        tr.setNodeMarkup(pos, undefined, { ...n.attrs, alt });
        return true;
      })
      .run();
    close();
  };

  return (
    <AnchoredPopover
      editor={editor}
      pos={pos}
      onClose={close}
      label="Alt text"
      className="dc-alt-editor"
    >
      <label className="dc-field-label" htmlFor={id}>
        Alt text
      </label>
      <input
        id={id}
        className="dc-input"
        value={value}
        autoFocus
        aria-describedby={hint}
        placeholder="What the image shows"
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.altKey) {
            e.preventDefault();
            save();
          }
        }}
      />
      <p className="dc-popover-hint" id={hint}>
        Describe the image for people who cannot see it.
      </p>
      <div className="dc-popover-actions">
        <Button size="sm" variant="ghost" onClick={close}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" onClick={save}>
          Save
        </Button>
      </div>
    </AnchoredPopover>
  );
}

/** The keys go to the block that was edited, and the page stays where it is. */
function backToBlock(editor: Editor, pos: number | null): void {
  if (editor.isDestroyed) return;
  const { doc, tr } = editor.state;
  const node = pos === null ? null : doc.nodeAt(pos);
  if (node && ['image', 'blockMath'].includes(node.type.name))
    editor.view.dispatch(tr.setSelection(NodeSelection.create(doc, pos!)));
  else if (node?.type.name === 'inlineMath')
    editor.view.dispatch(tr.setSelection(TextSelection.create(doc, pos! + node.nodeSize)));
  editor.view.focus();
}
