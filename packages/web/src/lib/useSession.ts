import { useSyncExternalStore } from 'react';
import { useSession } from '../editor/Editor';
import type { SessionSnapshot } from './session';

/** The open doc's connection state, re-rendering when it changes. */
export function useConnection(): SessionSnapshot {
  const session = useSession();
  return useSyncExternalStore(session.subscribe, session.getSnapshot);
}

/** Whether the file was moved or deleted outside the canvas, so that nothing is saved. */
export const useGone = (): boolean => useMetaFlag('gone');

/** Whether the file was saved as other than UTF-8 while it was open, so that nothing is saved. */
export const useNotUtf8 = (): boolean => useMetaFlag('notUtf8');

function useMetaFlag(key: 'gone' | 'notUtf8'): boolean {
  const { meta } = useSession();
  return useSyncExternalStore(
    (changed) => {
      meta.observe(changed);
      return () => meta.unobserve(changed);
    },
    () => meta.get(key) === true,
  );
}
