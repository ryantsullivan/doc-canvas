import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { useCurrentEditor, useEditorState } from '@tiptap/react';
import type { Editor } from '@tiptap/core';
import {
  CaseSensitive,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  WholeWord,
  X,
} from '@canvas/design/icons';
import { IconButton, Button } from '@canvas/design';
import { announce } from '../../../lib/announce';
import { createStore, useStore } from '../store';
import { getFind, replaceAll, replaceCurrent, setFind, stepFind } from './findExtension';

export const findStore = createStore({ open: false, replace: false, focusTick: 0 });
let returnFocus: HTMLElement | null = null;

/** Opens the find bar (with replace shown when asked) and focuses the search field. */
export function openFind(editor: Editor, withReplace = false): void {
  const s = findStore.get();
  if (!s.open) {
    returnFocus =
      document.activeElement instanceof HTMLElement && document.activeElement !== document.body
        ? document.activeElement
        : editor.view.dom;
    // Start from the selected words, as most editors do.
    const { from, to } = editor.state.selection;
    const picked = editor.state.doc.textBetween(from, to, '\n');
    if (picked && picked.length <= 100 && !picked.includes('\n'))
      setFind(editor, { query: picked });
    else if (getFind(editor)?.query) setFind(editor, { query: getFind(editor)!.query });
  }
  findStore.set({ open: true, replace: withReplace || s.replace, focusTick: s.focusTick + 1 });
}

export function closeFind(editor: Editor): void {
  if (!findStore.get().open) return;
  findStore.set({ open: false, replace: false });
  const current = getFind(editor);
  const m = current?.matches[current.index];
  setFind(editor, { query: '' });
  if (returnFocus && returnFocus !== editor.view.dom && returnFocus.isConnected) {
    returnFocus.focus();
  } else {
    // Back in the page, with the match that was current selected.
    editor.commands.focus(undefined, { scrollIntoView: false });
    if (m) editor.commands.setTextSelection({ from: m.from, to: m.to });
  }
  returnFocus = null;
}

const isMod = (e: KeyboardEvent) => e.metaKey || e.ctrlKey;

/** The compact find bar at the top of the page. */
export function FindBar() {
  const { editor } = useCurrentEditor();
  const ui = useStore(findStore);
  const found = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      const s = e ? getFind(e) : undefined;
      return {
        query: s?.query ?? '',
        count: s?.matches.length ?? 0,
        index: s?.index ?? -1,
        caseSensitive: s?.caseSensitive ?? false,
        wholeWord: s?.wholeWord ?? false,
      };
    },
    equalityFn: (a, b) =>
      !!a &&
      !!b &&
      a.query === b.query &&
      a.count === b.count &&
      a.index === b.index &&
      a.caseSensitive === b.caseSensitive &&
      a.wholeWord === b.wholeWord,
  });
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  /** What Replace all did, until the next search. */
  const [done, setDone] = useState('');
  const findInput = useRef<HTMLInputElement>(null);
  const replaceInput = useRef<HTMLInputElement>(null);

  // Keys that work anywhere in the doc view.
  useEffect(() => {
    if (!editor) return;
    const onKey = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if (isMod(e) && !e.altKey && key === 'f' && !e.shiftKey) {
        e.preventDefault();
        openFind(editor);
      } else if (isMod(e) && !e.altKey && key === 'h' && !e.shiftKey) {
        e.preventDefault();
        openFind(editor, true);
      } else if (isMod(e) && !e.altKey && key === 'g' && findStore.get().open) {
        e.preventDefault();
        setDone('');
        stepFind(editor, e.shiftKey ? -1 : 1);
      } else if (
        e.key === 'Escape' &&
        findStore.get().open &&
        (document.activeElement === document.body || document.activeElement === null)
      ) {
        // Focus was lost (a button that just became disabled): Escape still closes the bar.
        e.preventDefault();
        closeFind(editor);
      }
    };
    addEventListener('keydown', onKey, true);
    return () => removeEventListener('keydown', onKey, true);
  }, [editor]);

  // Opening (or Mod-F again) focuses and selects the search field.
  useLayoutEffect(() => {
    if (!ui.open || !editor) return;
    const start = getFind(editor)?.query ?? '';
    setQuery(start);
    setDone('');
    // At once, or the first letter typed after the keys would be lost, and again after a menu that it
    // was chosen from has given the focus back.
    findInput.current?.focus();
    requestAnimationFrame(() => {
      findInput.current?.focus();
      if (findInput.current?.value === start) findInput.current.select();
    });
  }, [ui.open, ui.focusTick, editor]);

  useEffect(() => {
    // With nothing to find yet, what to find comes first.
    if (ui.replace && ui.open && editor && getFind(editor)?.query)
      requestAnimationFrame(() => replaceInput.current?.focus());
  }, [ui.replace, ui.open, editor]);

  if (!editor || !ui.open || !found) return null;

  const status = !found.query
    ? ''
    : done
      ? done
      : found.count === 0
        ? 'No results'
        : `${found.index + 1} of ${found.count}`;

  const go = (by: 1 | -1) => {
    setDone('');
    stepFind(editor, by);
  };
  const onFindKey = (e: ReactKeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      go(e.shiftKey ? -1 : 1);
    } else if (e.key === 'Tab' && !e.shiftKey && ui.replace) {
      // The two fields are filled in one after the other. Shift+Tab goes back over
      // the buttons between them.
      e.preventDefault();
      replaceInput.current?.focus();
    }
  };
  const onBarKey = (e: ReactKeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeFind(editor);
    }
  };
  // A button that becomes disabled drops focus; keep it in the bar instead.
  const keepFocus = () => {
    if (!getFind(editor)?.matches.length) replaceInput.current?.focus();
  };
  const doReplaceAll = () => {
    const n = replaceAll(editor, replacement);
    announce(n === 1 ? 'Replaced 1 match.' : `Replaced ${n} matches.`);
    setDone(`${n} replaced`);
    keepFocus();
  };
  const doReplace = () => {
    setDone('');
    replaceCurrent(editor, replacement);
    keepFocus();
  };

  return (
    <div className="dc-find-anchor">
      <div role="search" className="dc-find" aria-label="Find and replace" onKeyDown={onBarKey}>
        <div className="dc-find-row">
          <IconButton
            label={ui.replace ? 'Hide replace' : 'Show replace'}
            shortcut="Mod-H"
            size="sm"
            aria-expanded={ui.replace}
            onClick={() => findStore.set({ replace: !ui.replace })}
          >
            {ui.replace ? (
              <ChevronDown size={16} aria-hidden="true" />
            ) : (
              <ChevronRight size={16} aria-hidden="true" />
            )}
          </IconButton>
          <div className="dc-find-field">
            <input
              ref={findInput}
              className="dc-find-input"
              type="text"
              aria-label="Find in document"
              placeholder="Find"
              value={query}
              spellCheck={false}
              onChange={(e) => {
                setQuery(e.target.value);
                setDone('');
                setFind(editor, { query: e.target.value });
              }}
              onKeyDown={onFindKey}
            />
            <span
              className="dc-find-count"
              aria-live="polite"
              data-empty={(found.count === 0 && !done) || undefined}
            >
              {status}
            </span>
          </div>
          <IconButton
            label="Match case"
            size="sm"
            pressed={found.caseSensitive}
            onClick={() => setFind(editor, { caseSensitive: !found.caseSensitive })}
          >
            <CaseSensitive size={16} aria-hidden="true" />
          </IconButton>
          <IconButton
            label="Whole word"
            size="sm"
            pressed={found.wholeWord}
            onClick={() => setFind(editor, { wholeWord: !found.wholeWord })}
          >
            <WholeWord size={16} aria-hidden="true" />
          </IconButton>
          <span className="dc-find-divider" aria-hidden="true" />
          <IconButton
            label="Previous match"
            shortcut="Shift-Enter"
            size="sm"
            disabled={!found.count}
            onClick={() => go(-1)}
          >
            <ChevronUp size={16} aria-hidden="true" />
          </IconButton>
          <IconButton
            label="Next match"
            shortcut="Enter"
            size="sm"
            disabled={!found.count}
            onClick={() => go(1)}
          >
            <ChevronDown size={16} aria-hidden="true" />
          </IconButton>
          <IconButton label="Close" shortcut="Escape" size="sm" onClick={() => closeFind(editor)}>
            <X size={16} aria-hidden="true" />
          </IconButton>
        </div>
        {ui.replace && (
          <div className="dc-find-row dc-find-replace">
            <div className="dc-find-field">
              <input
                ref={replaceInput}
                className="dc-find-input"
                type="text"
                aria-label="Replace with"
                placeholder="Replace with"
                value={replacement}
                spellCheck={false}
                onChange={(e) => setReplacement(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (isMod(e.nativeEvent)) doReplaceAll();
                    else doReplace();
                  }
                }}
              />
            </div>
            <Button size="sm" disabled={!found.count} onClick={doReplace}>
              Replace
            </Button>
            <Button size="sm" disabled={!found.count} onClick={doReplaceAll}>
              Replace all
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
