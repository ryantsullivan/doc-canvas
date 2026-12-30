import { historyUi, useHistoryUi } from '../features/history/store';
import { useDocMeta } from '../features/suggestions/hooks';
import type { DocSession } from '../lib/session';
import { useConnection } from '../lib/useSession';

/**
 * Whether the page is not there to change: it has not come yet, or an earlier version or a git conflict to
 * settle stands in its place.
 * What changes the page is off then, as nobody would see it happen.
 */
export function usePageHidden(): boolean {
  const { viewing } = useHistoryUi();
  const [conflict] = useDocMeta('conflict', false);
  const { synced } = useConnection();
  return !synced || conflict || !!viewing;
}

/** The same, asked once. */
export const isPageHidden = (session: DocSession): boolean =>
  !session.getSnapshot().synced ||
  !!historyUi.get().viewing ||
  session.meta.get('conflict') === true;
