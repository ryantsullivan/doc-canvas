import { DocSession } from './session';

/** Documents the person has left with words that are not saved yet, by path. They go once they are. */
const kept = new Map<string, DocSession>();
let paths: readonly string[] = [];
const listeners = new Set<() => void>();

/** Asks before the tab closes, while words in it are nowhere else. */
export function askBeforeLeaving(e: BeforeUnloadEvent): void {
  e.preventDefault();
  e.returnValue = '';
}

/** Its own listener, as the open document takes `askBeforeLeaving` away when it has nothing to ask. */
const askForKept = (e: BeforeUnloadEvent) => askBeforeLeaving(e);

function changed(): void {
  paths = [...kept.keys()];
  if (kept.size) addEventListener('beforeunload', askForKept);
  else removeEventListener('beforeunload', askForKept);
  for (const fn of listeners) fn();
}

export function subscribeKept(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The documents that are kept, the first left first. */
export const keptPaths = (): readonly string[] => paths;

/** Opens a document, or goes on with it as the person left it when it is not saved yet. */
export function openSession(path: string, onReplaced: (next: DocSession) => void): DocSession {
  const session = kept.get(path);
  if (!session) return new DocSession(path, onReplaced);
  kept.delete(path);
  session.onReplaced = onReplaced;
  changed();
  return session;
}

/** Ends a document that is no longer shown, once all that was written in it is saved. */
export function leaveSession(session: DocSession): void {
  if (!session.getSnapshot().hasUnsyncedEdits) return session.destroy();
  const { path } = session;
  session.editor = null;
  session.onReplaced = keep;
  keep(session);

  function keep(next: DocSession): void {
    kept.set(path, next);
    changed();
    const stop = next.subscribe(look);
    look();

    function look(): void {
      if (kept.get(path) !== next) return stop();
      const { synced, hasUnsyncedEdits } = next.getSnapshot();
      if (!synced || hasUnsyncedEdits) return;
      stop();
      void next.acknowledged().then(() => {
        if (kept.get(path) !== next) return;
        kept.delete(path);
        changed();
        next.destroy();
      });
    }
  }
}
