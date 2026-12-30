import { Extension } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';
import { yUndoPluginKey } from '@tiptap/y-tiptap';
import * as Y from 'yjs';
import { Y_KEYS, type Copy } from '@doc-canvas/core';

interface Run {
  from: Y.ID;
  len: number;
  to: Y.ID;
}

/**
 * Undo of a deletion puts copies in the shared document, and only this page knows of what: it tells the
 * studio. Without that, Undo Claude would leave the words of Claude's that a person deleted and brought
 * back, such as those of a suggestion that was accepted and is open again.
 */
export const SharedCopies = Extension.create({
  name: 'dcSharedCopies',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        view: ({ state }) => {
          const { undoManager } = (yUndoPluginKey.getState(state) ?? {}) as {
            undoManager?: Y.UndoManager;
          };
          const onPopped = ({ stackItem }: { stackItem: Y.UndoManager['undoStack'][number] }) =>
            undoManager && share(undoManager.doc, stackItem.deletions);
          undoManager?.on('stack-item-popped', onPopped);
          return { destroy: () => undoManager?.off('stack-item-popped', onPopped) };
        },
      }),
    ];
  },
});

function share(ydoc: Y.Doc, deletions: Y.UndoManager['undoStack'][number]['deletions']): void {
  ydoc.transact((tr) => {
    const runs: Run[] = [];
    Y.iterateDeletedStructs(tr, deletions, (item) => {
      if (!(item instanceof Y.Item) || !item.redone) return;
      const last = runs.at(-1);
      if (last && follows(last.from, last.len, item.id) && follows(last.to, last.len, item.redone))
        last.len += item.length;
      else runs.push({ from: item.id, len: item.length, to: item.redone });
    });
    const copies = ydoc.getMap<Copy>(Y_KEYS.COPIES);
    for (const { from, len, to } of runs)
      copies.set(`${from.client}:${from.clock}`, [len, to.client, to.clock]);
  });
}

const follows = (start: Y.ID, len: number, next: Y.ID) =>
  start.client === next.client && start.clock + len === next.clock;
