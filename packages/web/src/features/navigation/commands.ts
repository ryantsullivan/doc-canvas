import type { Editor } from '@tiptap/core';
import * as Y from 'yjs';
import { yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import {
  ROUTES,
  Y_KEYS,
  docSchema,
  listSuggestions,
  serializeMarkdown,
  type PMNode as JSONNode,
} from '@doc-canvas/core';
import { registerCommands } from '../../lib/commands';
import { announce } from '../../lib/announce';
import { notify } from '../../lib/notice';
import type { DocSession } from '../../lib/session';
import { openQuickSwitcher } from '../workspace/QuickSwitcher';
import { goToAllFiles } from '../workspace/navigate';
import { NEW_DOC_KEY, openNewDoc } from '../workspace/NewDoc';
import { deleteBlock, duplicateBlock, moveBlock } from './blocks/blockOps';
import { markdownOf } from './clipboard/clipboardExtension';
import { closeFind, findStore, openFind } from './find/FindBar';
import { stepFind } from './find/findExtension';
import { toggleOutline } from './outline/Outline';
import { exportChecksStore, type ExportBlocker, type ExportFormat } from './export/checksStore';

/** Whether anything in the doc is still a suggestion. */
function hasSuggestions(ydoc: Y.Doc): boolean {
  const json = yXmlFragmentToProsemirrorJSON(ydoc.getXmlFragment(Y_KEYS.FRAGMENT));
  return listSuggestions(docSchema().nodeFromJSON(json)).length > 0;
}

/**
 * Copies the selection as Markdown, or the whole doc (frontmatter included, as on disk) when nothing
 * is selected or `whole` is set.
 */
export async function copyAsMarkdown(
  editor: Editor,
  session: DocSession,
  whole = false,
): Promise<void> {
  const { from, to } = editor.state.selection;
  const empty = whole || editor.state.selection.empty;
  const md = empty ? docMarkdown(editor, session) : markdownOf(editor, { from, to });
  try {
    await navigator.clipboard.writeText(md);
    notify(empty ? 'Copied the document as Markdown.' : 'Copied the selection as Markdown.');
  } catch {
    notify('The browser did not allow copying. Select the text and press the copy keys instead.');
  }
}

/** The whole doc as the studio writes it to disk: frontmatter, and open suggestions left out. */
function docMarkdown(editor: Editor, session: DocSession): string {
  return serializeMarkdown(editor.getJSON() as JSONNode, {
    frontmatter: session.getMeta('frontmatter') ?? null,
    suggestions: 'original',
  });
}

export function downloadMarkdown(editor: Editor, session: DocSession): void {
  const md = docMarkdown(editor, session);
  const name = session.path.split('/').pop() || 'document.md';
  save(new Blob([md], { type: 'text/markdown;charset=utf-8' }), name);
  notify(`Downloaded ${name}. ${WHERE}`);
}

export type { ExportFormat };

const FORMAT_NAMES: Record<ExportFormat, string> = { docx: 'Word file', html: 'review copy' };

/** The page cannot know which folder the browser saves to. */
const WHERE = 'It is with your browser’s downloads.';

/** Doc paths with an export on its way, so a second press does not start another. */
const exporting = new Set<string>();

/**
 * Downloads the doc as the studio renders it: Word, or the offline review copy that reviewers open
 * in a browser to comment, and print to save a PDF. Both follow the live doc, comments included;
 * the page's snapshot goes along so the studio waits for the last keystrokes. When the checks find
 * problems, the Export checks dialog lists them and can download anyway.
 */
export async function downloadExport(
  session: DocSession,
  format: ExportFormat,
  anyway = false,
): Promise<void> {
  const key = `${session.path}\n${format}`;
  if (exporting.has(key)) return;
  exporting.add(key);
  try {
    const query = new URLSearchParams({
      doc: session.path,
      format,
      ...(anyway ? { anyway: '1' } : {}),
    });
    const snapshot = Y.encodeSnapshot(Y.snapshot(session.ydoc));
    const res = await fetch(`${ROUTES.export}?${query}`, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'content-type': 'application/octet-stream' },
      body: new Blob([snapshot as Uint8Array<ArrayBuffer>]),
    });
    // The person moved to another doc meanwhile: this answer is about one they left.
    if (session.ydoc.isDestroyed) return;
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        blockers?: ExportBlocker[];
      };
      if (session.ydoc.isDestroyed) return;
      if (body.blockers?.length) {
        exportChecksStore.set({
          open: true,
          path: session.path,
          format,
          blockers: body.blockers,
        });
        return;
      }
      notify(body.error ?? `The canvas could not make the ${FORMAT_NAMES[format]}.`);
      return;
    }
    const isSuggested = hasSuggestions(session.ydoc);
    const file = await res.blob();
    if (session.ydoc.isDestroyed) return;
    const base = (session.path.split('/').pop() || 'document').replace(/\.(md|markdown)$/i, '');
    const name = `${base}.${format}`;
    save(file, name);
    notify(
      format === 'html'
        ? `Downloaded ${name}. ${WHERE} Open it to comment, or print it to save a PDF.${isSuggested ? ' Open suggestions show in both, as they do here.' : ''}`
        : `Downloaded ${name}. ${WHERE}${isSuggested ? ` Open suggestions are not in it.` : ''}${aboutPictures(session.ydoc)}`,
    );
  } catch {
    if (session.ydoc.isDestroyed) return;
    notify(
      `The ${FORMAT_NAMES[format]} was not made, because the canvas did not answer. Try again in a moment.`,
    );
  } finally {
    exporting.delete(key);
  }
}

/** What to say about pictures that some readers will not see. */
function aboutPictures(ydoc: Y.Doc): string {
  const images = ydoc.getXmlFragment('default').querySelectorAll('image') as Y.XmlElement[];
  const count = (which: (image: Y.XmlElement) => boolean, one: string, more: string) => {
    const n = images.filter(which).length;
    if (!n) return '';
    return n === 1 ? ` One picture ${one}.` : ` ${n} pictures ${more}.`;
  };
  return (
    count((i) => !i.getAttribute('alt'), 'has no alt text', 'have no alt text') +
    count(
      (i) => /^https?:/i.test(String(i.getAttribute('src'))),
      'is on another website, so the file has its alt text instead',
      'are on other websites, so the file has their alt text instead',
    )
  );
}

function save(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Starts a doc link at the cursor, as typing "@" does. */
function linkDoc(editor: Editor) {
  const { $from } = editor.state.selection;
  const before = $from.parent.textBetween(Math.max(0, $from.parentOffset - 1), $from.parentOffset);
  editor
    .chain()
    .focus()
    .insertContent(before && !/\s/.test(before) ? ' @' : '@')
    .run();
}

export function registerNavigationCommands(session: DocSession): () => void {
  return registerCommands([
    {
      id: 'view.outline',
      title: 'Show or hide the outline',
      group: 'View',
      keywords: ['table of contents', 'headings', 'toc'],
      run: () => announce(toggleOutline() ? 'Outline hidden.' : 'Outline shown.'),
    },
    {
      id: 'find.open',
      title: 'Find in document',
      group: 'Navigate',
      shortcut: 'Mod-F',
      keywords: ['search'],
      run: (e) => openFind(e),
    },
    {
      id: 'find.replace',
      title: 'Find and replace',
      group: 'Navigate',
      shortcut: 'Mod-H',
      keywords: ['search', 'substitute'],
      run: (e) => openFind(e, true),
    },
    {
      id: 'find.next',
      title: 'Next match',
      group: 'Navigate',
      shortcut: 'Mod-G',
      when: () => findStore.get().open,
      run: (e) => stepFind(e, 1),
    },
    {
      id: 'find.previous',
      title: 'Previous match',
      group: 'Navigate',
      shortcut: 'Mod-Shift-G',
      when: () => findStore.get().open,
      run: (e) => stepFind(e, -1),
    },
    {
      id: 'find.close',
      title: 'Close find',
      group: 'Navigate',
      when: () => findStore.get().open,
      run: (e) => closeFind(e),
    },
    {
      id: 'block.moveUp',
      title: 'Move block up',
      group: 'Edit',
      shortcut: 'Mod-Shift-ArrowUp',
      run: (e) => void moveBlock(e, -1),
    },
    {
      id: 'block.moveDown',
      title: 'Move block down',
      group: 'Edit',
      shortcut: 'Mod-Shift-ArrowDown',
      run: (e) => void moveBlock(e, 1),
    },
    {
      id: 'block.duplicate',
      title: 'Duplicate block',
      group: 'Edit',
      keywords: ['copy'],
      run: (e) => void duplicateBlock(e),
    },
    {
      id: 'block.delete',
      title: 'Delete block',
      group: 'Edit',
      keywords: ['remove'],
      run: (e) => void deleteBlock(e),
    },
    {
      id: 'clipboard.copyMarkdown',
      title: 'Copy as Markdown',
      group: 'Export',
      keywords: ['clipboard', 'export'],
      run: (e) => void copyAsMarkdown(e, session),
    },
    {
      id: 'export.copyMarkdown',
      title: 'Copy the document as Markdown',
      group: 'Export',
      keywords: ['clipboard', 'export', 'whole'],
      run: (e) => void copyAsMarkdown(e, session, true),
    },
    {
      id: 'export.downloadMarkdown',
      title: 'Download as Markdown',
      group: 'Export',
      keywords: ['save', 'file', 'export'],
      run: (e) => downloadMarkdown(e, session),
    },
    {
      id: 'export.downloadWord',
      title: 'Download as Word',
      group: 'Export',
      keywords: ['docx', 'save', 'file', 'export', 'office'],
      run: () => void downloadExport(session, 'docx'),
    },
    {
      id: 'export.print',
      title: 'Print or save as PDF',
      group: 'Navigate',
      keywords: ['pdf', 'paper', 'export', 'share'],
      // Once the menu that this came from has gone.
      run: () => void setTimeout(() => print(), 50),
    },
    {
      id: 'export.downloadReviewCopy',
      title: 'Download a review copy',
      group: 'Export',
      keywords: ['html', 'pdf', 'print', 'share', 'reviewers', 'offline', 'export'],
      run: () => void downloadExport(session, 'html'),
    },
    {
      id: 'link.doc',
      title: 'Link to a document',
      group: 'Insert',
      keywords: ['mention', 'reference', '@'],
      run: linkDoc,
    },
    {
      id: 'workspace.switch',
      title: 'Switch document',
      group: 'Navigate',
      shortcut: 'Mod-P',
      keywords: ['open', 'go to', 'quick switcher', 'documents', 'files'],
      run: () => openQuickSwitcher(),
    },
    {
      id: 'workspace.home',
      title: 'All files',
      group: 'Navigate',
      keywords: ['home', 'documents', 'list', 'start'],
      run: () => void goToAllFiles(),
    },
    {
      id: 'workspace.new',
      title: 'New document',
      group: 'Navigate',
      shortcut: NEW_DOC_KEY,
      keywords: ['create', 'new', 'template', 'blank'],
      run: () => openNewDoc(),
    },
  ]);
}
