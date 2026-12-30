import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { Editor } from '@tiptap/core';
import { Toolbar, ToolbarButton, ToolbarSeparator } from '@canvas/design';
import { MessageSquare, Sparkles } from '@canvas/design/icons';
import { runCommand, useCommands } from '../../lib/commands';
import { useHistoryUi } from '../history/store';
import { rovingKeys } from '../menus/rovingKeys';
import { placeBar, type Place } from './placeBar';

/**
 * The toolbar of a selected picture, chart, diagram or embed: what is special to it (`children`), then
 * Comment and Ask Claude. It stands beside the block and not in it, clear of the words around it.
 */
export function BlockBar({
  editor,
  name,
  children,
}: {
  editor: Editor;
  /** "Image", "Chart". */
  name: string;
  children?: ReactNode;
}) {
  const marker = useRef<HTMLSpanElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<Place | null>(null);
  const commands = useCommands();
  // Beside a panel that lies over the page, also when it opens later.
  const panel = useHistoryUi().open;
  const key = (id: string) => commands.find((c) => c.id === id)?.shortcut;

  useLayoutEffect(() => {
    const block = marker.current?.closest<HTMLElement>('figure');
    if (!block || !bar.current) return;
    let frame = 0;
    const put = () => setPlace(bar.current ? placeBar(block, bar.current) : null);
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(put);
    };
    put();
    const observer = new ResizeObserver(later);
    observer.observe(block);
    observer.observe(bar.current);
    editor.on('transaction', later);
    addEventListener('scroll', later, true);
    addEventListener('resize', later);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      editor.off('transaction', later);
      removeEventListener('scroll', later, true);
      removeEventListener('resize', later);
    };
  }, [editor, panel]);

  // The keys were on the bar as its block went, or was let go of: they go back to the page.
  useEffect(() => {
    const at = bar.current;
    return () => {
      if (at?.contains(document.activeElement) && !editor.isDestroyed) editor.view.focus();
    };
  }, [editor]);

  return (
    <>
      <span ref={marker} hidden />
      {createPortal(
        <div
          className="dc-block-bar"
          role="region"
          aria-label={`${name} tools`}
          style={place ? { top: place.top, left: place.left } : { visibility: 'hidden' }}
        >
          <Toolbar
            ref={bar}
            role="toolbar"
            aria-label={name}
            aria-orientation="horizontal"
            // The block stays selected, with the keys on it.
            onMouseDown={(e) => e.preventDefault()}
            onDoubleClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => rovingKeys(e, bar.current, editor)}
          >
            {children}
            {children && <ToolbarSeparator />}
            <ToolbarButton
              label="Comment"
              shortcut={key('comment.add')}
              onClick={() => runCommand('comment.add', editor)}
            >
              <MessageSquare size={15} strokeWidth={2} aria-hidden="true" />
            </ToolbarButton>
            <ToolbarButton
              label="Ask AI"
              shortcut={key('claude.ask')}
              wide
              tone="claude"
              onClick={() => runCommand('claude.ask', editor)}
            >
              <Sparkles size={15} strokeWidth={2} aria-hidden="true" />
              <span>Ask AI</span>
            </ToolbarButton>
          </Toolbar>
        </div>,
        document.body,
      )}
    </>
  );
}
