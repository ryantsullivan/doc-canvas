import { useEffect, useState, useSyncExternalStore, type RefObject } from 'react';
import type { Editor } from '@tiptap/core';
import { listSuggestions, type DocMeta, type SuggestionSummary } from '@doc-canvas/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { useSession } from '../../editor/Editor';
import { formatChanges } from './format';
import type { RailAnchor } from '../rail/useRailLayout';

/** The open suggestions in document order, kept current as the doc changes. */
export function useSuggestionList(editor: Editor | null): ShownSuggestion[] {
  const [list, setList] = useState<ShownSuggestion[]>(() =>
    editor ? shown(editor.state.doc) : [],
  );
  useEffect(() => {
    if (!editor) return;
    const update = () =>
      setList((prev) => {
        const next = shown(editor.state.doc);
        return sameList(prev, next) ? prev : next;
      });
    update();
    editor.on('update', update);
    return () => {
      editor.off('update', update);
    };
  }, [editor]);
  return list;
}

/** An open suggestion, with what it does to the words when it changes only how they look. */
export interface ShownSuggestion extends SuggestionSummary {
  format?: string;
}

function shown(doc: PMNode): ShownSuggestion[] {
  const formats = formatChanges(doc);
  return listSuggestions(doc).map((s) => {
    const format = formats.get(s.id);
    return format ? { ...s, format } : s;
  });
}

function sameList(a: ShownSuggestion[], b: ShownSuggestion[]): boolean {
  return (
    a.length === b.length &&
    a.every((x, i) => {
      const y = b[i]!;
      return (
        x.id === y.id &&
        x.from === y.from &&
        x.to === y.to &&
        x.inserted === y.inserted &&
        x.deleted === y.deleted &&
        x.format === y.format &&
        x.reason === y.reason
      );
    })
  );
}

/**
 * The top of each suggestion's text relative to `layer`, re-measured when the doc changes or the page
 * reflows (resize, fonts, images).
 */
export function useAnchors(
  editor: Editor | null,
  list: SuggestionSummary[],
  layer: RefObject<HTMLElement | null>,
): RailAnchor[] {
  const [anchors, setAnchors] = useState<RailAnchor[]>([]);
  useEffect(() => {
    if (!editor) return;
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const el = layer.current;
        if (!el || editor.isDestroyed) return;
        if (list.length === 0) {
          setAnchors((prev) => (prev.length ? [] : prev));
          return;
        }
        const origin = el.getBoundingClientRect().top;
        const size = editor.state.doc.content.size;
        setAnchors(
          list.map((s) => {
            let at = { top: origin, left: 0 };
            try {
              at = editor.view.coordsAtPos(Math.min(s.from + (s.from < size ? 1 : 0), size));
              // A picture, a chart or a diagram has no words to stand beside: its top it is.
              const dom = editor.state.doc.nodeAt(s.from)?.isAtom && editor.view.nodeDOM(s.from);
              if (dom instanceof Element) at = dom.getBoundingClientRect();
            } catch {
              // It is on its way out.
            }
            return { key: s.id, top: Math.round(at.top - origin), left: Math.round(at.left) };
          }),
        );
      });
    };
    measure();
    editor.on('update', measure);
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    ro?.observe(editor.view.dom);
    addEventListener('resize', measure);
    void document.fonts?.ready.then(measure);
    return () => {
      cancelAnimationFrame(frame);
      editor.off('update', measure);
      ro?.disconnect();
      removeEventListener('resize', measure);
    };
  }, [editor, list, layer]);
  return anchors;
}

/** One key of the doc's live metadata (`Y_KEYS.META`), and a setter that writes it. */
export function useDocMeta<K extends keyof DocMeta>(
  key: K,
  fallback: DocMeta[K],
): [DocMeta[K], (value: DocMeta[K]) => void] {
  const session = useSession();
  const value = useSyncExternalStore(
    (fn) => {
      const observer = () => fn();
      session.meta.observe(observer);
      return () => session.meta.unobserve(observer);
    },
    () => (session.meta.get(key) as DocMeta[K] | undefined) ?? fallback,
  );
  return [value, (v) => session.meta.set(key, v)];
}
