import { Extension, type Editor, type NodeViewRenderer } from '@tiptap/core';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as PMNode } from '@tiptap/pm/model';
import { announce } from '../../lib/announce';
import { notify } from '../../lib/notice';
import { coreNode } from './core';
import {
  findFootnoteDef,
  findFootnoteRef,
  footnoteNumbers,
  nextFootnoteLabel,
} from './footnoteModel';
import { allOf } from '../../lib/inDoc';

/*
 * Footnotes are numbered by the page: a reference shows the order its label first appears in, while
 * the Markdown keeps the label as written. Notes stay where the author put them in the file and are
 * shown together at the end of the page, under "Notes", by giving the page a flex layout with an
 * `order` per note.
 */

const NOTES_ORDER = 10_000;
const footnoteKey = new PluginKey<{ decos: DecorationSet; hasNotes: boolean }>('dcFootnotes');

function numberFrom(decorations: readonly Decoration[]): number | null {
  for (const d of decorations) {
    const n = (d.spec as { footnote?: number | null }).footnote;
    if (n !== undefined) return n;
  }
  return null;
}

function notesHeading(): HTMLElement {
  const el = document.createElement('div');
  el.className = 'dc-notes-heading';
  el.contentEditable = 'false';
  el.setAttribute('role', 'heading');
  el.setAttribute('aria-level', '2');
  el.textContent = 'Notes';
  return el;
}

function decorate(doc: PMNode) {
  const numbers = footnoteNumbers(doc);
  const decos: Decoration[] = [];
  let orphan = 0;
  const numberOf = (node: PMNode) => numbers.get(String(node.attrs.label ?? '')) ?? null;
  const notes = allOf(doc, 'footnoteDef');
  for (const { node, pos } of allOf(doc, 'footnoteRef')) {
    if (notes.some((note) => note.pos < pos && pos < note.pos + note.node.nodeSize)) continue;
    const n = numberOf(node);
    decos.push(
      Decoration.node(pos, pos + node.nodeSize, { 'data-number': String(n) }, { footnote: n }),
    );
  }
  for (const { node, pos } of notes) {
    const n = numberOf(node);
    const order = NOTES_ORDER + 1 + (n ?? numbers.size + ++orphan);
    decos.push(
      Decoration.node(
        pos,
        pos + node.nodeSize,
        { style: `order: ${String(order)}`, 'data-number': n === null ? '' : String(n) },
        { footnote: n },
      ),
    );
  }
  const hasNotes = notes.length > 0;
  if (hasNotes) {
    decos.push(
      Decoration.widget(doc.content.size, notesHeading, { key: 'dc-notes-heading', side: 1 }),
    );
  }
  return { decos: DecorationSet.create(doc, decos), hasNotes };
}

/** Moves the cursor into the note for a label and scrolls it into view. */
export function jumpToNote(editor: Editor, label: string): boolean {
  const pos = findFootnoteDef(editor.state.doc, label);
  if (pos === null) {
    notify('This footnote has no note yet.');
    return false;
  }
  const n = footnoteNumbers(editor.state.doc).get(label);
  editor
    .chain()
    .setTextSelection(pos + 2)
    .scrollIntoView()
    .focus()
    .run();
  announce(n ? `Note ${String(n)}.` : 'Note.');
  return true;
}

/** Moves the cursor back to just after the first reference to a label. */
export function backToText(editor: Editor, label: string): boolean {
  const pos = findFootnoteRef(editor.state.doc, label);
  if (pos === null) return false;
  editor
    .chain()
    .setTextSelection(pos + 1)
    .scrollIntoView()
    .focus()
    .run();
  announce('Back in the text.');
  return true;
}

/** The label of the note the cursor is in, or of the reference just before or at the cursor. */
export function footnoteAtCursor(editor: Editor): { label: string; in: 'ref' | 'def' } | null {
  const { selection } = editor.state;
  const at = editor.state.doc.nodeAt(selection.from);
  if (at?.type.name === 'footnoteRef' && selection.to === selection.from + 1) {
    return { label: String(at.attrs.label), in: 'ref' };
  }
  const before = selection.$from.nodeBefore;
  if (selection.empty && before?.type.name === 'footnoteRef') {
    return { label: String(before.attrs.label), in: 'ref' };
  }
  for (let d = selection.$from.depth; d > 0; d--) {
    const node = selection.$from.node(d);
    if (node.type.name === 'footnoteDef') return { label: String(node.attrs.label), in: 'def' };
  }
  return null;
}

/** Adds a reference at the cursor and its note at the end, then puts the cursor in the note. */
export function insertFootnote(editor: Editor): boolean {
  let label = '';
  const done = editor
    .chain()
    .focus()
    .command(({ tr, state }) => {
      if (!tr.selection.$to.parent.inlineContent) return false;
      const { footnoteRef, footnoteDef, paragraph } = state.schema.nodes;
      label = nextFootnoteLabel(tr.doc);
      // The number stands right after the word, without the space that `/` needs before it.
      const { $to, empty } = tr.selection;
      const after = $to.nodeAfter?.text ?? '';
      if (empty && $to.nodeBefore?.text?.endsWith(' ') && !/^[^\s.,;:!?)]/.test(after))
        tr.delete($to.pos - 1, $to.pos);
      tr.insert(tr.selection.to, footnoteRef!.create({ label }));
      const end = tr.doc.content.size;
      tr.insert(end, footnoteDef!.create({ label }, paragraph!.create()));
      tr.setSelection(TextSelection.create(tr.doc, end + 2)).scrollIntoView();
      return true;
    })
    .run();
  if (done) announce(`Footnote ${label} added at the end of the document. Write the note there.`);
  return done;
}

const refView: NodeViewRenderer = ({ node, decorations, editor }) => {
  let current = node;
  const dom = document.createElement('sup');
  dom.setAttribute('data-footnote-ref', '');
  const link = document.createElement('a');
  link.className = 'dc-footnote-ref';
  link.href = '#';
  dom.append(link);
  const draw = (n: number | null) => {
    const label = String(current.attrs.label);
    dom.dataset.label = label;
    link.textContent = n === null ? label : String(n);
    link.setAttribute('aria-label', `Footnote ${n === null ? label : String(n)}, go to the note`);
  };
  draw(numberFrom(decorations));
  link.addEventListener('click', (e) => {
    e.preventDefault();
    jumpToNote(editor, String(current.attrs.label));
  });
  return {
    dom,
    update(next, decos) {
      if (next.type !== current.type) return false;
      current = next;
      draw(numberFrom(decos));
      return true;
    },
    ignoreMutation: () => true,
  };
};

const BACK_ICON =
  '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 4v7a4 4 0 0 1-4 4H4"/><path d="m9 10-5 5 5 5"/></svg>';

const defView: NodeViewRenderer = ({ node, decorations, editor }) => {
  let current = node;
  const dom = document.createElement('section');
  dom.setAttribute('data-footnote-def', '');
  dom.className = 'dc-note';
  const marker = document.createElement('div');
  marker.className = 'dc-note-marker';
  marker.contentEditable = 'false';
  const number = document.createElement('span');
  number.className = 'dc-note-number';
  const back = document.createElement('button');
  back.type = 'button';
  back.className = 'dc-note-back';
  back.innerHTML = BACK_ICON;
  back.addEventListener('mousedown', (e) => e.preventDefault());
  back.addEventListener('click', () => backToText(editor, String(current.attrs.label)));
  marker.append(number);
  const content = document.createElement('div');
  content.className = 'dc-note-body';
  dom.append(marker, content, back);
  const draw = (n: number | null) => {
    const label = String(current.attrs.label);
    dom.dataset.label = label;
    number.textContent = n === null ? label : `${String(n)}.`;
    dom.toggleAttribute('data-orphan', n === null);
    dom.setAttribute(
      'aria-label',
      n === null ? `Note ${label}, not referenced in the text` : `Note ${String(n)}`,
    );
    back.hidden = n === null;
    back.setAttribute(
      'aria-label',
      `Back to footnote ${n === null ? label : String(n)} in the text`,
    );
    back.title = 'Back to the text';
  };
  draw(numberFrom(decorations));
  return {
    dom,
    contentDOM: content,
    update(next, decos) {
      if (next.type !== current.type) return false;
      current = next;
      draw(numberFrom(decos));
      return true;
    },
    ignoreMutation: (m) => !content.contains(m.target) && m.type !== 'selection',
  };
};

export const FootnoteRefView = coreNode('footnoteRef').extend({ addNodeView: () => refView });
export const FootnoteDefView = coreNode('footnoteDef').extend({ addNodeView: () => defView });

/** Page numbers, the Notes heading and the jump between a reference and its note. */
export const Footnotes = Extension.create({
  name: 'dcFootnotes',
  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      new Plugin({
        key: footnoteKey,
        state: {
          init: (_, { doc }) => decorate(doc),
          apply: (tr, value) => (tr.docChanged ? decorate(tr.doc) : value),
        },
        props: {
          decorations: (state) => footnoteKey.getState(state)?.decos,
          attributes: (state): Record<string, string> =>
            footnoteKey.getState(state)?.hasNotes ? { 'data-notes': '' } : {},
          handleKeyDown(view, event) {
            if (
              event.key !== 'Enter' ||
              event.shiftKey ||
              event.altKey ||
              event.metaKey ||
              event.ctrlKey
            )
              return false;
            const { selection } = view.state;
            const node = view.state.doc.nodeAt(selection.from);
            if (
              node?.type.name !== 'footnoteRef' ||
              selection.to !== selection.from + 1 ||
              selection.empty
            )
              return false;
            return jumpToNote(editor, String(node.attrs.label));
          },
        },
      }),
    ];
  },
});
