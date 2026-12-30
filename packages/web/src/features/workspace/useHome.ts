import { useCallback, useEffect, useRef, useState } from 'react';
import { ROUTES, type DeletedDoc, type HomeDoc } from '@doc-canvas/core';

export interface Home {
  /** The last changed first, or null until they are known. */
  docs: HomeDoc[] | null;
  /** Those that can be put back, the last deleted first. */
  deleted: DeletedDoc[];
  /** Why they could not be listed. */
  problem: string | null;
  /** Reads the list again now. */
  reload: () => Promise<void>;
}

/** How long to wait before the list is read again, in ms. A project that takes long is asked less often. */
const EVERY = 4000;

/** The docs of the project, kept up to date while the page is in view, as Claude may be making some. */
export function useHome(): Home {
  const [docs, setDocs] = useState<HomeDoc[] | null>(null);
  const [deleted, setDeleted] = useState<DeletedDoc[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  /** The number of the last time the list was asked for. */
  const asked = useRef({ count: 0 }).current;

  const reload = useCallback(async () => {
    const turn = ++asked.count;
    try {
      const res = await fetch(ROUTES.home, { cache: 'no-store' });
      if (!res.ok) throw new Error(res.statusText);
      const { docs, deleted = [] } = (await res.json()) as Pick<Home, 'deleted'> & {
        docs: HomeDoc[];
      };
      // A list asked for later may have come first.
      if (turn !== asked.count) return;
      setProblem(null);
      setDocs(docs);
      setDeleted(deleted);
    } catch {
      if (turn === asked.count)
        setProblem(
          'The canvas has stopped. Your documents are listed once it is back. If it stays away, ask in Claude Code to open a document, and use the new link.',
        );
    }
  }, [asked]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ended = false;
    let round = 0;
    const go = async () => {
      clearTimeout(timer);
      const mine = ++round;
      const from = performance.now();
      if (!document.hidden) await reload();
      if (!ended && mine === round)
        timer = setTimeout(() => void go(), EVERY + 10 * (performance.now() - from));
    };
    const onShown = () => {
      if (!document.hidden) void go();
    };
    void go();
    document.addEventListener('visibilitychange', onShown);
    return () => {
      ended = true;
      asked.count++;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onShown);
    };
  }, [asked, reload]);

  return { docs, deleted, problem, reload };
}
