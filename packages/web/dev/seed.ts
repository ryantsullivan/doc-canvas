// Loaded through Vite's SSR loader by the dev server, so it can use core's TypeScript directly.
import type * as Y from 'yjs';
import { prosemirrorJSONToYXmlFragment, yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import { Transform } from '@tiptap/pm/transform';
import {
  Y_KEYS,
  assignBlockIds,
  resolveConflicts,
  docSchema,
  parseMarkdown,
  serializeMarkdown,
} from '@doc-canvas/core';
import type { DocMeta } from '@doc-canvas/core';

/** Fills a Y.Doc from Markdown, replacing any content, the way the studio does when a doc is opened. */
export function seed(ydoc: Y.Doc, markdown: string): void {
  const parsed = parseMarkdown(markdown);
  // Like the studio, name every block on load, so the page never renames them on the first keystroke.
  const tr = new Transform(docSchema().nodeFromJSON(parsed.doc));
  assignBlockIds(tr);
  ydoc.transact(() => {
    const fragment = ydoc.getXmlFragment(Y_KEYS.FRAGMENT);
    fragment.delete(0, fragment.length);
    prosemirrorJSONToYXmlFragment(
      docSchema(),
      tr.doc.toJSON(),
      ydoc.getXmlFragment(Y_KEYS.FRAGMENT),
    );
    const meta = ydoc.getMap(Y_KEYS.META);
    const initial: DocMeta = {
      frontmatter: parsed.frontmatter,
      claudeMode: 'auto',
      reviewState: 'draft',
      conflict: false,
    };
    for (const [k, v] of Object.entries(initial)) meta.set(k, v);
  });
}

/** The Markdown the studio would write for this Y.Doc right now. */
export function toMarkdown(ydoc: Y.Doc): string {
  const json = yXmlFragmentToProsemirrorJSON(ydoc.getXmlFragment(Y_KEYS.FRAGMENT));
  const frontmatter = ydoc.getMap(Y_KEYS.META).get('frontmatter') as string | null | undefined;
  return serializeMarkdown(json as never, { frontmatter: frontmatter ?? null });
}

/** A short id of the conflict text (the studio uses a sha256 prefix; any stable id works here). */
function revOf(text: string): string {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (Math.imul(31, h) + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(16);
}

/** Puts a doc in conflict the way the studio does when the file on disk has git markers. */
export function seedConflict(ydoc: Y.Doc, text: string): void {
  ydoc.transact(() => {
    const fragment = ydoc.getXmlFragment(Y_KEYS.FRAGMENT);
    fragment.delete(0, fragment.length);
    const meta = ydoc.getMap(Y_KEYS.META);
    meta.set('conflict', true);
    meta.set('conflictText', text);
    meta.set('conflictRev', revOf(text));
  });
}

/** The studio's POST /api/doc/conflict: 200, or 409 with a sentence, or 400. */
export function resolveDevConflict(
  ydoc: Y.Doc,
  choices: unknown,
  expected: unknown,
): [number, Record<string, unknown>] {
  const meta = ydoc.getMap(Y_KEYS.META);
  const text = meta.get('conflictText');
  if (meta.get('conflict') !== true || typeof text !== 'string')
    return [409, { error: 'This document has no conflict to resolve.' }];
  if (expected !== revOf(text))
    return [409, { error: 'The file changed since these choices were made. Choose again.' }];
  let resolved: string;
  try {
    resolved = resolveConflicts(text, choices as never);
  } catch (err) {
    return [400, { error: err instanceof Error ? err.message : String(err) }];
  }
  seed(ydoc, resolved);
  ydoc.transact(() => {
    meta.set('conflict', false);
    meta.delete('conflictText');
    meta.delete('conflictRev');
  });
  return [200, { resolved: true }];
}

/** The inline HTML of the embed block with this id, or null. */
export function embedHtml(ydoc: Y.Doc, bid: string): string | null {
  let html: string | null = null;
  const walk = (node: { type?: string; attrs?: Record<string, unknown>; content?: unknown[] }) => {
    if (html !== null) return;
    if (node.type === 'embed' && node.attrs?.bid === bid) html = String(node.attrs.html ?? '');
    for (const c of node.content ?? []) walk(c as typeof node);
  };
  walk(yXmlFragmentToProsemirrorJSON(ydoc.getXmlFragment(Y_KEYS.FRAGMENT)));
  return html;
}

/** The text of the Mermaid code block `bid`, or null when it is gone or not Mermaid (as the studio). */
export function mermaidText(ydoc: Y.Doc, bid: string): string | null {
  let out: string | null = null;
  const text = (n: { text?: string; content?: unknown[] }): string =>
    n.text ?? (n.content ?? []).map((c) => text(c as typeof n)).join('');
  const walk = (node: {
    type?: string;
    attrs?: Record<string, unknown>;
    content?: unknown[];
    text?: string;
  }) => {
    if (out !== null) return;
    if (node.type === 'codeBlock' && node.attrs?.bid === bid) {
      const lang = String(node.attrs.language ?? '')
        .trim()
        .split(/\s+/)[0]
        ?.toLowerCase();
      out = lang === 'mermaid' ? text(node) : null;
      if (out === null) out = '\0';
      return;
    }
    for (const c of node.content ?? []) walk(c as typeof node);
  };
  walk(yXmlFragmentToProsemirrorJSON(ydoc.getXmlFragment(Y_KEYS.FRAGMENT)));
  return out === '\0' ? null : out;
}
