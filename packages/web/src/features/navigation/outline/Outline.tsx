import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { Popover } from 'radix-ui';
import { Copy, CornerDownRight, ListTree, Pilcrow, Sparkles } from '@canvas/design/icons';
import { picture } from '../../menus/icons';
import { useCurrentEditor, useEditorState } from '@tiptap/react';
import type { Editor } from '@tiptap/core';
import { IconButton } from '@canvas/design';
import { onContextMenu, type ContextMenuSpec } from '../../../lib/contextMenu';
import { runCommand } from '../../../lib/commands';
import { notify } from '../../../lib/notice';
import { markdownOf } from '../clipboard/clipboardExtension';
import { sectionRange, sectionSelection } from '../../contextMenu/place';
import { createStore, prefersReducedMotion, useStore } from '../store';
import { headingsOf, indentLevels, sameHeading, type OutlineHeading } from './headings';

const STORAGE = 'doc-canvas:outline-hidden';
export const outlineStore = createStore({
  hidden: typeof localStorage !== 'undefined' && localStorage.getItem(STORAGE) === '1',
});

export function toggleOutline(): boolean {
  const hidden = !outlineStore.get().hidden;
  outlineStore.set({ hidden });
  try {
    localStorage.setItem(STORAGE, hidden ? '1' : '0');
  } catch {
    // Private windows may refuse storage; the choice then lasts for this page only.
  }
  return hidden;
}

/** Where they are is looked up when it is needed: it is another place after each key. */
const same = (a: OutlineHeading[], b: OutlineHeading[] | null) =>
  !!b &&
  a.length === b.length &&
  a.every((h, i) => h.text === b[i]?.text && h.level === b[i]?.level);

/** How far below the top of the window a heading counts as the section being read. */
const READING_LINE = 120;

function headingDom(editor: Editor, pos: number): HTMLElement | null {
  const dom = editor.view.nodeDOM(pos);
  return dom instanceof HTMLElement ? dom : null;
}

const atEnd = () => innerHeight + scrollY >= document.documentElement.scrollHeight - 2;

function useActiveHeading(editor: Editor | null, list: OutlineHeading[]) {
  const [active, setActive] = useState(-1);
  useEffect(() => {
    if (!editor || list.length < 2) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const headings = headingsOf(editor.state.doc);
      let current = 0;
      headings.forEach((h, i) => {
        const dom = headingDom(editor, h.pos);
        if (dom && dom.getBoundingClientRect().top <= READING_LINE) current = i;
      });
      // At the very end of the page the last section is the one in view, even if it is short.
      if (atEnd()) {
        const lastVisible = headings.findLastIndex((h) => {
          const r = headingDom(editor, h.pos)?.getBoundingClientRect();
          return r && r.top < innerHeight;
        });
        // Of those, the one the cursor is in: a short page shows all of them at once.
        const { head } = editor.state.selection;
        const own = headings.findLastIndex((h) => h.pos < head);
        if (lastVisible > current)
          current = own >= current && own < lastVisible ? own : lastVisible;
      }
      setActive(current);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    // The cursor counts only at the end of the page.
    const moved = () => {
      if (atEnd()) schedule();
    };
    // What is written above a heading moves it. In a long document each measure takes a while.
    let settled: ReturnType<typeof setTimeout> | undefined;
    const changed = () => {
      clearTimeout(settled);
      settled = setTimeout(schedule, 150);
    };
    measure();
    editor.on('update', changed);
    addEventListener('scroll', schedule, { passive: true });
    addEventListener('resize', schedule);
    editor.on('selectionUpdate', moved);
    return () => {
      clearTimeout(settled);
      editor.off('update', changed);
      editor.off('selectionUpdate', moved);
      cancelAnimationFrame(frame);
      removeEventListener('scroll', schedule);
      removeEventListener('resize', schedule);
    };
  }, [editor, list]);
  return [active, setActive] as const;
}

/**
 * The doc's table of contents in the left rail: headings indented by level, the section in view
 * marked, and a click (or Enter) moves there with the cursor at the heading's start.
 */
export function Outline() {
  const { editor } = useCurrentEditor();
  const { hidden } = useStore(outlineStore);
  const headings = useEditorState({
    editor,
    selector: ({ editor: e }) => (e ? headingsOf(e.state.doc) : []),
    equalityFn: same,
  });
  const [active, setActive] = useActiveHeading(editor, headings ?? []);
  const [open, setOpen] = useState(false);

  // In a long outline, the section being read stays in sight. Only the outline scrolls, never the page.
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const box = nav.current;
    const item = box?.querySelector<HTMLElement>('[aria-current]');
    if (!box || !item || box.matches(':hover') || box.contains(document.activeElement)) return;
    const seen = box.getBoundingClientRect();
    const at = item.getBoundingClientRect();
    if (at.top >= seen.top && at.bottom <= seen.bottom) return;
    box.scrollTop += at.top - seen.top - (seen.height - at.height) / 2;
  }, [active]);

  const go = useCallback(
    (h: OutlineHeading, i: number) => {
      if (!editor) return;
      setActive(i);
      setOpen(false);
      headingDom(editor, h.pos)?.scrollIntoView({
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
        block: 'start',
      });
      editor
        .chain()
        .setTextSelection(h.pos + 1)
        .focus(undefined, { scrollIntoView: false })
        .run();
    },
    [editor, setActive],
  );

  /** Actions on a heading and everything under it. */
  const menu = (chosen: OutlineHeading): ContextMenuSpec => {
    // The page may have changed while the menu was open: find the heading where it is now.
    const onSection = (act: (e: Editor, h: OutlineHeading, i: number) => void) => () => {
      if (!editor) return;
      const now = headingsOf(editor.state.doc);
      const h = sameHeading(now, chosen);
      if (h) act(editor, h, now.indexOf(h));
      else notify('That heading is no longer in the document.');
    };
    const select = (e: Editor, h: OutlineHeading) => {
      const section = sectionSelection(e.state.doc, h.pos);
      if (!section) return;
      setOpen(false);
      headingDom(e, h.pos)?.scrollIntoView({ block: 'start' });
      e.view.dispatch(e.state.tr.setSelection(section));
      e.view.focus();
    };
    const copy = (e: Editor, h: OutlineHeading) => {
      const range = sectionRange(e.state.doc, h.pos);
      if (!range) return;
      void navigator.clipboard.writeText(markdownOf(e, range)).then(
        () => notify('Copied the section as Markdown.'),
        () => notify('The browser did not allow copying.'),
      );
    };
    return {
      label: 'Section actions',
      sections: [
        [
          {
            label: 'Go to this section',
            icon: picture(CornerDownRight),
            run: onSection((_, h, i) => go(h, i)),
          },
          { label: 'Select this section', icon: picture(Pilcrow), run: onSection(select) },
        ],
        [
          { label: 'Copy as Markdown', icon: picture(Copy), run: onSection(copy) },
          {
            label: 'Ask AI about this section',
            icon: picture(Sparkles),
            run: onSection((e, h) => {
              select(e, h);
              runCommand('claude.ask', e);
            }),
          },
        ],
      ],
    };
  };

  if (!editor || hidden || !headings || headings.length < 2) return null;
  const indents = indentLevels(headings);
  const list = (
    <ol className="dc-outline-list">
      {headings.map((h, i) => (
        <li key={i} style={{ '--outline-indent': indents[i] } as CSSProperties}>
          <button
            type="button"
            className="dc-outline-item"
            data-level={h.level}
            aria-current={i === active ? 'location' : undefined}
            title={h.text.length > 40 ? h.text : undefined}
            onClick={() => go(headingsOf(editor.state.doc)[i] ?? h, i)}
            onContextMenu={(e) =>
              onContextMenu(e, () => menu(headingsOf(editor.state.doc)[i] ?? h))
            }
          >
            {h.text}
          </button>
        </li>
      ))}
    </ol>
  );

  return (
    <>
      <nav ref={nav} className="dc-outline" aria-label="Table of contents">
        <p className="dc-outline-heading">On this page</p>
        {list}
      </nav>
      <div className="dc-outline-compact">
        <Popover.Root open={open} onOpenChange={setOpen}>
          <Popover.Trigger asChild>
            <IconButton label="Table of contents" size="sm">
              <ListTree size={16} aria-hidden="true" />
            </IconButton>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              className="dc-outline-popover"
              side="bottom"
              align="start"
              sideOffset={6}
              aria-label="Table of contents"
            >
              <nav aria-label="Table of contents">{list}</nav>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      </div>
    </>
  );
}
