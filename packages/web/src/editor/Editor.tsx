import { createContext, useContext, useLayoutEffect, useMemo, type ReactNode } from 'react';
import { EditorContent, EditorContext, useCurrentEditor, useEditor } from '@tiptap/react';
import type { AnyExtension } from '@tiptap/core';
import { canvasExtensions, withFeatures } from './extensions';
import { goOnWith } from '../lib/earlierSteps';
import type { DocSession } from '../lib/session';
import { localUser } from '../lib/user';
import { useConnection } from '../lib/useSession';

const SessionContext = createContext<DocSession | null>(null);

/** How far from the window's edges the cursor is kept, in px: past the bars as tall as they are now. */
const SCROLL_ROOM = {
  get top() {
    const bar = document.querySelector('.dc-topbar');
    return (bar?.getBoundingClientRect().bottom ?? 48) + 24;
  },
  get bottom() {
    const bar = document.querySelector('.dc-review-bar');
    return bar?.checkVisibility() ? innerHeight - bar.getBoundingClientRect().top + 16 : 56;
  },
  left: 5,
  right: 5,
};

/**
 * Before each update React saves the selection of the element that has the focus, and for an editable one it
 * walks all that is in it, several times a key: 18 ms in a document of 125,000 words. The editor looks after
 * its own selection, so React is not told that it is editable. The attribute stays as it is.
 */
function leaveSelectionTo(page: HTMLElement): void {
  Object.defineProperty(page, 'contentEditable', {
    configurable: true,
    get: () => (page.getAttribute('contenteditable') === 'false' ? 'false' : 'inherit'),
    set: (value: string) => page.setAttribute('contenteditable', value),
  });
}

/** The open document's session (Y.Doc, provider, awareness). */
export function useSession(): DocSession {
  const session = useContext(SessionContext);
  if (!session) throw new Error('useSession outside <EditorRoot>');
  return session;
}

interface Props {
  session: DocSession;
  /** Feature extensions that add behaviour or node views, never schema. */
  extensions?: AnyExtension[];
  children: ReactNode;
}

/** Creates the editor for a session and provides it, with the session, to everything inside. */
export function EditorRoot({ session, extensions = [], children }: Props) {
  const editor = useEditor(
    {
      extensions: withFeatures(canvasExtensions(session, localUser()), extensions),
      editorProps: {
        // Clear of the top bar and the status bar, which lie over the page.
        scrollThreshold: SCROLL_ROOM,
        scrollMargin: SCROLL_ROOM,
        attributes: {
          class: 'dc-prose',
          // A multi-line text box, so the pickers can point at their options from it while it keeps
          // focus (aria-activedescendant is allowed on a textbox, aria-expanded is not).
          role: 'textbox',
          'aria-multiline': 'true',
          'aria-label': 'Document',
          spellcheck: 'true',
        },
      },
      immediatelyRender: true,
      shouldRerenderOnTransaction: false,
    },
    [session],
  );
  useLayoutEffect(() => leaveSelectionTo(editor.view.dom), [editor]);
  useLayoutEffect(() => {
    session.editor = editor;
    goOnWith(editor, session.ydoc, session.earlier.splice(0));
  }, [session, editor]);
  const value = useMemo(() => ({ editor }), [editor]);
  return (
    <SessionContext.Provider value={session}>
      <EditorContext.Provider value={value}>{children}</EditorContext.Provider>
    </SessionContext.Provider>
  );
}

/**
 * The page itself: the editable document at reading width. Until the document has come there is nothing
 * to write in, as words written then would stand before it.
 */
export function Page() {
  const { editor } = useCurrentEditor();
  const { status, synced } = useConnection();
  return (
    <>
      {!synced && (
        <p className="dc-page-waiting" data-status={status}>
          {status === 'offline'
            ? 'To start the canvas again, ask in Claude Code to open this document.'
            : 'Opening the document'}
        </p>
      )}
      <EditorContent editor={editor} className="dc-page" inert={!synced} />
    </>
  );
}
