import { Extension } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';

/**
 * A menu or a dialog gives the focus back with the element's own `focus`. On the page that would put the
 * browser's cursor at the start, and ProseMirror would scroll to where it was. Going through the view
 * keeps both the selection and the scrolling as they are.
 */
export const QuietFocus = Extension.create({
  name: 'quietFocus',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        view(view) {
          const { dom } = view;
          let inView = false;
          dom.focus = (options) => {
            if (inView) return HTMLElement.prototype.focus.call(dom, options);
            inView = true;
            try {
              view.focus();
            } finally {
              inView = false;
            }
          };
          return {
            destroy() {
              delete (dom as { focus?: unknown }).focus;
            },
          };
        },
      }),
    ];
  },
});
