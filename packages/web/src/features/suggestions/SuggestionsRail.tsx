import {
  forwardRef,
  useEffect,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { useCurrentEditor } from '@tiptap/react';
import type { Editor } from '@tiptap/core';
import { ToggleGroup } from 'radix-ui';
import { Check, ChevronDown, Eye, X } from '@canvas/design/icons';
import { picture } from '../menus/icons';
import { Dock } from '../rail/Dock';
import { listSuggestions, type SuggestionSummary } from '@doc-canvas/core';
import { announce } from '../../lib/announce';
import { notify } from '../../lib/notice';
import {
  Button,
  Menu,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  RailLayer,
  pressesKeys,
  ReviewBar as ReviewBarView,
  SuggestionCard as SuggestionCardView,
} from '@canvas/design';
import { registerCommands } from '../../lib/commands';
import { onContextMenu } from '../../lib/contextMenu';
import { WIDE, useMediaQuery } from '../../lib/useMediaQuery';
import { isMyName, localUser } from '../../lib/user';
import { useRailLayout } from '../rail/useRailLayout';
import { useAnchors, useSuggestionList, type ShownSuggestion } from './hooks';
import {
  activeSuggestion,
  hoveredSuggestion,
  reading,
  useActiveSuggestion,
  useHoveredSuggestion,
  useReading,
  type Reading,
} from './store';
import {
  CLAUDE_KEY,
  acceptOne,
  authorLabel,
  describe,
  hasSuggestionsOf,
  rejectOne,
  settleAndStep,
  revealSuggestion,
  settle,
  step,
  suggestionAtCursor,
  toggleSuggesting,
} from './actions';
import { COMMENTS_PANEL, commentsUi, useCommentsUi } from '../comments/store';
import { SHORTCUTS } from './extension';

/**
 * Suggestion cards in the right rail, each beside its text, and the review bar. Renders into
 * `data-rail="suggestions"`; the comments feature shares the rail and the layout.
 */
export function SuggestionsRail() {
  const { editor } = useCurrentEditor();
  const list = useSuggestionList(editor);
  const active = useActiveSuggestion();
  const hovered = useHoveredSuggestion();
  const isWide = useMediaQuery(WIDE);
  const showsChanges = useReading() === 'changes';
  const wide = isWide && showsChanges;
  const layer = useRef<HTMLDivElement>(null);
  const anchors = useAnchors(editor, wide ? list : NO_SUGGESTIONS, layer);
  const placed = new Set(anchors.map((a) => a.key));
  const { top, measure } = useRailLayout('suggestions', anchors, wide ? active : null);
  useReviewCommands(editor);

  if (!editor) return null;
  const docked = isWide || !showsChanges ? undefined : list.find((s) => s.id === active);
  return (
    <>
      <RailLayer ref={layer} data-rail="suggestions">
        {wide &&
          list.map((s, i) =>
            !placed.has(s.id) ? null : (
              <SuggestionCard
                key={s.id}
                ref={measure(s.id)}
                editor={editor}
                suggestion={s}
                next={list[i + 1]?.id ?? list[i - 1]?.id}
                active={active === s.id}
                hovered={hovered === s.id}
                style={{ transform: `translateY(${top(s.id)}px)` }}
              />
            ),
          )}
      </RailLayer>
      <BesideComments editor={editor}>
        {/* Too narrow for the rail: the active suggestion's card sits above the review bar. */}
        {docked && (
          <Dock
            editor={editor}
            about={docked.id}
            from={docked.from}
            to={docked.to}
            className="dc-suggestion-dock"
            aria-label="Suggestion"
            onClose={() => activeSuggestion.set(null)}
          >
            <SuggestionCard
              key={docked.id}
              editor={editor}
              suggestion={docked}
              next={nextAfter(list, docked.id)}
              active
              hovered={false}
            />
          </Dock>
        )}
        <ReviewBar editor={editor} list={list} />
      </BesideComments>
    </>
  );
}

/** What floats at the foot of the page. A press here goes with the comments panel, which stays open. */
function BesideComments({ editor, children }: { editor: Editor; children: ReactNode }) {
  const { panelOpen } = useCommentsUi(commentsUi(editor));
  return (
    <div className="dc-review-foot" aria-controls={panelOpen ? COMMENTS_PANEL : undefined}>
      {children}
    </div>
  );
}

const NO_SUGGESTIONS: SuggestionSummary[] = [];

function nextAfter(list: readonly SuggestionSummary[], id: string): string | undefined {
  const i = list.findIndex((s) => s.id === id);
  return list[i + 1]?.id ?? list[i - 1]?.id;
}

interface CardProps {
  editor: Editor;
  suggestion: ShownSuggestion;
  /** The card to focus once this one is settled. */
  next?: string;
  active: boolean;
  hovered: boolean;
  style?: CSSProperties;
}

const SuggestionCard = forwardRef<HTMLElement, CardProps>(function SuggestionCard(
  { editor, suggestion: s, next, active, hovered, style },
  ref,
) {
  const isClaude = s.author === CLAUDE_KEY;
  const author = authorLabel(s.author);
  const summary = describe(s);

  const settleAndMove = (how: 'accept' | 'reject') => {
    if (how === 'accept') acceptOne(editor, s.id);
    else rejectOne(editor, s.id);
    const card = (id: string) =>
      document.querySelector<HTMLElement>(`[data-suggestion-card="${CSS.escape(id)}"]`);
    requestAnimationFrame(() => {
      if (!next) return editor.view.focus();
      const el = card(next);
      if (el) return el.focus();
      // Docked on a narrow screen: show the next card in the dock, then focus it.
      activeSuggestion.set(next);
      requestAnimationFrame(() => (card(next) ?? editor.view).focus());
    });
  };

  return (
    <SuggestionCardView
      ref={ref}
      author={author}
      claude={isClaude}
      active={active || hovered}
      reason={s.reason || s.format || ''}
      deleted={s.format ? '' : s.deleted}
      inserted={s.inserted}
      summary={summary}
      acceptShortcut={active ? SHORTCUTS.accept : undefined}
      rejectShortcut={active ? SHORTCUTS.reject : undefined}
      onAccept={() => settleAndMove('accept')}
      onReject={() => settleAndMove('reject')}
      data-suggestion-card={s.id}
      style={style}
      onMouseEnter={() => hoveredSuggestion.set(s.id)}
      onMouseLeave={() => hoveredSuggestion.set(null)}
      onFocus={() => activeSuggestion.set(s.id)}
      onClick={(e) => {
        if ((e.target as Element).closest('button')) return;
        revealSuggestion(editor, s, false);
      }}
      onContextMenu={(e) =>
        onContextMenu(e, () => ({
          label: 'Suggestion actions',
          sections: [
            [
              {
                label: 'Accept',
                icon: picture(Check),
                run: () => settleAndMove('accept'),
              },
              { label: 'Reject', icon: picture(X), run: () => settleAndMove('reject') },
            ],
            [
              {
                label: 'Show in the document',
                icon: picture(Eye),
                run: () => {
                  // The page may have changed while the menu was open.
                  const now = listSuggestions(editor.state.doc).find((x) => x.id === s.id);
                  if (now) revealSuggestion(editor, now);
                  else notify('That suggestion is no longer open.');
                },
              },
            ],
          ],
        }))
      }
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter') settleAndMove('accept');
        else if (e.key === 'Backspace' || e.key === 'Delete') settleAndMove('reject');
      }}
    />
  );
});

const READINGS: { value: Reading; label: string; title: string }[] = [
  { value: 'changes', label: 'Changes', title: 'Show what changes' },
  { value: 'new', label: 'New', title: 'Read the page with every suggestion accepted' },
  { value: 'old', label: 'Old', title: 'Read the page as it was' },
];

/** Reads the page clean, as it would be or as it was, before deciding on it as a whole. */
function ReadingSwitch() {
  const now = useReading();
  return (
    <ToggleGroup.Root
      type="single"
      className="dc-mode-switch"
      aria-label="Read the page"
      value={now}
      onValueChange={(v) => {
        const next = READINGS.find((r) => r.value === v);
        if (!next) return;
        activeSuggestion.set(null);
        reading.set(next.value);
        announce(`${next.title}.`);
      }}
    >
      {READINGS.map(({ value, label, title }) => (
        <ToggleGroup.Item key={value} value={value} className="dc-mode-item" title={title}>
          {label}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}

function ReviewBar({ editor, list }: { editor: Editor; list: SuggestionSummary[] }) {
  const shown = list.length > 0;
  const tight = useMediaQuery('(max-width: 480px)');
  const active = useActiveSuggestion();
  // While the bar floats over the page, the page keeps room below its end and scrolls focused text
  // and cards clear of it, by the bar's own height: it can take a second row.
  useLayoutEffect(() => {
    const bar = shown ? document.querySelector<HTMLElement>('.dc-review-bar') : null;
    if (!bar) return;
    const root = document.documentElement;
    const measure = () => root.style.setProperty('--review-bar-height', `${bar.offsetHeight}px`);
    measure();
    root.toggleAttribute('data-review-bar', true);
    const observer = new ResizeObserver(measure);
    observer.observe(bar, { box: 'border-box' });
    return () => {
      observer.disconnect();
      root.removeAttribute('data-review-bar');
      root.style.removeProperty('--review-bar-height');
    };
  }, [shown]);
  if (!shown) return null;
  const authors = [...new Set(list.map((s) => s.author))].sort((a, b) =>
    a === CLAUDE_KEY
      ? -1
      : b === CLAUDE_KEY
        ? 1
        : isMyName(a)
          ? -1
          : isMyName(b)
            ? 1
            : a < b
              ? -1
              : 1,
  );
  const countBy = (a: string) => list.filter((s) => s.author === a).length;
  const whose = (a: string) => (a === CLAUDE_KEY ? 'AI' : isMyName(a) ? 'Mine' : `${a}’s`);
  const at = list.findIndex((s) => s.id === active);

  const settleMenu = (how: 'accept' | 'reject') => {
    const all = how === 'accept' ? 'Accept all' : 'Reject all';
    const variant = how === 'accept' ? 'secondary' : 'ghost';
    // A menu only where there is a choice.
    if (authors.length === 1)
      return (
        <Button size="sm" variant={variant} onClick={() => settle(editor, how)}>
          {all}
        </Button>
      );
    return (
      <Menu
        label={how === 'accept' ? 'Accept suggestions' : 'Reject suggestions'}
        align="center"
        trigger={
          <Button size="sm" variant={variant}>
            {all}
            <ChevronDown size={14} aria-hidden="true" />
          </Button>
        }
      >
        <MenuLabel>{how === 'accept' ? 'Accept' : 'Reject'}</MenuLabel>
        <MenuItem
          onSelect={() => settle(editor, how)}
        >{`All suggestions (${list.length})`}</MenuItem>
        <MenuSeparator />
        {authors.map((a) => (
          <MenuItem key={a} onSelect={() => settle(editor, how, a)}>
            {`${whose(a)} only (${countBy(a)})`}
          </MenuItem>
        ))}
      </Menu>
    );
  };

  return (
    <ReviewBarView
      // A phone keeps the number; the toolbar's name says what it counts.
      count={
        tight
          ? String(list.length)
          : at >= 0 && list.length > 1
            ? `${at + 1} of ${list.length} suggestions`
            : list.length === 1
              ? '1 suggestion'
              : `${list.length} suggestions`
      }
      previousShortcut={SHORTCUTS.previous}
      nextShortcut={SHORTCUTS.next}
      onPrevious={() => step(editor, -1)}
      onNext={() => step(editor, 1)}
    >
      <ReadingSwitch />
      {settleMenu('accept')}
      {settleMenu('reject')}
    </ReviewBarView>
  );
}

/** Review actions in the command registry, so the command menu and other features can run them. */
function useReviewCommands(editor: Editor | null) {
  // Before the page has been clicked nothing has focus, and the keys go to the first suggestion too.
  // The window waits while the dialog for printing is open, so this is there when it closes.
  useEffect(() => {
    const say = () => {
      if (editor && hasSuggestionsOf(editor))
        notify(
          'Open suggestions are not printed. Accept them first to have them on paper or in the PDF.',
        );
    };
    addEventListener('afterprint', say);
    return () => removeEventListener('afterprint', say);
  }, [editor]);

  useEffect(() => {
    if (!editor) return;
    const onKey = (e: KeyboardEvent) => {
      if (document.activeElement && document.activeElement !== document.body) return;
      const by = pressesKeys(e, SHORTCUTS.next) ? 1 : pressesKeys(e, SHORTCUTS.previous) ? -1 : 0;
      if (!by) return;
      e.preventDefault();
      step(editor, by);
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [editor]);
  useEffect(() => {
    if (!editor) return;
    const me = () => localUser().name;
    return registerCommands([
      {
        id: 'review.suggesting',
        title: 'Switch between editing and suggesting',
        group: 'Review',
        shortcut: SHORTCUTS.toggle,
        keywords: ['suggest', 'track changes', 'mode'],
        run: () => toggleSuggesting(),
      },
      {
        id: 'review.next',
        title: 'Next suggestion',
        group: 'Review',
        shortcut: SHORTCUTS.next,
        run: (e) => step(e, 1),
      },
      {
        id: 'review.previous',
        title: 'Previous suggestion',
        group: 'Review',
        shortcut: SHORTCUTS.previous,
        run: (e) => step(e, -1),
      },
      {
        id: 'review.accept',
        title: 'Accept this suggestion',
        group: 'Review',
        shortcut: SHORTCUTS.accept,
        when: (e) => !!suggestionAtCursor(e),
        run: (e) => {
          const s = suggestionAtCursor(e);
          if (s) settleAndStep(e, 'accept', s.id);
        },
      },
      {
        id: 'review.reject',
        title: 'Reject this suggestion',
        group: 'Review',
        shortcut: SHORTCUTS.reject,
        when: (e) => !!suggestionAtCursor(e),
        run: (e) => {
          const s = suggestionAtCursor(e);
          if (s) settleAndStep(e, 'reject', s.id);
        },
      },
      {
        id: 'review.acceptAll',
        title: 'Accept all suggestions',
        group: 'Review',
        when: (e) => hasSuggestionsOf(e),
        run: (e) => settle(e, 'accept'),
      },
      {
        id: 'review.rejectAll',
        title: 'Reject all suggestions',
        group: 'Review',
        when: (e) => hasSuggestionsOf(e),
        run: (e) => settle(e, 'reject'),
      },
      {
        id: 'review.acceptClaude',
        title: 'Accept AI suggestions',
        group: 'Review',
        when: (e) => hasSuggestionsOf(e, CLAUDE_KEY),
        run: (e) => settle(e, 'accept', CLAUDE_KEY),
      },
      {
        id: 'review.rejectClaude',
        title: 'Reject AI suggestions',
        group: 'Review',
        when: (e) => hasSuggestionsOf(e, CLAUDE_KEY),
        run: (e) => settle(e, 'reject', CLAUDE_KEY),
      },
      {
        id: 'review.acceptMine',
        title: 'Accept my suggestions',
        group: 'Review',
        when: (e) => hasSuggestionsOf(e, me()),
        run: (e) => settle(e, 'accept', me()),
      },
      {
        id: 'review.rejectMine',
        title: 'Reject my suggestions',
        group: 'Review',
        when: (e) => hasSuggestionsOf(e, me()),
        run: (e) => settle(e, 'reject', me()),
      },
    ]);
  }, [editor]);

  // The mode switch works wherever focus is: in the page, on a card or in the top bar.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'KeyS' && (e.ctrlKey || e.metaKey) && e.altKey && e.shiftKey) {
        e.preventDefault();
        toggleSuggesting();
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);
}
