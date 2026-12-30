import { useEffect, useRef } from 'react';
import { useCurrentEditor, useEditorState } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import type { Editor } from '@tiptap/core';
import type { EditorState } from '@tiptap/pm/state';
import { Copy, PencilLine, Unlink } from '@canvas/design/icons';
import { Toolbar, ToolbarButton, ToolbarSeparator } from '@canvas/design';
import { useSession } from '../../editor/Editor';
import { announce } from '../../lib/announce';
import { notify } from '../../lib/notice';
import { canOpenLink, openLink } from '../navigation/links/openLink';
import { rovingKeys } from './rovingKeys';
import { LinkEditor } from './linkEditor';
import { changeLink } from './links';
import { getMenus, setMenus, useMenus } from './store';

const LINK_CARD_KEY = 'dcLinkCard';

/** Shown while the cursor rests in a link; a selection has the bubble toolbar instead. */
function shouldShowLinkCard({
  editor,
  state,
  element,
}: {
  editor: Editor;
  state: EditorState;
  element: HTMLElement;
}): boolean {
  if (!editor.isEditable || !state.selection.empty || !editor.isActive('link')) return false;
  return editor.view.hasFocus() || element.contains(document.activeElement);
}

/** Turns the card of the link the cursor is in to its address field. */
export function editLinkAtCursor(editor: Editor): boolean {
  if (!editor.state.selection.empty || !editor.isActive('link')) return false;
  setMenus({ linkCard: true });
  return true;
}

/** Where a link goes, under the link the cursor is in, with what can be done with it. */
export function LinkCard() {
  const { editor } = useCurrentEditor();
  // Back in the page, whichever link the cursor is in now, the address field is done with.
  useEffect(() => {
    if (!editor) return;
    const done = () => {
      if (getMenus().linkCard) setMenus({ linkCard: false });
    };
    editor.on('focus', done);
    return () => {
      editor.off('focus', done);
    };
  }, [editor]);
  if (!editor) return null;
  return (
    <BubbleMenu
      editor={editor}
      pluginKey={LINK_CARD_KEY}
      shouldShow={shouldShowLinkCard}
      className="dc-bubble"
      // At once, so that Mod-K finds the card on the page and its field can take the focus.
      updateDelay={0}
      options={{
        placement: 'bottom-start',
        offset: 6,
        flip: true,
        shift: { padding: 8 },
        onHide: () => {
          if (getMenus().linkCard) setMenus({ linkCard: false });
        },
      }}
    >
      <Card editor={editor} />
    </BubbleMenu>
  );
}

function Card({ editor }: { editor: Editor }) {
  const from = useSession().path;
  const barRef = useRef<HTMLDivElement>(null);
  const href = useEditorState({
    editor,
    selector: ({ editor: e }) => (e.getAttributes('link').href as string | undefined) ?? '',
  });
  const { linkCard: editing } = useMenus();
  // The card is placed before its contents are drawn: measure again once they are.
  useEffect(() => {
    if (href && !editor.isDestroyed)
      editor.view.dispatch(editor.state.tr.setMeta(LINK_CARD_KEY, 'updatePosition'));
  }, [editor, href, editing]);
  if (!href) return null;
  if (editing) return <LinkEditor editor={editor} onDone={() => setMenus({ linkCard: false })} />;
  const opens = canOpenLink(from, href);
  const shown = href.replace(/^(https?:\/\/|mailto:)/i, '').replace(/\/$/, '');

  const copy = () => {
    // A path between docs means nothing elsewhere, but it is what the other doc's link would say.
    navigator.clipboard.writeText(href).then(
      () => notify('Link copied.'),
      () => notify('The link could not be copied.'),
    );
    editor.commands.focus();
  };
  const remove = () => {
    changeLink(editor, null);
    announce('Link removed.');
  };

  return (
    <Toolbar
      ref={barRef}
      role="toolbar"
      aria-label="Link"
      aria-orientation="horizontal"
      onMouseDown={(e) => e.preventDefault()}
      onKeyDown={(e) => rovingKeys(e, barRef.current, editor)}
    >
      {opens ? (
        <button
          type="button"
          className="dc-link-target"
          title={href}
          aria-label={`Open ${shown}`}
          onClick={() => openLink(from, href)}
        >
          <span>{shown}</span>
        </button>
      ) : (
        <span className="dc-link-target" title={href}>
          <span>{shown}</span>
        </span>
      )}
      <ToolbarSeparator />
      <ToolbarButton label="Copy link" onClick={copy}>
        <Copy size={16} aria-hidden="true" />
      </ToolbarButton>
      <ToolbarButton label="Edit link" shortcut="Mod-K" onClick={() => editLinkAtCursor(editor)}>
        <PencilLine size={16} aria-hidden="true" />
      </ToolbarButton>
      <ToolbarButton label="Remove link" onClick={remove}>
        <Unlink size={16} aria-hidden="true" />
      </ToolbarButton>
    </Toolbar>
  );
}
