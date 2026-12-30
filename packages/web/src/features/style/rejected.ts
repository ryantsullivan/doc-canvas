import { ROUTES, type SuggestionSummary } from '@doc-canvas/core';

/** Lets Claude know which of its suggestions were rejected, so that it can learn from them. */
export function noteRejected(doc: string, suggestions: readonly SuggestionSummary[]): void {
  if (!suggestions.length) return;
  const list = suggestions.map((s) => ({
    id: s.id,
    before: s.deleted,
    after: s.inserted,
    reason: s.reason,
  }));
  // Nothing on the page depends on it.
  void fetch(ROUTES.rejected, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ doc, suggestions: list }),
  }).catch(() => {});
}
