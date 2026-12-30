import type { Editor } from '@tiptap/core';
import { TextSelection, type Transaction } from '@tiptap/pm/state';
import { announce } from '../../lib/announce';
import { coreNode } from './core';

const CHEVRON =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>';

/** Toggles: core keeps the open state in the document (`persist`); the button says what it does. */
export const DetailsView = coreNode('details')
  .extend({
    addKeyboardShortcuts() {
      const parent = this.parent?.();
      return {
        ...parent,
        Enter: (props) => {
          const { $head, empty } = props.editor.state.selection;
          if (empty && leaveToggle(props.editor)) return true;
          const inside = $head.parent.type.name === 'detailsSummary' && $head.node(-1);
          // The empty line that a new toggle has is the one to write in.
          if (!inside || !empty || !inside.attrs.open) return parent?.Enter?.(props) ?? false;
          const first = inside.child(1).firstChild;
          if (first?.type.name !== 'paragraph' || first.content.size)
            return parent?.Enter?.(props) ?? false;
          return props.editor.commands.setTextSelection($head.after() + 2);
        },
      };
    },
  })
  .configure({
    persist: true,
    openWithoutDelay: true,
    renderToggleButton: ({ element, isOpen }: { element: HTMLElement; isOpen: boolean }) => {
      element.classList.add('dc-toggle-button');
      if (!element.firstChild) element.innerHTML = CHEVRON;
      element.setAttribute('aria-expanded', String(isOpen));
      element.setAttribute('aria-label', isOpen ? 'Hide the content' : 'Show the content');
      element.title = isOpen ? 'Hide the content' : 'Show the content';
    },
  });

/** From an empty line at the end of a toggle, the next line is after it. */
function leaveToggle(editor: Editor): boolean {
  const { $head } = editor.state.selection;
  const { parent, depth } = $head;
  if (parent.type.name !== 'paragraph' || parent.content.size || depth < 3) return false;
  const inside = $head.node(-1);
  if (inside.type.name !== 'detailsContent' || inside.childCount < 2) return false;
  if ($head.indexAfter(-1) !== inside.childCount) return false;
  const { tr, schema } = editor.state;
  tr.delete($head.before(), $head.after());
  const after = tr.mapping.map($head.after(-2));
  tr.insert(after, schema.nodes.paragraph!.create());
  editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, after + 1)).scrollIntoView());
  return true;
}

/** Opens the toggle that was just made around the cursor, as the next words go in it. */
export function openToggle({ tr }: { tr: Transaction }): boolean {
  const { $from } = tr.selection;
  if ($from.depth > 1 && $from.node(-1).type.name === 'details')
    tr.setNodeAttribute($from.before(-1), 'open', true);
  return true;
}

/** Opens or closes the toggle whose summary holds the cursor. */
export function toggleDetails(editor: Editor, onlyInSummary = true): boolean {
  const { $from } = editor.state.selection;
  let inSummary = false;
  for (let d = $from.depth; d > 0; d--) {
    const node = $from.node(d);
    if (node.type.name === 'detailsSummary') inSummary = true;
    if (node.type.name !== 'details') continue;
    if (onlyInSummary && !inSummary) return false;
    const pos = $from.before(d);
    const open = !node.attrs.open;
    editor
      .chain()
      .command(({ tr }) => {
        tr.setNodeMarkup(pos, undefined, { ...node.attrs, open });
        return true;
      })
      .run();
    announce(open ? 'Toggle open.' : 'Toggle closed.');
    return true;
  }
  return false;
}
