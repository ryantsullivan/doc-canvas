import { useCallback, useEffect, useId, useState, type CSSProperties, type FormEvent } from 'react';
import { Dialog } from 'radix-ui';
import { Button, TextArea, begun, pressesKeys, sendsWords } from '@canvas/design';
import { ROUTES, type DocSummary } from '@doc-canvas/core';
import { useTemplates } from '../firstSteps';
import { forgetStarted } from '../firstSteps/blank';
import { createStore, useStore } from '../navigation/store';
import { pathFor, pathProblem } from './paths';
import { askForDraft } from './api';
import { docHref, markCreated, navigate } from './navigate';

export const NEW_DOC_KEY = 'Mod-Alt-N';

export const newDocStore = createStore({ open: false });
export const openNewDoc = () => newDocStore.set({ open: true });

/**
 * The New document dialog: a name, what it should say, the file it is saved as (following the name until
 * edited), and a template, blank by default. Claude drafts it, or it opens as it is. Both open the new doc.
 */
export function NewDocDialog({
  current,
  onOpen = (path) => navigate(docHref(path)),
}: {
  current?: string;
  /** Opens the doc that was made, or one that was there already. */
  onOpen?: (path: string) => void;
}) {
  const { open } = useStore(newDocStore);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!pressesKeys(e, NEW_DOC_KEY)) return;
      e.preventDefault();
      newDocStore.set({ open: true });
    };
    addEventListener('keydown', onKey, true);
    return () => removeEventListener('keydown', onKey, true);
  }, []);
  return (
    <Dialog.Root open={open} onOpenChange={(o) => newDocStore.set({ open: o })}>
      <Dialog.Portal>
        <Dialog.Overlay className="dc-switcher-overlay" />
        <Dialog.Content className="dc-switcher dc-newdoc" aria-describedby={undefined}>
          <Dialog.Title className="dc-newdoc-title">New document</Dialog.Title>
          {open && (
            <NewDocForm
              current={current}
              onOpen={onOpen}
              onDone={() => newDocStore.set({ open: false })}
            />
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** As much as Claude can be asked at once, less what is added about the template. */
const BRIEF = 1800;

/** The browser brings only the radio button into view, not the card around it. */
const showCard = (radio: HTMLElement) =>
  radio.closest('label')!.scrollIntoView({ block: 'nearest' });

function NewDocForm({
  current,
  onOpen,
  onDone,
}: {
  current?: string;
  onOpen: (path: string) => void;
  onDone: () => void;
}) {
  const folder = current?.includes('/') ? current.slice(0, current.lastIndexOf('/')) : '';
  const [name, setName] = useState('');
  const [path, setPath] = useState(pathFor('', folder));
  const [pathEdited, setPathEdited] = useState(false);
  const [brief, setBrief] = useState('');
  /** The doc that was made, when Claude could not be asked after that. */
  const [made, setMade] = useState<string | null>(null);
  const [template, setTemplate] = useState('blank');
  const templates = useTemplates();
  const [error, setError] = useState<{ text: string; existing?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [footer, setFooter] = useState(0);
  const ids = {
    name: useId(),
    brief: useId(),
    about: useId(),
    path: useId(),
    error: useId(),
    templates: useId(),
  };

  // An error makes the footer taller, so its height is measured rather than assumed.
  const measure = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    const observer = new ResizeObserver(() => setFooter(el.offsetHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const onName = (v: string) => {
    setName(v);
    setError(null);
    if (!pathEdited) setPath(pathFor(v, folder));
  };

  const open = (at: string, isNew: boolean) => {
    onDone();
    if (isNew) markCreated(at);
    onOpen(at);
  };
  /** Has Claude write the doc that was just made. */
  const draft = async (at: string) => {
    const chosen = templates.find((t) => t.name === template)?.title;
    try {
      const title = name.trim() || at;
      begun.keep({ id: await askForDraft(at, title, brief, chosen), kind: 'doc', path: at });
    } catch (err) {
      setMade(at);
      const why = err instanceof Error ? err.message : String(err);
      setError({
        text: `The document was made, but the AI was not asked. ${why}`,
        existing: at,
      });
      return;
    }
    // The cursor stays out of the page, where the draft is about to come.
    open(at, false);
  };

  const create = async (isDrafted: boolean) => {
    if (busy) return;
    const target = path.trim();
    if (isDrafted && !name.trim() && !brief.trim())
      return setError({ text: 'Say what it is about first: a name, or a few words below it.' });
    setError(null);
    if (isDrafted && made === target) {
      setBusy(true);
      return draft(target).finally(() => setBusy(false));
    }
    const problem = pathProblem(target);
    if (problem) return setError({ text: problem });
    setBusy(true);
    try {
      // The list as it is now (Claude or a teammate may have just made that file), so an existing
      // doc is never opened as if it were new.
      const listed = await fetch(ROUTES.workspace, { cache: 'no-store' });
      if (!listed.ok) throw new Error(String(listed.status));
      const { docs } = (await listed.json()) as { docs: DocSummary[] };
      if (docs.some((d) => d.path === target)) {
        setError({ text: `There is already a document at ${target}.`, existing: target });
        return;
      }
      const res = await fetch(ROUTES.createDoc, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        // `exclusive`: create only; a studio that knows it answers 409 when the file exists.
        body: JSON.stringify({
          path: target,
          exclusive: true,
          title: name,
          ...(template === 'blank' ? {} : { template }),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { path?: string; error?: string };
      if (res.status === 409) {
        setError({ text: `There is already a document at ${target}.`, existing: target });
        return;
      }
      if (!res.ok || !body.path) {
        setError({ text: body.error ?? 'The canvas could not create the document. Try again.' });
        return;
      }
      forgetStarted(body.path);
      if (isDrafted) await draft(body.path);
      else open(body.path, true);
    } catch {
      setError({ text: 'The canvas is not answering. Try again in a moment.' });
    } finally {
      setBusy(false);
    }
  };

  const options = [
    { name: 'blank', title: 'Blank', description: 'An empty page.' },
    ...templates.filter((t) => t.name !== 'blank'),
  ];

  return (
    <form
      className="dc-newdoc-form"
      style={{ '--dc-newdoc-footer': `${footer}px` } as CSSProperties}
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void create(true);
      }}
      noValidate
    >
      <label className="dc-newdoc-field" htmlFor={ids.name}>
        Name
      </label>
      <input
        id={ids.name}
        className="dc-newdoc-input"
        autoFocus
        placeholder="Untitled"
        value={name}
        onChange={(e) => onName(e.target.value)}
      />
      <label className="dc-newdoc-field" htmlFor={ids.brief}>
        What should it say?
      </label>
      <TextArea
        id={ids.brief}
        className="dc-newdoc-input dc-newdoc-brief"
        aria-describedby={ids.about}
        placeholder="Who is it for, and what should they know or decide?"
        rows={3}
        maxLength={BRIEF}
        value={brief}
        onChange={(e) => {
          setBrief(e.target.value);
          setError(null);
        }}
        onKeyDown={(e) => {
          if (!sendsWords(e.nativeEvent)) return;
          e.preventDefault();
          e.currentTarget.form!.requestSubmit();
        }}
      />
      <p id={ids.about} className="dc-newdoc-about">
        The AI writes the first draft from this. Name files of the project that it should use.
      </p>
      <label className="dc-newdoc-field" htmlFor={ids.path}>
        Saved as
      </label>
      <input
        id={ids.path}
        className="dc-newdoc-input dc-newdoc-path"
        spellCheck={false}
        value={path}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? ids.error : undefined}
        onChange={(e) => {
          setPath(e.target.value);
          setPathEdited(true);
          setError(null);
        }}
      />
      <fieldset className="dc-newdoc-templates" aria-describedby={ids.templates}>
        <legend className="dc-newdoc-field">Start from</legend>
        <p id={ids.templates} className="dc-sr-only">
          A blank page, or a template from the repo.
        </p>
        {options.map((t) => (
          <label
            key={t.name}
            className="dc-newdoc-template"
            data-checked={template === t.name || undefined}
          >
            <input
              type="radio"
              className="dc-radio"
              name="template"
              value={t.name}
              checked={template === t.name}
              onChange={(e) => {
                setTemplate(t.name);
                showCard(e.currentTarget);
              }}
              onFocus={(e) => {
                // Not under a mouse button that is still down: its click would miss the template.
                if (e.currentTarget.matches(':focus-visible')) showCard(e.currentTarget);
              }}
            />
            <span className="dc-newdoc-template-text">
              <span className="dc-newdoc-template-title">{t.title}</span>
              {t.description && <span className="dc-newdoc-template-desc">{t.description}</span>}
            </span>
          </label>
        ))}
      </fieldset>
      <div className="dc-newdoc-footer" ref={measure}>
        {error && (
          <p id={ids.error} className="dc-newdoc-error" role="alert">
            {error.text}{' '}
            {error.existing && (
              <button
                type="button"
                className="dc-newdoc-open"
                onClick={() => {
                  open(error.existing!, error.existing === made);
                }}
              >
                Open it
              </button>
            )}
          </p>
        )}
        <div className="dc-newdoc-actions">
          <Dialog.Close asChild>
            <Button variant="ghost">Cancel</Button>
          </Dialog.Close>
          <Button disabled={busy} onClick={() => void create(false)}>
            Create without a draft
          </Button>
          <Button type="submit" variant="primary" disabled={busy}>
            Create and draft
          </Button>
        </div>
      </div>
    </form>
  );
}
