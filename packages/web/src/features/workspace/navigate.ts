/**
 * Moves to another page of the canvas without a reload. App listens to `popstate`, so the same event
 * is sent after `pushState` and the app re-renders for the new link.
 */
export function navigate(href: string): void {
  const url = new URL(href, location.href);
  if (url.origin !== location.origin) {
    location.assign(url);
    return;
  }
  if (url.href === location.href) return;
  history.pushState(null, '', url);
  dispatchEvent(new PopStateEvent('popstate', { state: null }));
  scrollTo({ top: 0, behavior: 'instant' });
}

/** Where the page of all files is, or null when nothing answers or this program has none. */
export async function whereAllFiles(): Promise<string | null> {
  try {
    const res = await fetch('/api/home/where', { cache: 'no-store' });
    return ((await res.json()) as { href?: string }).href ?? null;
  } catch {
    return null;
  }
}

/** Goes to the page of all files, or to the list of documents that stands in for it. */
export async function goToAllFiles(): Promise<void> {
  const href = await whereAllFiles();
  if (href) location.assign(href);
  else navigate('./');
}

/**
 * Follows a link to another page of the canvas without a reload, on a click that nothing else took. The
 * page is here already, also when the canvas has stopped, and words that are not saved yet stay in it.
 */
export function stayInPage(e: MouseEvent): void {
  if (e.defaultPrevented || !isPlainClick(e)) return;
  const link = e.target instanceof Element && e.target.closest<HTMLAnchorElement>('a[href]');
  if (!link || link.target || link.hasAttribute('download') || link.hash) return;
  if (link.origin !== location.origin || link.pathname !== location.pathname) return;
  if (link.isContentEditable) return;
  e.preventDefault();
  navigate(link.href);
}

/** The canvas link for a doc. */
export function docHref(path: string): string {
  return `?doc=${encodeURIComponent(path)}`;
}

/** True for a plain left click that the page should handle itself (no modifier, no new tab). */
export function isPlainClick(e: {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}): boolean {
  return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}

let created: string | null = null;

/** Remembers a doc that the person has just made, so its page opens ready to write in. */
export function markCreated(path: string): void {
  created = path;
}

/** Whether `path` is the doc the person has just made and has not opened yet. */
export function justCreated(path: string): boolean {
  return created === path;
}

export function forgetCreated(): void {
  created = null;
}
