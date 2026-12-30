import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { EditorContent, useCurrentEditor, useEditor } from '@tiptap/react';
import type { Node as PMNode } from '@tiptap/pm/model';
import { coreExtensions, parseMarkdown } from '@doc-canvas/core';
import { Button, SidePanel } from '@canvas/design';
import { useSession } from '../../editor/Editor';
import { announce } from '../../lib/announce';
import { asStudioStep } from '../../lib/pageSteps';
import { notifyStep } from '../../lib/stepNotice';
import { clearNotice, notify } from '../../lib/notice';
import { registerCommands } from '../../lib/commands';
import { withFeatures } from '../../editor/extensions';
import { blockViews } from '../blocks';
import { historyApi, StudioError, type VersionEntry } from './api';
import { versionChanges } from './changes';
import { historyUi, useHistoryUi } from './store';

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
export const formatWhen = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : dateFormat.format(d);
};

/** Where focus was before the panel opened, to return it there on close. */
let returnFocus: HTMLElement | null = null;

/** Opens the version history panel, or goes back to it. */
export function openHistory(): void {
  if (!historyUi.get().open) {
    const active = document.activeElement;
    // From a menu, focus sits in the menu that is closing: return to the page instead.
    returnFocus =
      active instanceof HTMLElement && active !== document.body && !active.closest('[role="menu"]')
        ? active
        : null;
    flushSync(() => historyUi.set({ open: true }));
  }
  // In a narrow window an earlier version stands in for the panel: go back to the list.
  if (!document.querySelector('.dc-history')?.checkVisibility())
    flushSync(() => historyUi.set({ viewing: null }));
  // At once, so the menu this came from does not take focus back as it closes.
  const panel = document.querySelector('.dc-history');
  // Without versions there is no list, and Close is the first button.
  (
    panel?.querySelector<HTMLElement>('.dc-history-item') ?? panel?.querySelector('button')
  )?.focus();
}

const PANEL_ID = 'dc-history';

/** Closes the list. An earlier version stays in sight, with the way back to the current one. */
function closeHistory(): void {
  historyUi.set({ open: false });
  const target = returnFocus;
  returnFocus = null;
  // Unless the panel gave the focus back, or a press beside it took the focus elsewhere.
  requestAnimationFrame(() => {
    for (const el of [
      target,
      document.querySelector<HTMLElement>('.dc-history-banner button'),
      document.querySelector<HTMLElement>('.dc-page:not(.dc-history-page) [contenteditable]'),
    ])
      if (!hasFocus()) el?.focus();
  });
}

/**
 * Version history: the commits that changed the doc and the studio's snapshots, newest first.
 * Choosing one shows the doc as it was in place of the page, with Restore.
 */
export function HistoryPanel() {
  const session = useSession();
  const ui = useHistoryUi();
  const [versions, setVersions] = useState<VersionEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(
    () =>
      registerCommands([
        {
          id: 'view.history',
          title: 'Version history',
          group: 'View',
          keywords: ['history', 'versions', 'restore', 'commits', 'snapshot', 'revert'],
          run: () => openHistory(),
        },
      ]),
    [],
  );

  const refresh = useCallback(async () => {
    try {
      setVersions(await historyApi.versions(session.path));
      setError(null);
    } catch {
      setError('The history could not be read.');
    }
  }, [session.path]);

  useEffect(() => {
    if (ui.open) void refresh();
  }, [ui.open, ui.revision, refresh]);

  const panel = useRef<HTMLDivElement>(null);
  // Leaving an earlier version takes its buttons away: focus goes to the current one in the list.
  const viewed = useRef(ui.viewing);
  useEffect(() => {
    if (viewed.current && !ui.viewing && ui.open && !hasFocus())
      panel.current?.querySelector<HTMLElement>('.dc-history-item')?.focus();
    viewed.current = ui.viewing;
  }, [ui.viewing, ui.open]);

  if (!ui.open) return null;
  return (
    <SidePanel
      ref={panel}
      id={PANEL_ID}
      mode="panel"
      open
      title="Version history"
      className="dc-history"
      onClose={closeHistory}
    >
      {error && <p className="dc-history-empty">{error}</p>}
      {versions && versions.length === 0 && (
        <p className="dc-history-empty">
          No versions yet. Commits that change this document, and versions that the canvas saves
          while you work, show up here.
        </p>
      )}
      {versions && versions.length > 0 && (
        <ol className="dc-history-list" aria-label="Versions, newest first">
          <li>
            <button
              type="button"
              className="dc-history-item"
              aria-current={ui.viewing === null ? 'true' : undefined}
              onClick={() => historyUi.set({ viewing: null })}
            >
              <span className="dc-history-when">Current version</span>
              <span className="dc-history-what">What everyone sees now</span>
            </button>
          </li>
          {versions.map((v) => (
            <li key={v.id}>
              <button
                type="button"
                className="dc-history-item"
                data-kind={v.kind}
                aria-current={ui.viewing === v.id ? 'true' : undefined}
                onClick={() => historyUi.set({ viewing: v.id })}
              >
                <span className="dc-history-when">{formatWhen(v.date)}</span>
                <span className="dc-history-what">{v.message}</span>
                <span className="dc-history-who">
                  {v.kind === 'git' ? `Commit by ${v.author}` : 'Saved by the canvas'}
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </SidePanel>
  );
}

/** Whether anything in sight has focus. */
function hasFocus(): boolean {
  const active = document.activeElement;
  return !!active && active !== document.body && active.checkVisibility();
}

/** Brings back the doc as it was before a version was restored. */
async function undoRestore(path: string, snapshot: string): Promise<void> {
  try {
    await historyApi.restore(path, snapshot);
    historyUi.set({ revision: historyUi.get().revision + 1 });
    announce('The document is as it was before the restore.');
  } catch {
    notify('The restore could not be undone. The version before it is in the history.');
  }
}

/** The chosen version, shown read-only in place of the page, with Restore and Back. */
export function HistoryPreview() {
  const { viewing } = useHistoryUi();
  // Its editor is made only then: a document would open later for it.
  return viewing && <Preview viewing={viewing} />;
}

function Preview({ viewing }: { viewing: string }) {
  const session = useSession();
  const { editor: page } = useCurrentEditor();
  const { open } = useHistoryUi();
  const [markdown, setMarkdown] = useState<string | null>(null);
  /** The version before the one that is shown. */
  const [before, setBefore] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [entry, setEntry] = useState<VersionEntry | null>(null);
  const [restoring, setRestoring] = useState(false);

  useEffect(() => {
    setMarkdown(null);
    setBefore(null);
    setFailed(false);
    let live = true;
    const read = async () => {
      const [md, list] = await Promise.all([
        historyApi.version(session.path, viewing),
        historyApi.versions(session.path),
      ]);
      const at = list.findIndex((v) => v.id === viewing);
      const older = at < 0 ? undefined : list[at + 1];
      // Without the one before it, the version is shown as it was.
      const earlier = older
        ? await historyApi.version(session.path, older.id).catch(() => null)
        : null;
      if (!live) return;
      setMarkdown(md);
      setBefore(earlier);
      setEntry(list[at] ?? null);
    };
    read().catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [viewing, session.path]);

  const editor = useEditor(
    {
      extensions: [
        ...withFeatures(coreExtensions(), blockViews(session.path)),
        versionChanges(before === null ? null : parseMarkdown(before).doc),
      ],
      editable: false,
      content: markdown === null ? '' : parseMarkdown(markdown).doc,
      editorProps: { attributes: { 'aria-label': 'The document as it was', class: 'dc-prose' } },
    },
    [markdown, before],
  );

  // It opens at its start, or at the first change where that is further down. The page is where it was after.
  const [leftAt] = useState(() => scrollY);
  const view = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (markdown === null) return;
    scrollTo({ top: 0, behavior: 'instant' });
    const changed = view.current?.querySelector(
      '.dc-history-page :is(ins, del, .dc-version-added, .dc-version-removed)',
    );
    if (changed && changed.getBoundingClientRect().bottom > innerHeight - 60)
      changed.scrollIntoView({ block: 'center', behavior: 'instant' });
  }, [markdown, before, editor]);
  useLayoutEffect(
    () => () => void requestAnimationFrame(() => scrollTo({ top: leftAt, behavior: 'instant' })),
    [leftAt],
  );

  // In a narrow window the version takes the place of the panel, and of what had focus there.
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!hasFocus()) back.current?.focus();
  }, [viewing]);

  const when = entry ? formatWhen(entry.date) : '';

  const restore = async () => {
    setRestoring(true);
    try {
      const ask = (mark?: string) => historyApi.restore(session.path, viewing, mark);
      const { answer, step } = page
        ? await asStudioStep(page, session, ask)
        : { answer: await ask(), step: null };
      const { snapshot } = answer;
      clearNotice();
      historyUi.set({ viewing: null, revision: historyUi.get().revision + 1 });
      const said = `Restored the version from ${when}. The document as it was before is kept in the history.`;
      if (snapshot)
        notifyStep(page, said, step, {
          otherwise: () => void undoRestore(session.path, snapshot),
        });
      else notify(said);
    } catch (err) {
      notify(
        err instanceof StudioError && err.status === 409
          ? 'Resolve the git conflict in this document first, then restore.'
          : 'The version could not be restored.',
      );
    } finally {
      setRestoring(false);
    }
  };

  return (
    <section
      ref={view}
      className="dc-history-preview"
      // Presses here go with the list, which stays open beside it.
      aria-controls={open ? PANEL_ID : undefined}
      aria-label={`Version from ${when}`}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        historyUi.set({ viewing: null });
      }}
    >
      <div className="dc-history-banner" role="status">
        <span className="dc-history-banner-text">
          <span>{when ? `Viewing the version from ${when}` : 'Viewing an earlier version'}</span>
          {entry && <span className="dc-history-banner-what">{entry.message}</span>}
          {before !== null && before !== markdown && (
            <span className="dc-history-key">
              Since the version before: <ins>added</ins> <del>removed</del>
            </span>
          )}
          {editor && drawsFiles(editor.state.doc) && (
            <span className="dc-history-key">
              Charts and drawings that come from a file show what is in it now.
            </span>
          )}
        </span>
        <span className="dc-history-banner-actions">
          <Button
            ref={back}
            size="sm"
            variant="ghost"
            onClick={() => historyUi.set({ viewing: null })}
          >
            Back to current
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={markdown === null || restoring}
            onClick={() => void restore()}
          >
            Restore this version
          </Button>
        </span>
      </div>
      {failed ? (
        <p className="dc-history-empty">This version could not be read.</p>
      ) : (
        <EditorContent editor={editor} className="dc-page dc-history-page" />
      )}
    </section>
  );
}

/** Whether something in the doc is drawn from another file, whose own versions are not kept here. */
function drawsFiles(doc: PMNode): boolean {
  let found = false;
  doc.descendants((node) => {
    found ||= ['chart', 'diagram'].includes(node.type.name) && !!node.attrs.src;
    return !found;
  });
  return found;
}
