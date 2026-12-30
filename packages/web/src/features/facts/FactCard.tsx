import { useEffect, useRef, useState } from 'react';
import { useCurrentEditor, useEditorState } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import type { Editor } from '@tiptap/core';
import type { EditorState } from '@tiptap/pm/state';
import { Button } from '@canvas/design';
import { Sparkles } from '@canvas/design/icons';
import { ROUTES } from '@doc-canvas/core';
import { useSession } from '../../editor/Editor';
import { announce } from '../../lib/announce';
import { runCommand } from '../../lib/commands';
import { notify } from '../../lib/notice';
import { canOpenLink, openLink } from '../navigation/links/openLink';
import { factAt, type PlacedFact } from './extension';

const CARD_KEY = 'dcFactCard';

interface Shown {
  editor: Editor;
  state: EditorState;
  element: HTMLElement;
}

/** Shown while the cursor rests in a fact. A link has its own card. */
function shouldShow({ editor, state, element }: Shown): boolean {
  if (!editor.isEditable || editor.isActive('link') || !factAt(state)) return false;
  return editor.view.hasFocus() || element.contains(document.activeElement);
}

/** Where a fact is from, under its words, with what can be done about it. */
export function FactCard() {
  const { editor } = useCurrentEditor();
  if (!editor) return null;
  return (
    <BubbleMenu
      editor={editor}
      pluginKey={CARD_KEY}
      shouldShow={shouldShow}
      className="dc-bubble"
      updateDelay={0}
      options={{ placement: 'bottom-start', offset: 6, flip: true, shift: { padding: 8 } }}
    >
      <Current editor={editor} />
    </BubbleMenu>
  );
}

function Current({ editor }: { editor: Editor }) {
  const fact = useEditorState({ editor, selector: ({ editor: e }) => factAt(e.state) ?? null });
  return fact && <Card key={fact.id} editor={editor} fact={fact} />;
}

/** `data/visits.csv, line 4`, for a file with its line. */
export function placeName(at: string): string {
  const [, file, first, last] = /^(\S+):(\d+)(?:-(\d+))?$/.exec(at) ?? [];
  if (!file) return at.replace(/^https?:\/\//, '').replace(/\/$/, '');
  return last && last !== first ? `${file}, lines ${first} to ${last}` : `${file}, line ${first}`;
}

function heading({ state, source }: PlacedFact): string {
  if (state === 'none') return 'No source yet';
  if (state === 'changed') return 'The source changed';
  return source!.at.startsWith('c_') ? 'From a comment' : 'Source';
}

function Card({ editor, fact }: { editor: Editor; fact: PlacedFact }) {
  const { path } = useSession();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const { source, state } = fact;

  // The card is placed before its contents are drawn: measure again once they are.
  useEffect(() => {
    if (!editor.isDestroyed)
      editor.view.dispatch(editor.state.tr.setMeta(CARD_KEY, 'updatePosition'));
  }, [editor, state, source?.at, editing, problem]);
  useEffect(() => {
    if (editing) field.current?.focus();
  }, [editing]);

  const decide = async (action: 'keep' | 'source' | 'remove', said: string) => {
    setBusy(true);
    try {
      const answer = await fetch(ROUTES.fact, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ doc: path, id: fact.id, action, source: value.trim() }),
      });
      if (!answer.ok) {
        const { error } = (await answer.json().catch(() => ({}))) as { error?: string };
        return setProblem(error ?? 'That did not work. Try again.');
      }
      setProblem('');
      setEditing(false);
      announce(said);
      editor.commands.focus();
    } catch {
      notify('The canvas could not be reached. Try again.');
    } finally {
      setBusy(false);
    }
  };
  const ask = () => {
    editor.commands.setTextSelection({ from: fact.from, to: fact.to });
    runCommand('claude.ask', editor);
  };

  const file = source && (/^(\S+?)(?::\d+(?:-\d+)?)?$/.exec(source.at)?.[1] ?? '');
  // A file of the repository is named from its root, and a link from the document.
  const href = file && (/^https?:/.test(file) ? file : `/${file}`);
  const name = source && !source.at.startsWith('c_') ? placeName(source.at) : '';

  return (
    <div
      className="dc-fact-card"
      role="group"
      aria-label="Source of this fact"
      data-source={state}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        setEditing(false);
        editor.commands.focus();
      }}
    >
      <p className="dc-fact-heading">{heading(fact)}</p>
      {name &&
        (href && canOpenLink(path, href) ? (
          <button type="button" className="dc-fact-place" onClick={() => openLink(path, href)}>
            {name}
          </button>
        ) : (
          <p className="dc-fact-place">{name}</p>
        ))}
      {source?.words && (
        <blockquote className="dc-fact-words">
          {state === 'changed' && <span className="dc-fact-then">It said: </span>}
          {source.words}
        </blockquote>
      )}
      {editing ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (value.trim()) void decide('source', 'Source added.');
          }}
        >
          <input
            ref={field}
            className="dc-fact-input"
            type="text"
            aria-label="Source"
            aria-invalid={!!problem || undefined}
            aria-describedby={problem ? 'dc-fact-problem' : undefined}
            placeholder="data/visits.csv:4, a link, or who said it"
            value={value}
            spellCheck={false}
            onChange={(e) => {
              setValue(e.target.value);
              setProblem('');
            }}
          />
          <Button type="submit" size="sm" variant="primary" disabled={busy || !value.trim()}>
            Save
          </Button>
        </form>
      ) : (
        <div className="dc-fact-actions">
          {state === 'changed' && (
            <Button size="sm" disabled={busy} onClick={() => void decide('keep', 'Fact kept.')}>
              Still right
            </Button>
          )}
          {(state === 'none' || state === 'changed') && (
            <Button size="sm" variant="ghost" onClick={ask}>
              <Sparkles size={14} aria-hidden="true" className="dc-clay" />
              Ask AI
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
            {source ? 'Change source' : 'Add a source'}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void decide('remove', 'The words are no longer marked as a fact.')}
          >
            Remove
          </Button>
        </div>
      )}
      {problem && (
        <p id="dc-fact-problem" className="dc-fact-problem" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}
