import type katexType from 'katex';
import type { Node as PMNode } from '@tiptap/pm/model';
import { nodeInputRule, type NodeViewRenderer } from '@tiptap/core';
import { coreNode } from './core';
import { requestEdit } from './bus';

type Katex = typeof katexType;

/**
 * KaTeX and its styles load the first time a formula is drawn, so a doc without math opens without
 * them. Until it arrives a formula shows its source.
 */
let katex: Katex | null = null;
let loading: Promise<Katex> | null = null;

export function loadKatex(): Promise<Katex> {
  loading ??= Promise.all([import('katex'), import('katex/dist/katex.min.css')]).then(([m]) => {
    katex = m.default;
    return katex;
  });
  return loading;
}

/** A formula as MathML, for a picture that no style sheet reaches; null until KaTeX is here, or when it cannot be read. */
export function mathMl(latex: string, display: boolean): string | null {
  if (!katex) return null;
  try {
    const html = katex.renderToString(latex, { displayMode: display, output: 'mathml' });
    return /<math[\s\S]*<\/math>/.exec(html)?.[0] ?? null;
  } catch {
    return null;
  }
}

/** Renders LaTeX into `el`; a formula KaTeX cannot read is shown as its source, with a quiet note. */
export function renderMath(el: HTMLElement, latex: string, display: boolean): void {
  if (!katex && latex.trim()) {
    el.replaceChildren();
    const source = document.createElement('code');
    source.className = 'dc-math-source';
    source.textContent = latex;
    el.append(source);
    el.dataset.pending = latex;
    void loadKatex().then(() => {
      // Draw only if nothing redrew this element meanwhile.
      if (el.dataset.pending === latex) renderMath(el, latex, display);
    });
    return;
  }
  delete el.dataset.pending;
  el.replaceChildren();
  delete el.dataset.error;
  delete el.dataset.empty;
  el.removeAttribute('title');
  if (!latex.trim()) {
    el.dataset.empty = '';
    el.textContent = display ? 'Add a formula' : 'formula';
    return;
  }
  try {
    katex!.render(latex, el, { displayMode: display, throwOnError: true, output: 'htmlAndMathml' });
  } catch (err) {
    el.dataset.error = '';
    const message = err instanceof Error ? err.message.replace(/^KaTeX parse error:\s*/, '') : '';
    const source = document.createElement('code');
    source.className = 'dc-math-source';
    source.textContent = latex;
    el.append(source);
    el.title = `This formula could not be read. ${message}`;
    if (display) {
      const note = document.createElement('span');
      note.className = 'dc-math-note';
      note.textContent = 'This formula could not be read. Click it to check the LaTeX.';
      el.append(note);
    }
  }
}

function mathView(display: boolean): NodeViewRenderer {
  return ({ node, getPos, editor }) => {
    let current: PMNode = node;
    const dom = document.createElement(display ? 'div' : 'span');
    dom.className = display ? 'dc-math dc-math-block' : 'dc-math dc-math-inline';
    dom.dataset.type = display ? 'block-math' : 'inline-math';
    const draw = () => {
      dom.dataset.latex = String(current.attrs.latex ?? '');
      renderMath(dom, String(current.attrs.latex ?? ''), display);
    };
    draw();
    const onClick = (e: Event) => {
      if (!editor.isEditable) return;
      e.preventDefault();
      const pos = getPos();
      if (typeof pos === 'number') requestEdit(editor, { kind: 'math', pos });
    };
    dom.addEventListener('click', onClick);
    return {
      dom,
      update(next) {
        if (next.type !== current.type) return false;
        if (next.attrs.latex !== current.attrs.latex) {
          current = next;
          draw();
        }
        current = next;
        return true;
      },
      ignoreMutation: () => true,
      destroy: () => dom.removeEventListener('click', onClick),
    };
  };
}

/** `$$$a^2$$$` on its own line becomes a formula block. */
export const BLOCK_MATH_RULE = /^\$\$\$([^$]+)\$\$\$$/;
/** `$$x$$` in text becomes inline math. Single dollars stay text, so prices are never caught. */
export const INLINE_MATH_RULE = /(?:^|\s)(\$\$([^$]+)\$\$)$/;

export const BlockMathView = coreNode('blockMath').extend({
  addNodeView: () => mathView(true),
  addInputRules() {
    return [
      nodeInputRule({
        find: BLOCK_MATH_RULE,
        type: this.type,
        getAttributes: (m) => ({ latex: m[1] }),
      }),
    ];
  },
});
export const InlineMathView = coreNode('inlineMath').extend({
  addNodeView: () => mathView(false),
  addInputRules() {
    return [
      nodeInputRule({
        find: INLINE_MATH_RULE,
        type: this.type,
        getAttributes: (m) => ({ latex: m[2] }),
      }),
    ];
  },
});
