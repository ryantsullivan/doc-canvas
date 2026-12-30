import { useCallback, useEffect, useState } from 'react';
import { ROUTES, type DocSummary } from '@doc-canvas/core';

export type DocsState =
  | { status: 'loading'; docs: null }
  | { status: 'ready'; docs: DocSummary[] }
  | { status: 'error'; docs: null };

/** The workspace's docs from the studio; `reload` asks again. */
export function useDocs(active = true): DocsState & { reload: () => void } {
  const [state, setState] = useState<DocsState>({ status: 'loading', docs: null });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    let live = true;
    fetch(ROUTES.workspace)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.statusText))))
      .then((w: { docs: DocSummary[] }) => live && setState({ status: 'ready', docs: w.docs }))
      .catch(() => live && setState({ status: 'error', docs: null }));
    return () => {
      live = false;
    };
  }, [active, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { ...state, reload };
}

const units: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 24 * 3600],
  ['month', 30 * 24 * 3600],
  ['week', 7 * 24 * 3600],
  ['day', 24 * 3600],
  ['hour', 3600],
  ['minute', 60],
];

/** "5 minutes ago", "yesterday", "just now". */
export function relativeTime(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const seconds = Math.round((t - now) / 1000);
  if (Math.abs(seconds) < 45) return 'just now';
  const fmt = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size || unit === 'minute') {
      return fmt.format(Math.round(seconds / size), unit);
    }
  }
  return '';
}

export const reviewLabels = {
  draft: 'Draft',
  'in-review': 'In review',
  approved: 'Approved',
} as const;
