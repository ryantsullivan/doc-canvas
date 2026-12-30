import { useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/core';
import { Check, Link, Unlink } from '@canvas/design/icons';
import { Tooltip } from '@canvas/design';
import { announce } from '../../lib/announce';
import { domRange } from '../../lib/domRange';
import { changeLink, linksIn, normalizeHref } from './links';

export function LinkEditor({ editor, onDone }: { editor: Editor; onDone: () => void }) {
  const existing = (editor.getAttributes('link').href as string | undefined) ?? '';
  // Someone else may change the link while this is open.
  const [opened] = useState(existing);
  const [value, setValue] = useState(existing);
  const [invalid, setInvalid] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let frame = 0;
    const until = performance.now() + 1000;
    // Its bubble may join the page a moment after this field is made; only then can it take focus.
    const take = () => {
      const field = input.current;
      if (field?.isConnected) {
        field.focus();
        field.select();
      } else if (performance.now() < until) frame = requestAnimationFrame(take);
    };
    take();
    return () => cancelAnimationFrame(frame);
  }, []);

  // The field has the keys, so the page no longer shows which words were picked.
  useEffect(() => {
    const { view, state } = editor;
    const { from, to } = state.selection;
    if (from === to || typeof Highlight === 'undefined') return;
    CSS.highlights.set('dc-picked', new Highlight(domRange(view, from, to)));
    return () => void CSS.highlights.delete('dc-picked');
  }, [editor]);

  const close = () => {
    onDone();
    editor.commands.focus();
  };
  const remove = () => {
    onDone();
    changeLink(editor, null);
    announce('Link removed.');
  };
  const apply = () => {
    // Left as it was: nothing to do, except over a longer selection, where it spreads to all of it.
    if (opened && value === opened) {
      if (editor.state.selection.empty || linksIn(editor).size !== 1) return close();
      onDone();
      return changeLink(editor, existing);
    }
    const href = normalizeHref(value);
    if (!href) {
      if (existing && !value.trim()) return remove();
      setInvalid(true);
      return;
    }
    // A scheme the page does not follow, such as `file:`.
    if (!editor.can().setLink({ href })) return setInvalid(true);
    onDone();
    changeLink(editor, href);
    announce(existing ? 'Link updated.' : 'Link added.');
  };

  return (
    <form
      className="dc-bubble-bar dc-link-editor"
      aria-label={existing ? 'Edit link' : 'Add link'}
      onSubmit={(e) => {
        e.preventDefault();
        apply();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          close();
        }
      }}
    >
      <Link size={15} className="dc-link-icon" aria-hidden="true" />
      <input
        ref={input}
        className="dc-link-input"
        type="text"
        inputMode="url"
        aria-label="Link address"
        aria-invalid={invalid || undefined}
        placeholder="Paste or type a link"
        value={value}
        spellCheck={false}
        onChange={(e) => {
          setValue(e.target.value);
          setInvalid(false);
        }}
      />
      <Tooltip content="Apply" shortcut="Enter" side="top">
        <button type="submit" className="dc-bubble-button" aria-label="Apply link">
          <Check size={16} aria-hidden="true" />
        </button>
      </Tooltip>
      {existing && (
        <Tooltip content="Remove link" side="top">
          <button
            type="button"
            className="dc-bubble-button"
            aria-label="Remove link"
            onClick={remove}
          >
            <Unlink size={16} aria-hidden="true" />
          </button>
        </Tooltip>
      )}
    </form>
  );
}
