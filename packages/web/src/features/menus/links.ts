import { getMarkRange, type Editor } from '@tiptap/core';

/**
 * Turns what the person typed into a link target: a bare domain gets `https://`, an address gets
 * `mailto:`, and anything that already names a scheme, a place in this site or another doc is
 * kept. Returns null for empty input and for schemes that run code.
 */
export function normalizeHref(input: string): string | null {
  const v = input.trim();
  if (!v) return null;
  if (/^(javascript|data|vbscript):/i.test(v)) return null;
  // A scheme, but not a host with a port (`localhost:3000`, `example.com:8080`).
  if (/^[a-z][a-z0-9+-]*:(?!\d)/i.test(v)) return v;
  if (/^[#/?.]/.test(v)) return v;
  if (/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(v)) return `mailto:${v}`;
  // Another doc in the repo, as the `@` picker writes it; not a page on a host such as `git.example/`.
  if (/^[^\s:]+\.(md|markdown)([?#]\S*)?$/i.test(v) && !/^[^/]+\.[a-z]{2,}\//i.test(v)) return v;
  return `https://${v}`;
}

/**
 * Points the selected text, or the link the cursor is in, at `href`; null takes the link away. The
 * cursor stays where it was.
 */
export function changeLink(editor: Editor, href: string | null): void {
  const { selection } = editor.state;
  const range = selection.empty ? linkRange(editor) : null;
  if (selection.empty && !range) {
    // A link whose words were all deleted is only what the next words typed would get.
    const type = editor.schema.marks.link!;
    editor
      .chain()
      .focus()
      .command(({ tr }) => {
        if (href === null) tr.removeStoredMark(type);
        else tr.addStoredMark(type.create({ ...editor.getAttributes('link'), href }));
        return true;
      })
      .run();
    return;
  }
  const chain = editor.chain().focus();
  if (range) chain.setTextSelection(range);
  else chain.extendMarkRange('link');
  if (href === null) chain.unsetLink();
  else chain.setLink({ href });
  if (range) chain.setTextSelection(selection.from);
  chain.run();
}

/** The addresses of the links in the selection. */
export function linksIn(editor: Editor): Set<string> {
  const { from, to } = editor.state.selection;
  const found = new Set<string>();
  editor.state.doc.nodesBetween(from, to, (node) => {
    for (const m of node.marks) if (m.type.name === 'link') found.add(String(m.attrs.href));
  });
  return found;
}

/** The link the cursor is in. Between two links, the one before it, as `isActive` has it. */
function linkRange(editor: Editor) {
  const { doc, selection, schema } = editor.state;
  const attrs = editor.getAttributes('link');
  const at = (pos: number) => getMarkRange(doc.resolve(pos), schema.marks.link!, attrs);
  return at(selection.from) ?? (selection.$from.parentOffset > 0 ? at(selection.from - 1) : null);
}
