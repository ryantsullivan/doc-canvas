// The export route for the dev server, loaded through Vite's SSR loader. It renders with the real
// packages/export, like the studio's download route, from the room's live doc. Charts stay tables and
// diagrams stay out of Word here: the studio's own tests cover those.
import type * as Y from 'yjs';
import { yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import { Y_KEYS, type CommentThread, type PMNode } from '@doc-canvas/core';
import { check, exportDocx, exportHtml } from '@doc-canvas/export';

export async function devExport(
  ydoc: Y.Doc,
  path: string,
  format: 'docx' | 'html',
  suggestions?: 'original' | 'accepted' | 'tracked',
  anyway = false,
): Promise<
  | { bytes: Uint8Array; name: string; type: string }
  | { blockers: { message: string; quote: string; blockId: string }[] }
> {
  const common = {
    doc: yXmlFragmentToProsemirrorJSON(ydoc.getXmlFragment(Y_KEYS.FRAGMENT)) as PMNode,
    frontmatter: (ydoc.getMap(Y_KEYS.META).get('frontmatter') as string | null) ?? null,
    path,
    threads: Object.values(
      ydoc.getMap<CommentThread>(Y_KEYS.THREADS).toJSON() as Record<string, CommentThread>,
    ),
    readAsset: () => null,
  };
  if (!anyway) {
    // Relative links are left unchecked here: the dev server has no repo to look in.
    const found = check(common).findings.filter((f) => f.severity === 'error');
    if (found.length)
      return { blockers: found.map((f) => ({ message: f.message, quote: f.quote, blockId: '' })) };
  }
  const name = `${path
    .split('/')
    .pop()!
    .replace(/\.(md|markdown)$/i, '')}.${format}`;
  if (format === 'html') {
    const s = suggestions ?? 'tracked';
    const page = exportHtml({ ...common, suggestions: s === 'tracked' ? 'show' : s });
    return { bytes: new TextEncoder().encode(page), name, type: 'text/html; charset=utf-8' };
  }
  const bytes = await exportDocx({ ...common, suggestions: suggestions ?? 'original' });
  return {
    bytes,
    name,
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  };
}
