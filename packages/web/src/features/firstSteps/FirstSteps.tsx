import { useEffect, useMemo, useRef, useState } from 'react';
import { useCurrentEditor, useEditorState } from '@tiptap/react';
import type { Editor } from '@tiptap/core';
import { Dialog } from 'radix-ui';
import { Button, FirstSteps as Steps, offer } from '@canvas/design';
import { FileText, LayoutTemplate, Sparkles } from '@canvas/design/icons';
import { belowTitle } from '../../app/useReadyToWrite';
import { usePageHidden } from '../../app/usePageHidden';
import { useTitle } from '../../app/title';
import { useSession } from '../../editor/Editor';
import { registerCommands, runCommand } from '../../lib/commands';
import { useConnection } from '../../lib/useSession';
import { createStore, useStore } from '../navigation/store';
import { askToFillIn, useThreads } from '../comments';
import { isUnwritten, rememberStarted, wasStarted } from './blank';
import { applyTemplate, hintsOf, isUntouched, useTemplates, type Template } from './templates';
import { hasText } from '../../lib/inDoc';

const templateStore = createStore({ open: false });

/** How many buttons fit on one line beside the one for more templates. The others are one press further. */
const BUTTONS = 2;

/**
 * The ways to go on in a doc that has nothing yet, or only its title: a draft by Claude first. In a
 * template that nobody has written in, Claude can fill it in. They leave once something is written or
 * Claude is asked, and do not come back for that doc.
 */
export function FirstSteps() {
  const { editor } = useCurrentEditor();
  const { path } = useSession();
  const { synced } = useConnection();
  const hidden = usePageHidden();
  const templates = useTemplates();
  const { title } = useTitle();
  const hints = useMemo(
    () => (editor ? hintsOf(templates, editor.schema, title) : new Set<string>()),
    [editor, templates, title],
  );
  const begins = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      if (!e) return null;
      if (isUnwritten(e.state.doc)) return 'empty';
      return isUntouched(e.state.doc, hints) ? 'template' : null;
    },
  });
  if (!editor || !synced || !begins || hidden) return null;
  // Its state goes with each doc, and with each time that the doc is empty.
  return (
    <Offer
      key={path}
      editor={editor}
      path={path}
      templates={templates}
      title={title}
      isTemplate={begins === 'template'}
    />
  );
}

function Offer({
  editor,
  path,
  templates,
  title,
  isTemplate,
}: {
  editor: Editor;
  path: string;
  templates: Template[];
  title: string;
  /** A template stands in it, as it was put in. */
  isTemplate: boolean;
}) {
  const { ydoc } = useSession();
  const asked = useThreads(ydoc).some((thread) => thread.comments.length > 0);
  const [closed, setClosed] = useState(() => wasStarted(path));
  const { open } = useStore(templateStore);
  /** What had the keys before the dialog. */
  const from = useRef<Element | null>(null);
  const titled = useEditorState({ editor, selector: ({ editor: e }) => hasText(e.state.doc) });
  const offered = !closed && !asked;

  useEffect(() => {
    if (!offered) return;
    // It leaves with the first words, so by then the doc was begun.
    return () => {
      if (!isUnwritten(editor.state.doc)) rememberStarted(path);
    };
  }, [offered, editor, path]);
  useEffect(() => {
    if (asked) rememberStarted(path);
  }, [asked, path]);
  useEffect(
    () =>
      registerCommands([
        {
          id: 'insert.template',
          title: 'Start from a template',
          group: 'Insert',
          keywords: ['template', 'memo', 'meeting', 'plan'],
          run: () => templateStore.set({ open: true }),
        },
      ]),
    [],
  );
  useEffect(() => () => templateStore.set({ open: false }), []);

  const use = (template: Template) => {
    templateStore.set({ open: false });
    applyTemplate(editor, template, title);
    belowTitle(editor);
    editor.commands.focus(undefined, { scrollIntoView: false });
  };
  const own = titled ? BUTTONS - 1 : BUTTONS;
  const fillIn = [
    offer('fill-in', 'Ask AI to fill it in', () => askToFillIn(editor, ydoc), {
      icon: <Sparkles size={14} aria-hidden="true" />,
    }),
  ];
  const ways = [
    // A question to Claude hangs on words, and the title has some.
    ...(titled
      ? [
          offer('ask', 'Ask AI for a draft', () => ask(editor), {
            icon: <Sparkles size={14} aria-hidden="true" />,
          }),
        ]
      : []),
    ...templates.slice(0, own).map((template) =>
      offer(template.name, template.title, () => use(template), {
        icon: <FileText size={14} aria-hidden="true" />,
      }),
    ),
    ...(templates.length > own
      ? [
          offer('templates', 'More templates', () => templateStore.set({ open: true }), {
            icon: <LayoutTemplate size={14} aria-hidden="true" />,
          }),
        ]
      : []),
  ];
  return (
    <>
      {offered && (
        <div className="dc-start">
          <Steps
            title={
              isTemplate ? 'Write over the hints, or have them filled in.' : 'What comes next?'
            }
            commands={isTemplate ? fillIn : ways}
            onClose={() => {
              rememberStarted(path);
              setClosed(true);
              editor.commands.focus(undefined, { scrollIntoView: false });
            }}
          >
            {!titled && !isTemplate && 'Or ask in Claude Code.'}
          </Steps>
        </div>
      )}
      <Dialog.Root open={open} onOpenChange={(now) => templateStore.set({ open: now })}>
        <Dialog.Portal>
          <Dialog.Overlay className="dc-switcher-overlay" />
          <Dialog.Content
            className="dc-switcher dc-newdoc"
            aria-describedby={undefined}
            onOpenAutoFocus={() => (from.current = document.activeElement)}
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              // Once a template is in the doc, the keys are there, and the button is gone.
              if (isUnwritten(editor.state.doc)) (from.current as HTMLElement | null)?.focus();
            }}
          >
            <Dialog.Title className="dc-newdoc-title">Start from a template</Dialog.Title>
            <div className="dc-newdoc-templates">
              {templates.map((template) => (
                <button
                  key={template.name}
                  type="button"
                  className="dc-newdoc-template"
                  onClick={() => use(template)}
                >
                  <span className="dc-newdoc-template-text">
                    <span className="dc-newdoc-template-title">{template.title}</span>
                    {template.description && (
                      <span className="dc-newdoc-template-desc">{template.description}</span>
                    )}
                  </span>
                </button>
              ))}
            </div>
            <div className="dc-newdoc-footer">
              <div className="dc-newdoc-actions">
                <Dialog.Close asChild>
                  <Button variant="ghost">Cancel</Button>
                </Dialog.Close>
              </div>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}

function ask(editor: Editor): void {
  // Below the title, where the draft goes.
  editor.commands.setTextSelection(editor.state.doc.content.size);
  runCommand('claude.askHere', editor);
}
