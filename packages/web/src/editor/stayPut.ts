import { Extension } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';
import { ySyncPluginKey } from '@tiptap/y-tiptap';

/** How long after a key the person is still writing. */
const WRITING_MS = 3000;

/**
 * Leaves the page where it is while others write. The editor would scroll after the cursor when their
 * words push it down, also when it only waits in a new document that Claude is filling. While the person
 * writes, it still does, so that their own words stay in view.
 */
export const StayPut = Extension.create({
  name: 'dcStayPut',
  addProseMirrorPlugins() {
    let lastKey = -Infinity;
    let byOthers = false;
    return [
      new Plugin({
        state: {
          init: () => null,
          apply(tr) {
            // One that follows from a change belongs to whoever made that change.
            if (tr.getMeta('appendedTransaction')) return null;
            const sync = tr.getMeta(ySyncPluginKey) as
              { isChangeOrigin?: boolean; isUndoRedoOperation?: boolean } | undefined;
            byOthers = !!sync?.isChangeOrigin && !sync.isUndoRedoOperation;
            return null;
          },
        },
        props: {
          handleScrollToSelection: () => byOthers && performance.now() - lastKey > WRITING_MS,
          handleDOMEvents: {
            keydown: () => {
              lastKey = performance.now();
            },
          },
        },
      }),
    ];
  },
});
