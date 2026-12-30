import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { createPortal } from 'react-dom';
import { DropdownMenu } from 'radix-ui';
import { ArrowDown, ArrowUp, Copy, GripVertical, Trash2 } from '@canvas/design/icons';
import { useCurrentEditor } from '@tiptap/react';
import type { Editor } from '@tiptap/core';
import { NodeSelection } from '@tiptap/pm/state';
import { DOMSerializer } from '@tiptap/pm/model';
import type { EditorView } from '@tiptap/pm/view';
import { MenuItem, MenuSeparator } from '@canvas/design';
import {
  besideMoved,
  blockAt,
  blockFrom,
  canMove,
  deleteBlock,
  duplicateBlock,
  isList,
  moveBlock,
} from './blockOps';
import { dragBlock, grippedBlock } from './dropBlock';

interface Hover {
  pos: number;
  /** Page coordinates: the grip lives in the body, outside the editor's own DOM. */
  top: number;
  left: number;
}

const HANDLE = 24;

/** The item of the list at `pos` that is at that height, in the innermost list with several, or the list. */
function itemAt(
  view: EditorView,
  pos: number,
  y: number,
): { pos: number; list: HTMLElement } | null {
  const list = view.nodeDOM(pos);
  const node = view.state.doc.nodeAt(pos);
  if (!node || !isList(node) || !(list instanceof HTMLElement)) return null;
  let found: { pos: number; list: HTMLElement } | null = null;
  node.forEach((item, offset) => {
    const dom = view.nodeDOM(pos + 1 + offset);
    // Between two items, it is the one above.
    if (!(dom instanceof HTMLElement) || dom.getBoundingClientRect().top > y) return;
    found = node.childCount > 1 ? { pos: pos + 1 + offset, list } : null;
    item.forEach((inner, at) => {
      const start = pos + 2 + offset + at;
      const box = isList(inner) && view.nodeDOM(start);
      if (!(box instanceof HTMLElement)) return;
      const { top, bottom } = box.getBoundingClientRect();
      if (y >= top && y <= bottom) found = itemAt(view, start, y) ?? found;
    });
  });
  return found;
}

/** The element EditorContent mounts the editor into; it exists only after the first paint. */
function useEditorHost(editor: Editor | null): HTMLElement | null {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!editor) return;
    let frame = 0;
    const find = () => {
      const el = editor.isDestroyed ? null : editor.view.dom.parentElement;
      if (el) setHost(el);
      else frame = requestAnimationFrame(find);
    };
    find();
    return () => cancelAnimationFrame(frame);
  }, [editor]);
  return host;
}

/**
 * A grip to the left of the block under the pointer, or of the item in a list of several: drag it to move
 * the block, click it for a small menu (duplicate, move, delete).
 */
export function BlockHandle() {
  const { editor } = useCurrentEditor();
  const [hover, setHover] = useState<Hover | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const host = useEditorHost(editor);
  const frozen = useRef(false);
  const pressed = useRef(false);
  const handle = useRef<HTMLDivElement>(null);
  frozen.current = menuOpen || dragging;

  const locate = useCallback(
    (clientY: number) => {
      if (!editor || editor.isDestroyed) return;
      const { view } = editor;
      const box = view.dom.getBoundingClientRect();
      const style = getComputedStyle(view.dom);
      const left = box.left + parseFloat(style.paddingLeft) + 1;
      const found = view.posAtCoords({ left, top: clientY });
      if (!found) return setHover(null);
      const block = blockAt(view.state.doc, found.inside >= 0 ? found.inside : found.pos);
      if (!block) return setHover(null);
      const item = itemAt(view, block.pos, clientY);
      const pos = item?.pos ?? block.pos;
      const dom = view.nodeDOM(pos);
      if (!(dom instanceof HTMLElement) || !host) return setHover(null);
      const rect = dom.getBoundingClientRect();
      // Some blocks hang a control in the gutter (a toggle's disclosure button); sit left of it.
      const gutter = dom.querySelector(
        ':scope > .dc-toggle-button, :scope > [data-gutter-control]',
      );
      // An item's bullet or number is in the room that the list leaves for it.
      const side = (item?.list ?? dom).getBoundingClientRect().left;
      const edge = gutter ? Math.min(side, gutter.getBoundingClientRect().left) : side;
      if (clientY < rect.top - 12 || clientY > rect.bottom + 12) return setHover(null);
      const line = parseFloat(getComputedStyle(dom).lineHeight);
      const lineBox = Number.isFinite(line) ? Math.min(line, rect.height) : 24;
      setHover({
        pos,
        top: rect.top + scrollY + Math.max(0, (lineBox - HANDLE) / 2),
        // In a narrow window the page has less room beside its text than the grip needs.
        left: Math.max(2, edge - HANDLE - 4) + scrollX,
      });
    },
    [editor, host],
  );

  useEffect(() => {
    if (!host) return;
    const onResize = () => {
      if (!frozen.current) setHover(null);
    };
    const onMove = (e: PointerEvent) => {
      if (!frozen.current && !pressed.current) locate(e.clientY);
    };
    const onLeave = (e: PointerEvent) => {
      if (frozen.current || pressed.current) return;
      const to = e.relatedTarget;
      if (to instanceof Node && (host.contains(to) || handle.current?.contains(to))) return;
      setHover(null);
    };
    host.addEventListener('pointermove', onMove);
    host.addEventListener('pointerleave', onLeave);
    addEventListener('resize', onResize);
    return () => {
      host.removeEventListener('pointermove', onMove);
      host.removeEventListener('pointerleave', onLeave);
      removeEventListener('resize', onResize);
    };
  }, [host, locate]);

  // An edit can move the block; hide the grip until the pointer moves again.
  useEffect(() => {
    if (!editor) return;
    const onUpdate = () => {
      if (!frozen.current) setHover(null);
    };
    editor.on('update', onUpdate);
    return () => {
      editor.off('update', onUpdate);
    };
  }, [editor]);

  if (!editor || !host || !hover) return null;

  const onDragStart = (e: DragEvent<HTMLButtonElement>) => {
    const { view } = editor;
    const block = blockFrom(view.state.doc, hover.pos);
    if (!block) return;
    const sel = NodeSelection.create(view.state.doc, block.pos);
    view.dispatch(view.state.tr.setSelection(sel));
    const slice = sel.content();
    // Made in a document that is not shown: in this one, a picture would be asked for by the address in
    // the file, which leads nowhere from this page.
    const apart = document.implementation.createHTMLDocument();
    const wrap = apart.createElement('div');
    wrap.append(
      DOMSerializer.fromSchema(view.state.schema).serializeFragment(slice.content, {
        document: apart,
      }),
    );
    e.dataTransfer.clearData();
    e.dataTransfer.setData('text/html', wrap.innerHTML);
    e.dataTransfer.setData('text/plain', block.node.textContent);
    e.dataTransfer.effectAllowed = 'copyMove';
    const dom = view.nodeDOM(block.pos);
    if (dom instanceof HTMLElement) e.dataTransfer.setDragImage(dom, 0, 0);
    // ProseMirror's own drop handler moves the dragged node when `view.dragging` is set.
    (view as unknown as { dragging: unknown }).dragging = { slice, move: true, node: sel };
    dragBlock(view);
    setDragging(true);
  };

  const run = (fn: () => void) => () => {
    fn();
    setMenuOpen(false);
    setHover(null);
  };

  return createPortal(
    <div
      ref={handle}
      className="dc-block-handle"
      style={{ top: hover.top, left: hover.left }}
      data-dragging={dragging || undefined}
      onPointerLeave={(e) => {
        if (frozen.current || pressed.current) return;
        if (e.relatedTarget instanceof Node && host.contains(e.relatedTarget)) return;
        setHover(null);
      }}
    >
      <button
        type="button"
        className="dc-block-grip"
        aria-label="Block actions"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        data-state={menuOpen ? 'open' : 'closed'}
        title="Drag to move, click for actions"
        draggable
        onPointerDown={() => {
          // Hold the grip on this block while a drag may start.
          pressed.current = true;
        }}
        onPointerUp={() => {
          pressed.current = false;
        }}
        onClick={() => setMenuOpen((o) => !o)}
        onDragStart={onDragStart}
        onDragEnd={() => {
          pressed.current = false;
          dragBlock(null);
          // One that was let go where it can not land is not left selected.
          const { state, dispatch } = editor.view;
          const { selection, doc, tr } = state;
          const block = grippedBlock(selection);
          if (block) dispatch(tr.setSelection(besideMoved(doc, block.from)));
          // The grip had the keys, and it goes.
          editor.view.focus();
          setDragging(false);
          setHover(null);
        }}
      >
        <GripVertical size={16} aria-hidden="true" />
      </button>
      {/* The menu opens on click rather than on press, so a press stays free to start a drag. */}
      <DropdownMenu.Root open={menuOpen} onOpenChange={setMenuOpen} modal={false}>
        <DropdownMenu.Trigger asChild>
          <span className="dc-block-menu-anchor" aria-hidden="true" tabIndex={-1} />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            className="dc-menu"
            side="left"
            align="start"
            sideOffset={6}
            aria-label="Block actions"
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              editor.commands.focus(undefined, { scrollIntoView: false });
            }}
          >
            <MenuItem
              icon={<Copy size={15} aria-hidden="true" />}
              onSelect={run(() => duplicateBlock(editor, hover.pos))}
            >
              Duplicate
            </MenuItem>
            <MenuItem
              icon={<ArrowUp size={15} aria-hidden="true" />}
              shortcut="Mod-Shift-↑"
              disabled={!canMove(editor, -1, hover.pos)}
              onSelect={run(() => moveBlock(editor, -1, hover.pos))}
            >
              Move up
            </MenuItem>
            <MenuItem
              icon={<ArrowDown size={15} aria-hidden="true" />}
              shortcut="Mod-Shift-↓"
              disabled={!canMove(editor, 1, hover.pos)}
              onSelect={run(() => moveBlock(editor, 1, hover.pos))}
            >
              Move down
            </MenuItem>
            <MenuSeparator />
            <MenuItem
              icon={<Trash2 size={15} aria-hidden="true" />}
              onSelect={run(() => deleteBlock(editor, hover.pos))}
            >
              Delete
            </MenuItem>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>,
    document.body,
  );
}
