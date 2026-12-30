import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Button, Radio } from '@canvas/design';
import { TriangleAlert } from '@canvas/design/icons';
import { useCurrentEditor } from '@tiptap/react';
import { TextSelection } from '@tiptap/pm/state';
import {
  ROUTES,
  parseConflicts,
  parseMarkdown,
  type ConflictChoice,
  type ConflictHunk,
} from '@doc-canvas/core';
import { useSession } from '../../editor/Editor';
import { announce } from '../../lib/announce';
import type { DocSession } from '../../lib/session';

interface ConflictState {
  conflict: boolean;
  text: string;
  rev: string;
}

const NONE: ConflictState = { conflict: false, text: '', rev: '' };

/** The doc's git conflict, from the studio's meta: `conflict`, `conflictText` and `conflictRev`. */
function useConflict(session: DocSession): ConflictState {
  const cache = useRef<ConflictState>(NONE);
  return useSyncExternalStore(
    (fn) => {
      const observer = () => fn();
      session.meta.observe(observer);
      return () => session.meta.unobserve(observer);
    },
    () => {
      const conflict = session.meta.get('conflict') === true;
      const text = String(session.meta.get('conflictText') ?? '');
      const rev = String(session.meta.get('conflictRev') ?? '');
      const c = cache.current;
      if (c.conflict !== conflict || c.text !== text || c.rev !== rev)
        cache.current = { conflict, text, rev };
      return cache.current;
    },
  );
}

/** With the branch, where git says which. `HEAD` is only its word for the one that is here. */
const sideName = (label: string, fallback: string) =>
  label && label !== 'HEAD' ? `${fallback} (${label})` : fallback;

/**
 * Shown in place of the page while the file on disk has git conflict markers. Each conflict offers
 * keep yours, keep theirs or keep both; nothing is written until every one is chosen and the person
 * resolves, and the studio refuses choices made on a file that has changed since.
 */
export function ConflictView() {
  const session = useSession();
  const { editor } = useCurrentEditor();
  const state = useConflict(session);
  const parts = useMemo(() => (state.conflict ? parseConflicts(state.text) : []), [state]);
  const hunks = parts.filter((p): p is ConflictHunk => p.kind === 'conflict');
  // Choices belong to the conflict text they were made on: a new text (the file changed again)
  // starts them over in the same render, so old choices are never sent with a new rev.
  const [made, setMade] = useState<{ rev: string; choices: (ConflictChoice | null)[] }>({
    rev: '',
    choices: [],
  });
  const choices = made.rev === state.rev ? made.choices : hunks.map(() => null);
  const setChoices = (update: (prev: (ConflictChoice | null)[]) => (ConflictChoice | null)[]) =>
    setMade({ rev: state.rev, choices: update(choices) });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ rev: string; text: string } | null>(null);

  /** The text before the first conflict, while and after it is resolved here. */
  const before = useRef<string | null>(null);
  useEffect(() => {
    if (state.conflict || before.current === null) return;
    const text = before.current;
    before.current = null;
    // Once the page is back in place of this view, whose button had the keys.
    const frame = requestAnimationFrame(() => {
      if (!editor || document.activeElement !== document.body) return;
      const { doc } = editor.state;
      const index = Math.min(parseMarkdown(text).doc.content?.length ?? 0, doc.childCount - 1);
      let pos = 0;
      for (let i = 0; i < index; i++) pos += doc.child(i).nodeSize;
      const place = TextSelection.near(doc.resolve(pos + 1));
      editor.view.dispatch(editor.state.tr.setSelection(place).scrollIntoView());
      editor.view.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [state.conflict, editor]);

  if (!state.conflict) return null;
  const chosen = choices.filter(Boolean).length;
  const ready = hunks.length > 0 && chosen === hunks.length;

  const resolve = async () => {
    setBusy(true);
    setError(null);
    const rev = state.rev;
    // The page can be back before the answer is here.
    before.current = parts[0]?.kind === 'text' ? parts[0].text : '';
    try {
      const res = await fetch(ROUTES.conflict, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: session.path, choices, expected: rev }),
      });
      if (res.ok) {
        announce('Conflicts resolved. The file is saved.');
        return;
      }
      before.current = null;
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      setError({
        rev,
        text:
          res.status === 409
            ? (body.error ?? 'The file changed since these choices were made. Choose again.')
            : (body.error ?? 'The conflicts could not be resolved.'),
      });
    } catch {
      setError({
        rev,
        text: 'The canvas did not answer. Your choices are kept; try again in a moment.',
      });
    } finally {
      setBusy(false);
    }
  };

  let k = -1;
  return (
    <section className="dc-conflict" aria-labelledby="dc-conflict-title">
      <header className="dc-conflict-head">
        <TriangleAlert size={18} aria-hidden="true" />
        <div>
          <h2 id="dc-conflict-title">This file has git conflicts</h2>
          <p>
            Choose what to keep in each one. Nothing is written to the file until you resolve them
            all.
          </p>
        </div>
      </header>
      {parts.map((part, i) => {
        if (part.kind === 'text') {
          return (
            <pre key={i} className="dc-conflict-text">
              {part.text}
            </pre>
          );
        }
        const index = ++k;
        const n = index + 1;
        const choice = choices[index] ?? null;
        const pick = (c: ConflictChoice) =>
          setChoices((prev) => prev.map((p, j) => (j === index ? c : p)));
        return (
          <fieldset key={i} className="dc-conflict-hunk" data-choice={choice ?? undefined}>
            <legend>{`Conflict ${n} of ${hunks.length}`}</legend>
            <div className="dc-conflict-sides">
              <Side
                name={sideName(part.oursLabel, 'Yours')}
                text={part.ours}
                kept={choice === 'ours' || choice === 'both'}
              />
              <Side
                name={sideName(part.theirsLabel, 'Theirs')}
                text={part.theirs}
                kept={choice === 'theirs' || choice === 'both'}
              />
            </div>
            {part.base !== undefined && (
              <details className="dc-conflict-base">
                <summary>How it read before both changes</summary>
                <pre>{part.base}</pre>
              </details>
            )}
            <div className="dc-conflict-choices" role="radiogroup" aria-label={`Conflict ${n}`}>
              {(
                [
                  ['ours', 'Keep yours'],
                  ['theirs', 'Keep theirs'],
                  ['both', 'Keep both'],
                ] as const
              ).map(([value, label]) => (
                <Radio
                  key={value}
                  name={`dc-conflict-${state.rev}-${index}`}
                  checked={choice === value}
                  onChange={() => pick(value)}
                >
                  {label}
                </Radio>
              ))}
            </div>
          </fieldset>
        );
      })}
      <footer className="dc-conflict-foot">
        <span className="dc-conflict-count" aria-live="polite">
          {`${chosen} of ${hunks.length} chosen`}
        </span>
        {error && (
          <span className="dc-conflict-error" role="alert">
            {error.text}
          </span>
        )}
        <Button variant="primary" disabled={!ready || busy} onClick={() => void resolve()}>
          Resolve and save
        </Button>
      </footer>
    </section>
  );
}

function Side({ name, text, kept }: { name: string; text: string; kept: boolean }) {
  return (
    <div className="dc-conflict-side" data-kept={kept || undefined}>
      <div className="dc-conflict-side-name">{name}</div>
      <pre>{text || '(nothing)'}</pre>
    </div>
  );
}
