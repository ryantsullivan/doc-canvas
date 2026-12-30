import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Popover } from 'radix-ui';
import { Check, ChevronDown, Copy } from '@canvas/design/icons';
import { NodeViewContent, NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { IconButton } from '@canvas/design';
import { announce } from '../../lib/announce';
import { clearNotice, notify } from '../../lib/notice';
import { showOption } from '../../lib/showOption';
import { isMermaid, MermaidPreviewPane } from '../diagrams/Mermaid';
import {
  fenceLanguage,
  findLanguage,
  languageLabel,
  searchLanguages,
  withLanguage,
} from './languages';

/** A code block: the code itself, with its language and a copy button in the corner. */
export function CodeBlockView({ node, updateAttributes, editor }: ReactNodeViewProps) {
  const name = fenceLanguage(node.attrs.language);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(t);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(node.textContent);
      setCopied(true);
      clearNotice();
      announce('Code copied.');
    } catch {
      notify('The code could not be copied.');
    }
  };

  return (
    <NodeViewWrapper className="dc-code" data-language={name ?? undefined}>
      <div className="dc-code-bar" contentEditable={false} data-block-toolbar="">
        <LanguagePicker
          value={name}
          disabled={!editor.isEditable}
          onChange={(id) => {
            updateAttributes({ language: withLanguage(node.attrs.language, id) });
            announce(`Language set to ${languageLabel(id)}.`);
          }}
          onDone={() => editor.commands.focus()}
        />
        <IconButton
          label={copied ? 'Copied' : 'Copy code'}
          size="sm"
          className="dc-code-copy"
          onClick={() => void copy()}
        >
          {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
        </IconButton>
      </div>
      <pre spellCheck={false}>
        <NodeViewContent<'code'> as="code" />
      </pre>
      {isMermaid(node.attrs.language) && <MermaidPreviewPane editor={editor} node={node} />}
    </NodeViewWrapper>
  );
}

function LanguagePicker({
  value,
  disabled,
  onChange,
  onDone,
}: {
  value: string | null;
  disabled: boolean;
  onChange: (id: string | null) => void;
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const results = useMemo(() => searchLanguages(query), [query]);
  const current = findLanguage(value)?.id ?? (value ? null : 'plaintext');
  const picked = useRef(false);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    const i = current ? results.findIndex((l) => l.id === current) : 0;
    setActive(Math.max(0, i));
    // Only when the picker opens: the list is the full list then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    const list = listRef.current;
    if (list) showOption(list, list.querySelector(`[data-index="${String(active)}"]`));
  }, [active, open]);

  const choose = (id: string) => {
    picked.current = true;
    onChange(id === 'plaintext' ? null : id);
    setOpen(false);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => Math.min(results.length - 1, a + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(0, a - 1));
    } else if (e.key === 'Home') {
      e.preventDefault();
      setActive(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setActive(results.length - 1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const l = results[active];
      if (l) choose(l.id);
    }
  };

  const label = languageLabel(value);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="dc-code-language"
          aria-label={`Code language: ${label}`}
          disabled={disabled}
        >
          <span>{label}</span>
          <ChevronDown size={12} aria-hidden="true" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="dc-popover dc-language-popover"
          align="end"
          sideOffset={6}
          onCloseAutoFocus={(e) => {
            if (picked.current) {
              e.preventDefault();
              picked.current = false;
              onDone();
            }
          }}
        >
          <input
            className="dc-input"
            role="combobox"
            aria-label="Search languages"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={results[active] ? `${listId}-${results[active].id}` : undefined}
            placeholder="Search languages"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
          />
          <ul
            className="dc-listbox"
            role="listbox"
            id={listId}
            ref={listRef}
            aria-label="Languages"
          >
            {results.map((l, i) => (
              <li
                key={l.id}
                id={`${listId}-${l.id}`}
                role="option"
                data-index={i}
                aria-selected={i === active}
                data-current={l.id === current || undefined}
                className="dc-listbox-option"
                onPointerMove={() => setActive(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(l.id)}
              >
                <span>{l.label}</span>
                {l.id === current && <Check size={14} aria-hidden="true" />}
              </li>
            ))}
            {results.length === 0 && <li className="dc-listbox-empty">No language matches.</li>}
          </ul>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
