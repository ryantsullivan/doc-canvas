import { MessageSquare, PencilLine, Sparkles, Table, Workflow } from '@canvas/design/icons';
import { Toolbar, ToolbarButton, pressesKeys } from '@canvas/design';
import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import type { DiagramState, DiagramView as DiagramViewData } from '@doc-canvas/core';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { useSession } from '../../editor/Editor';
import { announce } from '../../lib/announce';
import { notify } from '../../lib/notice';
import { addPageStep } from '../../lib/pageSteps';
import { useConnection } from '../../lib/useSession';
import { ADD_COMMENT_KEY, ASK_CLAUDE_KEY } from '../comments/extension';
import { runCommand } from '../../lib/commands';
import { onEditRequest } from '../blocks/bus';
import { BlockBar } from '../blocks/BlockBar';
import { fileUrl } from '../blocks/paths';
import { CardHead } from '../blocks/placeholders';
import {
  commentsUi,
  partOf,
  startPartThread,
  useCommentsUi,
  useThreads,
  type DiagramPart,
} from '../comments';
import { DiagramError, diagramApi, diagramFile } from './api';
import { DiagramRows } from './DiagramRows';
import { cleanSvg } from './sanitize';

type Loaded =
  | { kind: 'loading' }
  | { kind: 'view'; view: DiagramViewData }
  /** No module behind the picture (or the studio could not draw it): show the file as it is. */
  | { kind: 'picture' };

interface Editing {
  label: string;
  initial: string;
  /** Where the input sits over the label, relative to the drawing, in CSS pixels. */
  box: { left: number; top: number; width: number; height: number; size: number };
  align: 'start' | 'middle' | 'end';
  saving: boolean;
  error: string | null;
}

interface Picked {
  name: string;
  /** The first label inside the part, when it has one. */
  label: string | null;
}

/** The live state the studio publishes for one diagram file (`meta.diagrams[file]`). */
function useDiagramState(file: string | null): DiagramState | undefined {
  const session = useSession();
  const read = useCallback(() => {
    if (!file) return undefined;
    const all = session.meta.get('diagrams') as Record<string, DiagramState> | undefined;
    return all?.[file];
  }, [session, file]);
  return useSyncExternalStore((fn) => {
    session.meta.observe(fn);
    return () => session.meta.unobserve(fn);
  }, read);
}

const selectorOf = (part: Element): string =>
  ['data-anchor', 'data-label']
    .filter((name) => part.hasAttribute(name))
    .map((name) => `[${name}="${cssEscape(part.getAttribute(name)!)}"]`)[0]!;

const cssEscape = (s: string) =>
  typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(s) : s.replace(/["\\]/g, '\\$&');

/**
 * A diagram Claude drew: its module is built by the studio and the SVG shown inline, in the page's own
 * colours. The person can change a label's words in place (written back into the module at that
 * label's id) and comment on any named part. A picture without a module is shown as an image.
 */
export function diagramView(docPath: string) {
  return function DiagramView({ node, selected, editor, getPos }: ReactNodeViewProps) {
    const session = useSession();
    const connected = useConnection().status === 'connected';
    const src = String(node.attrs.src ?? '');
    const alt = String(node.attrs.alt ?? '');
    const diagramId = String(node.attrs.id ?? '');
    const file = diagramFile(src);
    const state = useDiagramState(file);
    const rev = state?.rev ?? '';

    const [loaded, setLoaded] = useState<Loaded>(file ? { kind: 'loading' } : { kind: 'picture' });
    const [imageFailed, setImageFailed] = useState(false);
    const [editing, setEditing] = useState<Editing | null>(null);
    const [picked, setPicked] = useState<Picked | null>(null);
    /** The rows as they were when their table was opened. */
    const [editingRows, setEditingRows] = useState<string | null>(null);
    /** The part that had the keys when the drawing was replaced. */
    const heldRef = useRef<string | null>(null);
    const hostRef = useRef<HTMLDivElement>(null);
    const stageRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);

    // Fetch the drawing when the block names a new file, the studio announces a new revision, or the
    // connection comes back. The last drawing stays up while the next one loads.
    useEffect(() => {
      if (!file) {
        setLoaded({ kind: 'picture' });
        return;
      }
      let live = true;
      diagramApi
        .view(session.path, file)
        .then((view) => live && setLoaded(view.svg ? { kind: 'view', view } : { kind: 'picture' }))
        .catch((err: unknown) => {
          if (!live) return;
          // A drawing already on screen stays when a refetch fails (the studio restarting, the
          // connection dropping); the file on disk is shown only when there is nothing better.
          setLoaded((prev) =>
            prev.kind === 'view' && !(err instanceof DiagramError && err.status === 404)
              ? prev
              : { kind: 'picture' },
          );
        });
      return () => {
        live = false;
      };
    }, [session.path, file, rev, connected]);

    const view = loaded.kind === 'view' ? loaded.view : null;
    const editable = editor.isEditable && !!view;

    // Place the cleaned drawing. Its size comes from the page (it scales down on a narrow page).
    useLayoutEffect(() => {
      const host = hostRef.current;
      if (!host) return;
      // The part that has the keys has them in the new drawing too.
      const held = document.activeElement?.closest('[data-anchor], text[data-label]');
      if (held && host.contains(held)) heldRef.current = selectorOf(held);
      host.replaceChildren();
      if (!view) return;
      const svg = cleanSvg(view.svg);
      if (!svg) return;
      svg.removeAttribute('width');
      svg.removeAttribute('height');
      svg.classList.add('dc-diagram-svg');
      svg.style.maxWidth = `${view.width}px`;
      if (!svg.getAttribute('aria-label')) svg.setAttribute('aria-label', alt || 'Diagram');
      if (editable) {
        // Words that stand by themselves, as on an arrow, are pressed to change them.
        for (const label of svg.querySelectorAll('text[data-label]')) {
          if (label.closest('[data-anchor]')) continue;
          label.setAttribute('role', 'button');
          label.setAttribute('data-free', '');
        }
      }
      if (editable && (view.anchors.length || view.labels.length)) {
        // The parts are controls, so the drawing is a group of them rather than one image.
        svg.setAttribute('role', 'group');
        for (const part of svg.querySelectorAll('[data-anchor]')) {
          part.setAttribute('role', 'button');
          // A part with words is named by them (all of them, as they are seen); one without, by its
          // name in the module.
          if (!part.textContent?.trim())
            part.setAttribute('aria-label', String(part.getAttribute('data-anchor')));
        }
      }
      host.append(svg);
    }, [view, editable, alt]);

    // Parts take focus only while the diagram is selected, so the page keeps one tab stop for it.
    useEffect(() => {
      const host = hostRef.current;
      if (!host) return;
      for (const part of host.querySelectorAll('[data-anchor], text[data-free]')) {
        if (editable && (selected || picked)) part.setAttribute('tabindex', '0');
        else part.removeAttribute('tabindex');
      }
      if (heldRef.current) host.querySelector<SVGElement>(heldRef.current)?.focus();
      heldRef.current = null;
    }, [view, editable, selected, picked]);

    // Comment highlights: parts with open threads, and the active thread's part.
    const store = commentsUi(editor);
    const ui = useCommentsUi(store);
    const threads = useThreads(session.ydoc);
    const onThisDiagram = threads.filter(
      (t) => t.status === 'open' && t.comments[0]?.body && partOf(t)?.diagram === diagramId,
    );
    const commented = new Map<string, string>();
    for (const t of onThisDiagram) commented.set(partOf(t)!.name, t.id);
    const activePart = threads.find((t) => t.id === ui.active && partOf(t)?.diagram === diagramId);
    const activeName = activePart ? partOf(activePart)!.name : null;
    const commentedKey = [...commented.keys()].sort().join('\n');
    useEffect(() => {
      const host = hostRef.current;
      if (!host) return;
      const names = new Set(commentedKey ? commentedKey.split('\n') : []);
      for (const part of host.querySelectorAll('[data-anchor]')) {
        const name = String(part.getAttribute('data-anchor'));
        part.toggleAttribute('data-commented', names.has(name));
        part.toggleAttribute('data-comment-active', name === activeName);
        part.toggleAttribute('data-picked', name === picked?.name);
      }
    }, [view, editable, alt, commentedKey, activeName, picked]);

    const partEl = (name: string) =>
      hostRef.current?.querySelector(`[data-anchor="${cssEscape(name)}"]`) ?? null;
    const labelEl = (id: string) =>
      hostRef.current?.querySelector(`text[data-label="${cssEscape(id)}"]`) ?? null;

    const csv = view?.rows?.csv;
    const editRows = useCallback(() => {
      if (csv === undefined) return;
      setPicked(null);
      // The keys come back to the diagram when the table closes.
      const pos = getPos();
      if (typeof pos === 'number') editor.commands.setNodeSelection(pos);
      setEditingRows(csv);
    }, [csv, editor, getPos]);
    useEffect(
      () =>
        onEditRequest(editor, ({ kind, pos }) => {
          if (kind === 'rows' && pos === getPos()) editRows();
        }),
      [editor, getPos, editRows],
    );

    const startEdit = async (labelId: string) => {
      if (!view || !editable) return;
      // Words that come from the rows are changed there.
      if (view.rows && !view.rows.words.includes(labelId)) return editRows();
      if (editing) {
        // Another label is open: save its words first (or keep it open if they are refused).
        if (editing.label === labelId || editing.saving || editing.error) return;
        const typed = inputRef.current?.value ?? editing.initial;
        if (!(await commit(typed, false))) return;
        await new Promise<void>((r) => requestAnimationFrame(() => r()));
      }
      const el = labelEl(labelId);
      const stage = stageRef.current;
      const svg = hostRef.current?.querySelector('svg');
      if (!el || !stage || !svg) return;
      const known = view.labels.find((l) => l.id === labelId);
      const initial = known?.text ?? el.textContent ?? '';
      const r = el.getBoundingClientRect();
      const s = stage.getBoundingClientRect();
      const scale = svg.getBoundingClientRect().width / view.width || 1;
      const size = (Number(el.getAttribute('font-size')) || 13) * scale;
      const anchor = el.getAttribute('text-anchor');
      const align = anchor === 'middle' ? 'middle' : anchor === 'end' ? 'end' : 'start';
      const width = Math.max(r.width + 24, 96);
      // At least 24px tall, the smallest target WCAG 2.2 allows, centred on the words.
      const height = Math.max(r.height + 8, size * 1.6, 24);
      const center = r.left + r.width / 2 - s.left;
      const left =
        align === 'middle'
          ? center - width / 2
          : align === 'end'
            ? r.right - s.left - width
            : r.left - s.left - 4;
      setPicked(null);
      // Words or cells that were selected elsewhere, with their toolbars, are not what the keys change now.
      const pos = getPos();
      if (!editor.state.selection.empty && typeof pos === 'number')
        editor.commands.setNodeSelection(pos);
      setEditing({
        label: labelId,
        initial,
        box: {
          left: Math.max(0, Math.min(left, s.width - width)),
          top: r.top - s.top - (height - r.height) / 2,
          width: Math.min(width, s.width),
          height,
          size,
        },
        align,
        saving: false,
        error: null,
      });
    };

    useEffect(() => {
      if (editing && !editing.saving) {
        inputRef.current?.focus();
        if (!editing.error) inputRef.current?.select();
      }
    }, [editing?.label, editing?.saving, editing?.error]); // eslint-disable-line react-hooks/exhaustive-deps

    // The label being edited is hidden under its input.
    useEffect(() => {
      const el = editing ? labelEl(editing.label) : null;
      el?.setAttribute('data-editing', '');
      return () => el?.removeAttribute('data-editing');
    }, [editing?.label, view, editable, alt]); // eslint-disable-line react-hooks/exhaustive-deps

    const finishEdit = (focusBack: boolean) => {
      const label = editing?.label;
      setEditing(null);
      // While the words were saved, the person may have gone on in the page.
      if (!focusBack || !label || editor.view.hasFocus()) return;
      // A part takes the keys only while its diagram is selected, which a press on a label does not do.
      const pos = getPos();
      if (typeof pos === 'number') editor.commands.setNodeSelection(pos);
      requestAnimationFrame(() => {
        if (editor.view.hasFocus()) return;
        const words = labelEl(label);
        const part = (words?.closest('[data-anchor]') ?? words) as SVGElement | null;
        if (part?.hasAttribute('tabindex')) part.focus();
        else editor.view.focus();
      });
    };

    /**
     * Saves new words of a label, or new rows (`$data`), as a step that can be undone. `done` runs together
     * with the new drawing, so that both are on the page at once.
     */
    const change = async (
      label: string,
      before: string,
      text: string,
      said: string,
      done = () => {},
    ) => {
      const write = (words: string, old: string) =>
        diagramApi.setLabel(session.path, file!, label, words, label === '$data' ? old : undefined);
      const next = await write(text, before);
      // Show the new drawing straight away; the meta's new rev reaches every other page.
      const fresh = await diagramApi.view(session.path, file!).catch(() => null);
      if (fresh?.svg && fresh.rev === next.rev) setLoaded({ kind: 'view', view: fresh });
      announce(said);
      const put = (words: string, old: string) =>
        void write(words, old).then(
          () => announce(said),
          () => notify('The diagram could not be changed back. Edit it in the drawing.'),
        );
      addPageStep(editor, session.ydoc, {
        undo: () => put(before, text),
        redo: () => put(text, before),
      });
      done();
    };
    const reasonOf = (err: unknown, otherwise: string) =>
      err instanceof DiagramError
        ? [err.message, ...err.issues.map((i) => i.message)].filter(Boolean).join(' ')
        : otherwise;

    /** Saves the open label's words; true once the edit is closed. */
    const commit = async (text: string, focusBack = true): Promise<boolean> => {
      if (!editing || !file || editing.saving) return false;
      if (text === editing.initial) {
        finishEdit(focusBack);
        return true;
      }
      setEditing({ ...editing, saving: true, error: null });
      try {
        await change(editing.label, editing.initial, text, 'Label changed.', () =>
          finishEdit(focusBack),
        );
        return true;
      } catch (err) {
        const message = reasonOf(err, 'The label could not be saved. Try again in a moment.');
        setEditing((e) => (e ? { ...e, saving: false, error: message } : e));
        return false;
      }
    };

    const labelOf = (name: string) =>
      partEl(name)?.querySelector('text[data-label]')?.getAttribute('data-label') ?? null;

    const pick = (name: string) => {
      setPicked({ name, label: labelOf(name) });
      const thread = commented.get(name);
      if (thread) store.set({ active: thread });
    };

    const comment = (kind: 'comment' | 'claude', at: Picked | null = picked) => {
      // A thread finds its part by the diagram's id, so a diagram without one takes no comments.
      if (!at || !diagramId) return;
      const pos = getPos();
      if (typeof pos !== 'number') return;
      const text = at.label ? labelEl(at.label)?.textContent?.trim() : '';
      const part: DiagramPart = {
        diagram: diagramId,
        name: at.name,
        ...(text ? { text } : {}),
      };
      setPicked(null);
      startPartThread(editor, session.ydoc, store, pos, part, kind);
    };

    const onClick = (e: React.MouseEvent) => {
      if (!editable) return;
      const target = e.target as Element;
      const label = target.closest('text[data-label]');
      if (label && hostRef.current?.contains(label)) {
        e.preventDefault();
        void startEdit(String(label.getAttribute('data-label')));
        return;
      }
      const part = target.closest('[data-anchor]');
      if (part && hostRef.current?.contains(part)) {
        e.preventDefault();
        pick(String(part.getAttribute('data-anchor')));
        return;
      }
      setPicked(null);
    };

    const onKeyDown = (e: ReactKeyboardEvent) => {
      if (!editable || editing) return;
      const part = (e.target as Element).closest?.('[data-anchor]');
      const kind = pressesKeys(e.nativeEvent, ADD_COMMENT_KEY)
        ? 'comment'
        : pressesKeys(e.nativeEvent, ASK_CLAUDE_KEY)
          ? 'claude'
          : null;
      const name = picked?.name ?? part?.getAttribute('data-anchor');
      if (kind && name && diagramId) {
        e.preventDefault();
        e.stopPropagation();
        comment(kind, picked ?? { name, label: labelOf(name) });
        return;
      }
      if (e.key === 'Escape' && picked) {
        e.preventDefault();
        e.stopPropagation();
        setPicked(null);
        (partEl(picked.name) as HTMLElement | null)?.focus();
        return;
      }
      const free = (e.target as Element).closest?.('text[data-free]');
      if (!(part ?? free) || !hostRef.current?.contains((part ?? free)!)) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        if (!part) return void startEdit(String(free!.getAttribute('data-label')));
        pick(String(part.getAttribute('data-anchor')));
      }
    };

    // The part's toolbar sits just above it.
    const toolbarAt = (() => {
      if (!picked) return null;
      const el = partEl(picked.name);
      const stage = stageRef.current;
      if (!el || !stage) return null;
      const r = el.getBoundingClientRect();
      const s = stage.getBoundingClientRect();
      return { left: Math.max(0, r.left - s.left), top: Math.max(0, r.top - s.top) };
    })();
    const toolbarRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
      if (picked) toolbarRef.current?.querySelector('button')?.focus();
    }, [picked]);

    const issues = state && !state.ok ? (state.issues ?? []) : view && !view.ok ? view.issues : [];
    const url = fileUrl(docPath, src);

    let body;
    if (view) {
      body = (
        <div
          ref={stageRef}
          className="dc-diagram-stage"
          data-editable={editable || undefined}
          onClick={onClick}
          onKeyDown={onKeyDown}
          onMouseDown={(e) => {
            // Keep the editor's own handling (selection, drag) off clicks on the drawing's parts.
            if ((e.target as Element).closest('[data-anchor], text[data-label]') && editable)
              e.preventDefault();
          }}
        >
          <div ref={hostRef} className="dc-diagram-host" />
          {editing && (
            <input
              key={editing.label}
              ref={inputRef}
              className="dc-diagram-label-input"
              aria-label="Label"
              aria-invalid={editing.error ? true : undefined}
              aria-describedby={editing.error ? `dc-diagram-error-${diagramId}` : undefined}
              defaultValue={editing.initial}
              disabled={editing.saving}
              maxLength={500}
              style={{
                left: editing.box.left,
                top: editing.box.top,
                width: editing.box.width,
                height: editing.box.height,
                fontSize: editing.box.size,
                textAlign:
                  editing.align === 'middle'
                    ? 'center'
                    : editing.align === 'end'
                      ? 'right'
                      : 'left',
              }}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void commit(e.currentTarget.value);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  finishEdit(true);
                }
              }}
              onBlur={(e) => {
                if (!editing.error) void commit(e.currentTarget.value);
              }}
            />
          )}
          {picked && toolbarAt && (
            <Toolbar
              ref={toolbarRef}
              role="toolbar"
              aria-label="Diagram part"
              className="dc-diagram-toolbar"
              style={{ left: toolbarAt.left, top: toolbarAt.top }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                  e.preventDefault();
                  const buttons = [...e.currentTarget.querySelectorAll('button')];
                  const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
                  const next =
                    (i + (e.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
                  buttons[next]?.focus();
                }
              }}
            >
              {picked.label && (
                <ToolbarButton label="Edit label" onClick={() => void startEdit(picked.label!)}>
                  <PencilLine size={16} aria-hidden="true" />
                </ToolbarButton>
              )}
              {diagramId && (
                <>
                  <ToolbarButton label="Comment" onClick={() => comment('comment')}>
                    <MessageSquare size={16} aria-hidden="true" />
                  </ToolbarButton>
                  <ToolbarButton label="Ask AI" tone="claude" onClick={() => comment('claude')}>
                    <Sparkles size={16} aria-hidden="true" />
                  </ToolbarButton>
                </>
              )}
            </Toolbar>
          )}
        </div>
      );
    } else if (loaded.kind === 'picture' && src && !imageFailed) {
      body = <img src={url} alt={alt} draggable={false} onError={() => setImageFailed(true)} />;
    } else {
      body = (
        <CardHead
          icon={<Workflow size={16} aria-hidden="true" />}
          kind="Diagram"
          title={alt || diagramId}
          meta={loaded.kind === 'loading' ? 'Drawing…' : undefined}
        />
      );
    }

    return (
      <NodeViewWrapper
        as="figure"
        className="dc-card dc-diagram"
        data-rows={(editable && !!view?.rows) || undefined}
        data-selected={selected || undefined}
        data-diagram-id={diagramId || undefined}
        data-drag-handle=""
        contentEditable={false}
      >
        {body}
        {editingRows !== null && (
          <DiagramRows
            csv={editingRows}
            onClose={() => setEditingRows(null)}
            onLeave={() => editor.commands.focus(null, { scrollIntoView: false })}
            onSave={(next) =>
              change('$data', editingRows, next, 'Numbers changed.').then(
                () => null,
                (err) => reasonOf(err, 'The numbers could not be saved. Try again in a moment.'),
              )
            }
          />
        )}
        {selected && !picked && !editing && editor.isEditable && (
          <BlockBar editor={editor} name="Diagram">
            {editable && !!view?.rows && (
              <ToolbarButton
                label="Edit numbers"
                wide
                onClick={() => runCommand('diagram.rows', editor)}
              >
                <Table size={15} strokeWidth={2} aria-hidden="true" />
                <span>Edit numbers</span>
              </ToolbarButton>
            )}
            {editable && !!view?.labels.length && (
              <ToolbarButton
                label="Edit labels"
                wide
                onClick={() => runCommand('diagram.labels', editor)}
              >
                <PencilLine size={15} strokeWidth={2} aria-hidden="true" />
                <span>Edit labels</span>
              </ToolbarButton>
            )}
          </BlockBar>
        )}
        {editing?.error && (
          <p className="dc-diagram-error" id={`dc-diagram-error-${diagramId}`} role="alert">
            {editing.error}
          </p>
        )}
        {issues.length > 0 && (
          <div className="dc-diagram-issues" role="status">
            <p>The diagram's module no longer draws, so the last good version is shown.</p>
            <ul>
              {issues.slice(0, 3).map((i, n) => (
                <li key={n}>
                  {i.message}
                  {i.line ? ` (line ${i.line})` : ''}
                </li>
              ))}
            </ul>
          </div>
        )}
      </NodeViewWrapper>
    );
  };
}
