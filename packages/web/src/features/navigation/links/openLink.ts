import { docHref, navigate } from '../../workspace/navigate';
import { resolveDocLink } from '../paths';

/** Whether {@link openLink} can follow this link from the doc at `from`. */
export function canOpenLink(from: string, href: string): boolean {
  return /^(https?:\/\/|mailto:)/i.test(href) || resolveDocLink(from, href) !== null;
}

/** Opens a link: another doc in this canvas, anything on the web in a new tab. */
export function openLink(from: string, href: string): boolean {
  if (!canOpenLink(from, href)) return false;
  const doc = resolveDocLink(from, href);
  if (doc) navigate(docHref(doc));
  else open(href, '_blank', 'noopener,noreferrer');
  return true;
}
