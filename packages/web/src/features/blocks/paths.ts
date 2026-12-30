import { ROUTES } from '@doc-canvas/core';

/**
 * The URL that shows a file a doc links to. `src` is written relative to the doc, as in the Markdown;
 * absolute URLs and data are left as they are.
 */
export function fileUrl(docPath: string, src: string): string {
  if (!src) return '';
  if (/^(?:[a-z][a-z\d+.-]*:|\/)/i.test(src)) return src;
  const parts = docPath.split('/').slice(0, -1);
  for (const raw of src.split(/[?#]/)[0]!.split('/')) {
    let seg = raw;
    try {
      seg = decodeURIComponent(raw);
    } catch {
      // Keep a segment that is not valid percent-encoding as written.
    }
    if (seg === '' || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return ROUTES.files + parts.map(encodeURIComponent).join('/');
}
