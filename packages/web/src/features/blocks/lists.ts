import { Extension, type Editor, type NodeViewRenderer } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as PMNode } from '@tiptap/pm/model';
import { announce } from '../../lib/announce';
import { coreNode } from './core';
import { allOf } from '../../lib/inDoc';

/**
 * A list that mixes tasks and plain items is a task list in the schema; items with `plain` render as
 * an ordinary bullet (or number) with no checkbox.
 */
export const TaskItemView = coreNode('taskItem').extend({
  addNodeView() {
    const parent = this.parent?.() as NodeViewRenderer | undefined;
    return (props) => {
      const view = parent!(props);
      const dom = view.dom as HTMLElement;
      const apply = (n: PMNode) => {
        const plain = Boolean(n.attrs.plain);
        dom.toggleAttribute('data-plain', plain);
        const input = dom.querySelector<HTMLInputElement>(':scope > label input');
        if (input) input.tabIndex = -1;
        const label = dom.querySelector<HTMLElement>(':scope > label');
        if (label) label.hidden = plain;
      };
      apply(props.node);
      const update = view.update?.bind(view);
      return {
        ...view,
        update: (n, decorations, inner) => {
          const ok = update ? update(n, decorations, inner) : false;
          if (ok) apply(n);
          return ok;
        },
      };
    };
  },
});

const orderedKey = new PluginKey<DecorationSet>('dcOrderedTasks');

function decorateOrdered(doc: PMNode): DecorationSet {
  const decos: Decoration[] = [];
  for (const { node, pos } of allOf(doc, 'taskList')) {
    if (!node.attrs.ordered) continue;
    const start = Number(node.attrs.start ?? 1);
    decos.push(
      Decoration.node(pos, pos + node.nodeSize, {
        'data-ordered': '',
        style: `counter-reset: dc-task ${String(start - 1)}`,
      }),
    );
  }
  return DecorationSet.create(doc, decos);
}

/** Numbers for task lists written as an ordered list (`1. [ ] …`). */
export const OrderedTasks = Extension.create({
  name: 'dcOrderedTasks',
  addProseMirrorPlugins: () => [
    new Plugin<DecorationSet>({
      key: orderedKey,
      state: {
        init: (_, { doc }) => decorateOrdered(doc),
        apply: (tr, set) => (tr.docChanged ? decorateOrdered(tr.doc) : set),
      },
      props: { decorations: (state) => orderedKey.getState(state) },
    }),
  ],
});

/** Ticks or unticks the task the cursor is in. False when it is not in a task with a checkbox. */
export function toggleTask(editor: Editor): boolean {
  const { $from } = editor.state.selection;
  for (let d = $from.depth; d > 0; d--) {
    const node = $from.node(d);
    if (node.type.name !== 'taskItem') continue;
    if (node.attrs.plain) return false;
    const pos = $from.before(d);
    const checked = !node.attrs.checked;
    editor
      .chain()
      .command(({ tr }) => {
        tr.setNodeMarkup(pos, undefined, { ...node.attrs, checked });
        return true;
      })
      .run();
    announce(checked ? 'Task done.' : 'Task not done.');
    return true;
  }
  return false;
}

export function inTaskItem(editor: Editor): boolean {
  const { $from } = editor.state.selection;
  for (let d = $from.depth; d > 0; d--) {
    const n = $from.node(d);
    if (n.type.name === 'taskItem') return !n.attrs.plain;
  }
  return false;
}
