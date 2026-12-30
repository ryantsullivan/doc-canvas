import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { Dialog } from 'radix-ui';
import { FileText, Search } from '@canvas/design/icons';
import { createStore, useStore } from '../navigation/store';
import { Kbd } from '@canvas/design';
import { searchText } from './api';
import { fuzzyFilter } from './fuzzy';
import { docHref, navigate } from './navigate';
import { reviewLabels, useDocs } from './useDocs';

export const switcherStore = createStore({ open: false });
export const openQuickSwitcher = () => switcherStore.set({ open: true });

/** Mod-P anywhere in the canvas: a list of docs with a fuzzy filter, driven from the keyboard. */
export function QuickSwitcher({ current }: { current?: string }) {
  const { open } = useStore(switcherStore);
  const setOpen = (o: boolean) => switcherStore.set({ open: o });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        switcherStore.set({ open: !switcherStore.get().open });
      }
    };
    addEventListener('keydown', onKey, true);
    return () => removeEventListener('keydown', onKey, true);
  }, []);

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="dc-switcher-overlay" />
        <Dialog.Content className="dc-switcher" aria-describedby={undefined}>
          <Dialog.Title className="dc-sr-only">Switch document</Dialog.Title>
          {open && <SwitcherBody current={current} onDone={() => setOpen(false)} />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** How long nothing is typed before the text of the docs is searched, in ms. */
const PAUSE = 150;
const NO_HITS = { words: '', docs: [] as { path: string; text: string }[] };

/** The docs that have the words in their text. What was found before stays while more is typed. */
function useHits(query: string) {
  const [hits, setHits] = useState(NO_HITS);
  useEffect(() => {
    const words = query.trim();
    if (!words) return setHits(NO_HITS);
    let live = true;
    const timer = setTimeout(() => {
      searchText(words).then(
        (docs) => live && setHits({ words, docs }),
        // The titles are searched all the same.
        () => live && setHits({ words, docs: [] }),
      );
    }, PAUSE);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query]);
  return hits;
}

/** A line of Markdown without the signs that a reader does not see. */
const plain = (line: string) =>
  line
    .replace(/^\s*(?:#{1,6}|[-+*]|\d+[.)]|>)\s+/, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__|~~|==|`/g, '');

function SwitcherBody({ current, onDone }: { current?: string; onDone: () => void }) {
  const docs = useDocs();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  const hits = useHits(query);
  const results = useMemo(() => {
    const all = docs.docs ?? [];
    // The open doc goes last when nothing is typed: the switcher is for going somewhere else.
    const ordered = query
      ? all
      : [...all.filter((d) => d.path !== current), ...all.filter((d) => d.path === current)];
    const named = fuzzyFilter(ordered, query);
    // Then those that have the words in their text, each with the line that has them.
    const within = hits.docs.flatMap((hit) => {
      const doc = all.find((d) => d.path === hit.path);
      return doc && !named.includes(doc) ? [{ ...doc, line: plain(hit.text) }] : [];
    });
    return [...named.map((doc) => ({ ...doc, line: '' })), ...within].slice(0, 50);
  }, [docs.docs, query, current, hits]);

  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const go = ({ path, line }: (typeof results)[number]) => {
    onDone();
    // Found in its text, it opens at the words.
    const words = line && path !== current ? `&words=${encodeURIComponent(query.trim())}` : '';
    navigate(docHref(path) + words);
  };

  const onKey = (e: ReactKeyboardEvent) => {
    const n = results.length;
    if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n')) {
      e.preventDefault();
      if (n) setActive((a) => (a + 1) % n);
    } else if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p' && !e.metaKey)) {
      e.preventDefault();
      if (n) setActive((a) => (a - 1 + n) % n);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const d = results[active];
      if (d) go(d);
    }
  };

  return (
    <>
      <div className="dc-switcher-search">
        <Search size={16} aria-hidden="true" />
        <input
          autoFocus
          className="dc-switcher-input"
          role="combobox"
          aria-label="Find a document"
          aria-expanded="true"
          aria-controls="dc-switcher-list"
          aria-activedescendant={results[active] ? `dc-switcher-${active}` : undefined}
          aria-autocomplete="list"
          placeholder="Find a document by its title or its text"
          value={query}
          spellCheck={false}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKey}
        />
      </div>
      <ul
        ref={list}
        id="dc-switcher-list"
        role="listbox"
        aria-label="Documents"
        className="dc-switcher-list"
      >
        {results.map((d, i) => (
          <li
            key={d.path}
            id={`dc-switcher-${i}`}
            data-index={i}
            role="option"
            aria-selected={i === active}
            className="dc-switcher-option"
            onMouseMove={() => setActive(i)}
            onClick={() => go(d)}
          >
            <FileText size={15} aria-hidden="true" className="dc-switcher-icon" />
            <span className="dc-switcher-text">
              <span className="dc-switcher-title">{d.title}</span>
              <span className="dc-switcher-path">{d.line || d.path}</span>
            </span>
            {d.path === current ? (
              <span className="dc-switcher-badge">Open</span>
            ) : d.reviewState !== 'draft' ? (
              <span className="dc-switcher-badge" data-state={d.reviewState}>
                {reviewLabels[d.reviewState]}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
      {docs.status === 'ready' && results.length === 0 && hits.words === query.trim() && (
        <p className="dc-switcher-empty">{query ? 'No documents match.' : 'No documents yet.'}</p>
      )}
      {docs.status === 'error' && (
        <p className="dc-switcher-empty">The canvas is not answering. Try again in a moment.</p>
      )}
      <footer className="dc-switcher-footer">
        <span>
          <Kbd keys="↑" /> <Kbd keys="↓" /> to move
        </span>
        <span>
          <Kbd keys="Enter" /> to open
        </span>
        <span>
          <Kbd keys="Esc" /> to close
        </span>
      </footer>
    </>
  );
}
