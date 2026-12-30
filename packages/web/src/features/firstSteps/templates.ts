import { useEffect, useState } from 'react';
import type { Editor } from '@tiptap/core';
import type { Node as DocNode, Schema } from '@tiptap/pm/model';
import { yUndoPluginKey } from '@tiptap/y-tiptap';
import { ROUTES, SKIP_TRACKING, parseMarkdown, type PMNode } from '@doc-canvas/core';

export interface Template {
  name: string;
  title: string;
  description: string;
  /** Its Markdown, with `{{title}}` for the title. */
  text: string;
}

/** The team's templates and the built-in ones, or none until they are known. */
export function useTemplates(): Template[] {
  const [templates, setTemplates] = useState<Template[]>([]);
  useEffect(() => {
    let live = true;
    fetch(ROUTES.templates, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : { templates: [] }))
      .then((b: { templates?: Template[] }) => live && setTemplates(b.templates ?? []))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return templates;
}

/** Puts a template in place of all there is, which is at most a title, as one step to undo. */
export function applyTemplate(editor: Editor, { text }: Template, title: string): void {
  const undo = yUndoPluginKey.getState(editor.state)?.undoManager;
  const { tr, schema } = editor.state;
  const filled = schema.nodeFromJSON(withTitle(parseMarkdown(text).doc, title));
  undo?.stopCapturing();
  tr.replaceWith(0, tr.doc.content.size, filled.content);
  // It is where the doc starts from, and not a change to suggest.
  editor.view.dispatch(tr.setMeta(SKIP_TRACKING, true));
  undo?.stopCapturing();
}

/** All words of a doc below its title, block by block, or null for one longer than any template. */
function belowTitle(doc: DocNode): string | null {
  if (doc.content.size > LONGEST) return null;
  const first = doc.firstChild;
  const from = first?.type.name === 'heading' && first.attrs.level === 1 ? first.nodeSize : 0;
  return doc.textBetween(from, doc.content.size, '\n', '\ufffc').trimEnd();
}
const LONGEST = 20_000;

/** What a doc has below its title while a template is as it was put in, for each of them. */
export function hintsOf(templates: Template[], schema: Schema, title: string): Set<string> {
  const hints = templates.map(({ text }) =>
    belowTitle(schema.nodeFromJSON(withTitle(parseMarkdown(text).doc, title))),
  );
  return new Set(hints.filter((words) => !!words) as string[]);
}

/** Whether a doc is a template that nobody has written in yet. */
export function isUntouched(doc: DocNode, hints: Set<string>): boolean {
  const words = hints.size > 0 && belowTitle(doc);
  return !!words && hints.has(words);
}

/** Filled in after the Markdown is read, so `*` or `<b>` in a title stay as they were typed. */
export function withTitle(node: PMNode, title: string): PMNode {
  return {
    ...node,
    ...(node.text && { text: node.text.replace(/\{\{\s*title\s*\}\}/g, () => title) }),
    ...(node.content && { content: node.content.map((child) => withTitle(child, title)) }),
  };
}
