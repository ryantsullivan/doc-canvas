import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as PMNode } from '@tiptap/pm/model';
import { runCommand } from '../../lib/commands';
import { isWordless } from './marks';
import { commentedText } from '../../lib/inDoc';

// The keys every canvas has, except on a Mac, where Option types letters. The longer ones, which other
// editors have, work everywhere.
const plainAlt = typeof navigator === 'undefined' || !/Mac|iPhone|iPad/.test(navigator.platform);
export const ADD_COMMENT_KEY = plainAlt ? 'Alt-M' : 'Mod-Alt-M';
export const ASK_CLAUDE_KEY = plainAlt ? 'Alt-A' : 'Mod-Alt-K';

interface HighlightState {
  active: string | null;
  /**
   * Threads whose text is highlighted: open threads with a posted comment, and the one being
   * written here. Marks of resolved threads, of drafts left behind and of threads that no longer
   * exist stay plain.
   */
  shown: string[];
  /** Where the blocks are that a thread is on as a whole, by thread id. */
  blocks: { id: string; from: number }[];
}

export const commentHighlightKey = new PluginKey<HighlightState>('dc-comment-highlight');

function decorate(doc: PMNode, state: HighlightState): DecorationSet {
  const shown = new Set(state.shown);
  const decos: Decoration[] = [];
  for (const { id, from, to } of commentedText(doc)) {
    const cls =
      id === state.active ? 'dc-comment dc-comment-active' : shown.has(id) ? 'dc-comment' : null;
    if (cls) decos.push(Decoration.inline(from, to, { class: cls }));
  }
  for (const { id, from } of state.blocks) {
    const node = from < doc.content.size ? doc.nodeAt(from) : null;
    if (!node || !isWordless(node) || !(shown.has(id) || id === state.active)) continue;
    const cls = id === state.active ? 'dc-block-commented dc-comment-active' : 'dc-block-commented';
    decos.push(Decoration.node(from, from + node.nodeSize, { class: cls }));
  }
  return DecorationSet.create(doc, decos);
}

/**
 * Comment behaviour in the editor, with no schema of its own: the keys for "Comment" and "Ask
 * Claude", and the highlights. The highlight is drawn by decorations over core's `comment` mark, so
 * a resolved thread's text can go back to plain while its mark stays in the doc.
 */
export const CommentsUi = Extension.create({
  name: 'commentsUi',

  addKeyboardShortcuts() {
    const comment = () => runCommand('comment.add', this.editor);
    const ask = () => runCommand('claude.ask', this.editor);
    return {
      'Mod-Alt-m': comment,
      'Mod-Alt-k': ask,
      ...(plainAlt ? { 'Alt-m': comment, 'Alt-a': ask } : {}),
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin<HighlightState>({
        key: commentHighlightKey,
        state: {
          init: () => ({ active: null, shown: [], blocks: [] }),
          apply: (tr, value) => (tr.getMeta(commentHighlightKey) as HighlightState) ?? value,
        },
        props: {
          decorations: (state) => decorate(state.doc, commentHighlightKey.getState(state)!),
        },
      }),
    ];
  },
});
