import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useCurrentEditor } from '@tiptap/react';
import type { Editor } from '@tiptap/core';
import { MessageSquareWarning, MoveHorizontal } from '@canvas/design/icons';
import {
  AI_COMMANDS,
  BarInsert,
  CanvasBar,
  CommandDropdown,
  REVIEW_KEYS,
  TitleField,
  offer,
  type CanvasBarProps,
  type Command,
  type MenuEntry,
  useAllFiles,
} from '@canvas/design';
import { useSession } from '../editor/Editor';
import { useConnection, useGone, useNotUtf8 } from '../lib/useSession';
import { usePageWidth } from '../lib/pageWidth';
import { registerCommands, runCommand, useCommands } from '../lib/commands';
import { WIDE, useMediaQuery } from '../lib/useMediaQuery';
import { notify } from '../lib/notice';
import { undoManagerOf } from '../lib/pageSteps';
import { COMMENTS_PANEL, commentsUi, useThreads } from '../features/comments';
import { readKitsAgain, useKitCommands, useKitMenu } from '../features/kits';
import { useUndoClaude } from '../features/history';
import { usePageHidden } from './usePageHidden';
import { ModeSwitch, useReviewChoices, useSuggestionList } from '../features/suggestions';
import { menuCommands, picture, runInPage } from '../features/menus';
import { useTitle } from './title';

/** What the bar and its menus take from the list of commands, beside Insert. */
const IN_BAR = new Set([
  'edit.undo',
  'edit.redo',
  'review.suggesting',
  'claude.ask',
  'claude.undo',
  'review.open',
  'review.next',
  'review.previous',
  'review.accept',
  'review.reject',
  'review.acceptAll',
  'review.rejectAll',
  'comments.next',
  'comments.previous',
  'comments.toggleResolved',
  'view.pageWidth.standard',
  'view.pageWidth.wide',
  'view.history',
  'view.commandMenu',
  'view.shortcuts',
  'export.copyMarkdown',
  'export.downloadMarkdown',
  'export.downloadWord',
  'export.downloadReviewCopy',
  'export.print',
]);

/** The top bar that every canvas has, with what it does in a document. */
export function TopBar() {
  const { editor } = useCurrentEditor();
  const { ydoc } = useSession();
  const { title, rename } = useTitle();
  const allFiles = useAllFiles();
  const { status, synced } = useConnection();
  const hidden = usePageHidden();
  const suggestions = useSuggestionList(editor);
  const threads = useThreads(ydoc).filter((t) => t.status === 'open' && t.comments[0]?.body);
  const panelOpen = usePanelOpen(editor);
  const wide = useMediaQuery(WIDE);
  const choices = useReviewChoices(!synced);
  const canUndoClaude = useUndoClaude();
  const canUndo = useCanStep(editor, 'edit.undo');
  const canRedo = useCanStep(editor, 'edit.redo');
  const width = usePageWidth();
  const kits = useKitMenu();
  const saved = useSaved();
  useTopBarHeight();
  useKitCommands();
  const canRename = !!editor && synced && !hidden && !!rename;
  // The panel holds the comments. A suggestion has its card at the foot of a narrow window, so with nothing
  // but suggestions it goes to the first of them there too.
  const opensPanel = !wide && (threads.length > 0 || panelOpen || !suggestions.length);
  const toReview = () => {
    if (!editor) return;
    if (opensPanel) runCommand('comments.panel', editor);
    else if (suggestions.length) runInPage(editor, 'review.next');
    else if (threads.length) runInPage(editor, 'comments.next');
    else notify('Nothing is open: no suggestions and no comments.');
  };
  const latest = useRef(toReview);
  latest.current = toReview;
  useEffect(
    () =>
      registerCommands([
        {
          id: 'doc.rename',
          title: 'Rename the document',
          group: 'Edit',
          keywords: ['title', 'name', 'rename'],
          when: () => canRename,
          run: () => document.querySelector<HTMLInputElement>('.dc-title-field')?.select(),
        },
        {
          id: 'review.open',
          title: 'Suggestions and comments',
          group: 'Review',
          shortcut: REVIEW_KEYS.open,
          keywords: ['review', 'feedback', 'open'],
          run: () => latest.current(),
        },
      ]),
    [canRename],
  );

  const all = useCommands();
  useRestingCursor(editor);
  const now = editor
    ? menuCommands(
        editor,
        all.filter((c) => IN_BAR.has(c.id)),
        // These leave the keys where they are, or take them themselves.
        (id) =>
          /^(edit\.|view\.(commandMenu|shortcuts)$)/.test(id)
            ? runCommand(id, editor)
            : runInPage(editor, id),
      )
    : [];
  const command = (id: string, more: Partial<Command> = {}): Command => ({
    ...(now.find((c) => c.id === id) ?? offer(id, '', () => {}, { enabled: false })),
    ...more,
  });
  const commands = (...ids: string[]) => ids.map((id) => command(id)).filter((c) => c.title);
  const suggesting = command('review.suggesting');

  return (
    <CanvasBar
      title={
        <TitleField
          label="Document"
          homeLabel="All files"
          // While nothing answers, the way there is the list that this page brings itself.
          homeHref={status === 'connected' ? allFiles : './'}
          title={title}
          editable={canRename}
          onRename={(next) => rename?.(next)}
        />
      }
      insert={editor && <InsertMenu editor={editor} disabled={hidden} />}
      undo={command('edit.undo', { enabled: canUndo && !hidden })}
      redo={command('edit.redo', { enabled: canRedo && !hidden })}
      own={{
        show: <ModeSwitch disabled={!synced} />,
        entries: suggesting.title ? [[{ ...suggesting, enabled: synced }]] : [],
      }}
      claude={{
        ask: command('claude.ask', { title: AI_COMMANDS.ask }),
        undo: command('claude.undo', {
          title: AI_COMMANDS.undo,
          enabled: canUndoClaude && synced,
        }),
        mode: choices.mode,
        hears: choices.hears,
      }}
      review={{
        suggestions: suggestions.length,
        comments: threads.length,
        open: opensPanel ? panelOpen : undefined,
        panel: COMMENTS_PANEL,
        toggle: command('review.open', { run: toReview, enabled: !!editor }),
        groups: [
          commands('review.next', 'review.previous', 'review.accept', 'review.reject').map((c) =>
            c.id === 'review.next' || c.id === 'review.previous'
              ? { ...c, enabled: suggestions.length > 0 }
              : c,
          ),
          commands('review.acceptAll', 'review.rejectAll'),
          commands('comments.next', 'comments.previous').map((c) => ({
            ...c,
            enabled: threads.length > 0,
          })),
        ],
        state: choices.state,
      }}
      view={[
        [
          {
            id: 'view.pageWidth',
            title: 'Page width',
            icon: picture(MoveHorizontal),
            within: [
              [
                command('view.pageWidth.standard', {
                  title: 'Standard',
                  checked: width === 'standard',
                }),
                command('view.pageWidth.wide', { title: 'Wide', checked: width === 'wide' }),
              ],
            ],
          },
          ...kits,
        ],
        commands('comments.toggleResolved', 'view.history'),
      ]}
      viewOpens={readKitsAgain}
      commandMenu={command('view.commandMenu')}
      shortcuts={command('view.shortcuts')}
      exports={{
        groups: [
          commands('export.copyMarkdown', 'export.downloadMarkdown'),
          commands('export.downloadWord', 'export.downloadReviewCopy', 'export.print'),
        ],
        disabled: !editor,
      }}
      saved={saved}
    />
  );
}

/** Whether the comments panel of a narrow window is open. */
function usePanelOpen(editor: Editor | null): boolean {
  const store = editor && commentsUi(editor);
  return useSyncExternalStore(
    useCallback((fn: () => void) => store?.subscribe(fn) ?? (() => {}), [store]),
    () => !!store?.get().panelOpen,
  );
}

/**
 * Publishes the top bar's height as `--dc-topbar-height`, so what sticks below it (the find bar, the
 * outline button, heading scroll targets) follows it when narrow windows wrap it to more rows.
 */
function useTopBarHeight() {
  useEffect(() => {
    const bar = document.querySelector('.dc-topbar');
    if (!bar) return;
    const root = document.documentElement;
    const set = () =>
      root.style.setProperty('--dc-topbar-height', `${bar.getBoundingClientRect().height}px`);
    set();
    const observer = new ResizeObserver(set);
    observer.observe(bar);
    return () => {
      observer.disconnect();
      root.style.removeProperty('--dc-topbar-height');
    };
  }, []);
}

function useCanStep(editor: Editor | null, id: 'edit.undo' | 'edit.redo'): boolean {
  const watch = useCallback(
    (changed: () => void) => {
      if (!editor) return () => {};
      // A step can go from one side to the other after the text has changed.
      const manager = undoManagerOf(editor);
      const stacks = ['stack-item-added', 'stack-item-popped', 'stack-cleared'] as const;
      editor.on('transaction', changed);
      for (const event of stacks) manager?.on(event, changed);
      return () => {
        editor.off('transaction', changed);
        for (const event of stacks) manager?.off(event, changed);
      };
    },
    [editor],
  );
  return useSyncExternalStore(
    watch,
    () => !!editor && (id === 'edit.undo' ? editor.can().undo() : editor.can().redo()),
  );
}

const INSERT = [
  [
    'block.image',
    'block.table',
    'insert.chart',
    'block.divider',
    'block.toggle',
    'block.codeBlock',
  ],
  ['block.mathBlock', 'block.mathInline', 'block.footnote', 'link.doc'],
  ['claude.diagram', 'claude.chart', 'claude.askHere'],
];

/** Draws again once the cursor has come to rest, as what can be done differs from place to place. */
function useRestingCursor(editor: Editor | null): void {
  const [, draw] = useState(0);
  useEffect(() => {
    if (!editor) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const moved = () => {
      clearTimeout(timer);
      timer = setTimeout(() => draw((n) => n + 1), 120);
    };
    editor.on('selectionUpdate', moved);
    return () => {
      editor.off('selectionUpdate', moved);
      clearTimeout(timer);
    };
  }, [editor]);
}

/** What can go in at the cursor, with what Claude can make there. */
function InsertMenu({ editor, disabled }: { editor: Editor; disabled: boolean }) {
  const all = useCommands();
  useRestingCursor(editor);
  const list = menuCommands(editor, all, (id) => runInPage(editor, id));
  const pick = (id: string) => list.filter((c) => c.id === id);
  const groups: MenuEntry[][] = INSERT.map((ids) => ids.flatMap(pick));
  const callouts = list
    .filter((c) => c.id.startsWith('block.callout.'))
    .map((c) => ({ ...c, title: c.title.replace(/ callout$/, '') }));
  groups[0]!.push({
    id: 'callouts',
    title: 'Callout',
    icon: picture(MessageSquareWarning),
    within: [callouts],
  });
  return (
    <CommandDropdown
      label="Insert"
      groups={groups}
      disabled={disabled}
      trigger={<BarInsert disabled={disabled} />}
    />
  );
}

/** Whether the work is saved. "Saved" only once everything typed here, offline edits too, is in the file. */
function useSaved(): CanvasBarProps['saved'] {
  const { status, synced, hasUnsyncedEdits, waitsForSave } = useConnection();
  const gone = useGone();
  const notUtf8 = useNotUtf8();
  const isHeld = gone || notUtf8;
  const waits = hasUnsyncedEdits || waitsForSave;
  const saved = status === 'connected' && synced && (isHeld || !waits);
  const word = saved
    ? isHeld
      ? 'Not saved'
      : 'Saved'
    : status === 'connected'
      ? 'Saving'
      : status === 'connecting' && !synced
        ? 'Connecting'
        : hasUnsyncedEdits
          ? 'Offline, edits kept here'
          : 'Offline';
  const state = saved
    ? isHeld
      ? 'offline'
      : 'connected'
    : status === 'connected'
      ? 'saving'
      : status;
  return { state, word, room: status === 'connected' && !isHeld ? 'Saving' : undefined };
}
