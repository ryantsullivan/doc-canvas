import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { AnyExtension } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { flushSync } from 'react-dom';
import type { DocSession } from '../lib/session';
import { leaveSession, openSession } from '../lib/openSessions';
import { EditorRoot } from '../editor/Editor';
import { Shell } from './Shell';
import { MissingDoc, Workspace, stayInPage } from './Workspace';
import { ClaudeWorking } from '../features/presence';
import { CommentsUi } from '../features/comments';
import { SuggestedSigns, Suggestions } from '../features/suggestions';
import { blockExtensions } from '../features/blocks';
import { findStore, navigationExtensions } from '../features/navigation';
import { historyUi } from '../features/history';
import { keepMode } from '../features/suggestions/store';
import { factsExtension } from '../features/facts';
import { menusExtensions } from '../features/menus';

function docFromUrl(): string | null {
  return new URLSearchParams(location.search).get('doc');
}

export function App() {
  const [path, setPath] = useState(docFromUrl);
  useEffect(keepMode, [path]);

  useEffect(() => {
    const onPop = () => setPath(docFromUrl());
    addEventListener('popstate', onPop);
    document.addEventListener('click', stayInPage);
    return () => {
      removeEventListener('popstate', onPop);
      document.removeEventListener('click', stayInPage);
    };
  }, []);

  if (!path) return <Workspace />;
  return <DocView key={path} path={path} />;
}

function DocView({ path }: { path: string }) {
  const [session, setSession] = useState<DocSession | null>(null);
  useEffect(() => {
    let current = openSession(path, (next) => {
      const keepPlace = placeIn(current);
      current = next;
      // At once, so that no key falls between the two.
      flushSync(() => setSession(next));
      keepPlace(next);
    });
    setSession(current);
    return () => {
      leaveSession(current);
      // The panel, an earlier version and what was looked for belong to this document.
      historyUi.set({ open: false, viewing: null });
      findStore.set({ open: false });
    };
  }, [path]);

  /** Behaviour and node views the features add to the editor (never schema). */
  const extensions = useMemo(
    () =>
      session
        ? [
            ...blockExtensions(path),
            ...menusExtensions(),
            ...navigationExtensions(session),
            Suggestions,
            SuggestedSigns,
            CommentsUi,
            factsExtension(session),
            ClaudeWorking.configure({ awareness: session.provider.awareness }),
          ]
        : [],
    [path, session],
  );

  if (!session) return null;
  return <OpenDoc key={session.ydoc.guid} session={session} extensions={extensions} />;
}

/** Where a place in `doc` is in `now`: in the same block, also when others changed the ones before. */
function samePlace(doc: PMNode, now: PMNode, pos: number): number {
  const $pos = doc.resolve(pos);
  let place = Math.min(pos, now.content.size);
  if (!$pos.depth) return place;
  const block = $pos.node(1);
  let nearest = Infinity;
  now.forEach((node, offset, index) => {
    const away = Math.abs(index - $pos.index(0));
    if (away >= nearest || node.type.name !== block.type.name) return;
    if (node.nodeSize !== block.nodeSize || node.textContent !== block.textContent) return;
    nearest = away;
    place = offset + pos - $pos.before(1);
  });
  return place;
}

/** Remembers where the person is in a document, to put them there in the session that takes over. */
function placeIn({ editor }: DocSession): (next: DocSession) => void {
  const top = scrollY;
  const isTyping = editor?.isFocused ?? false;
  const doc = editor?.state.doc;
  const selection = editor?.state.selection;
  return (next) => {
    const now = next.editor?.state.doc;
    if (doc && selection && now) {
      const at = (pos: number) => samePlace(doc, now, pos);
      next.editor?.commands.setTextSelection({ from: at(selection.from), to: at(selection.to) });
    }
    if (isTyping) next.editor?.view.focus();
    scrollTo({ top, behavior: 'instant' });
  };
}

function OpenDoc({ session, extensions }: { session: DocSession; extensions: AnyExtension[] }) {
  const { missing, problem } = useSyncExternalStore(session.subscribe, session.getSnapshot);
  if (missing)
    return <MissingDoc path={session.path} problem={problem} onMade={() => session.retry()} />;
  return (
    <EditorRoot session={session} extensions={extensions}>
      <Shell />
    </EditorRoot>
  );
}
