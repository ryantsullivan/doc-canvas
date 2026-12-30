import { docKey } from '@doc-canvas/core';

/**
 * The address to show for a link that opened the page. The shared engine's links name a document with
 * its kind (`doc:notes/a.md`), and the page of a link with a token has to take the token out of the
 * address itself: by then the session cookie is set.
 */
export function plainAddress(href: string): string {
  const url = new URL(href);
  const kind = docKey('');
  const doc = url.searchParams.get('doc');
  if (doc?.startsWith(kind)) url.searchParams.set('doc', doc.slice(kind.length));
  else if (!url.searchParams.has('token')) return href;
  url.searchParams.delete('token');
  return url.href;
}
