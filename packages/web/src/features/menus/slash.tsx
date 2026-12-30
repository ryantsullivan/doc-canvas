import {
  forwardRef,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Extension, type Editor, type Range } from '@tiptap/core';
import { PluginKey } from '@tiptap/pm/state';
import { ReactRenderer } from '@tiptap/react';
import Suggestion, { type SuggestionKeyDownProps, type SuggestionProps } from '@tiptap/suggestion';
import { ChartColumn, Plus, Sparkles, Workflow, type LucideIcon } from '@canvas/design/icons';
import { Kbd } from '@canvas/design';
import { showOption } from '../../lib/showOption';
import { getCommands, hasCommand, runCommand } from '../../lib/commands';

/** Blocks that turn the current line into themselves rather than inserting something new. */
const LINE_BLOCKS = new Set([
  'block.codeBlock',
  'block.bulletList',
  'block.orderedList',
  'block.taskList',
]);
import { BLOCKS, DELEGATED_IDS, DELEGATES, isAvailable } from './blocks';
import { iconOf } from './icons';
import { filterItems } from './filter';

export interface SlashItem {
  id: string;
  title: string;
  section: string;
  icon: LucideIcon;
  keywords: string[];
  shortcut?: string;
  markdown?: string;
  run: (editor: Editor, range: Range) => void;
}

const SECTION_ORDER = ['Text', 'AI', 'Lists', 'Callouts', 'Insert', 'More headings'];

/** What Claude makes from a request written at the cursor (`features/comments`), and its icons. */
const CLAUDE_ITEMS: Record<string, LucideIcon> = {
  'claude.askHere': Sparkles,
  'claude.diagram': Workflow,
  'claude.chart': ChartColumn,
};

/** Every block, plus the commands other features register in the Insert group. */
export function slashItems(editor: Editor): SlashItem[] {
  const blocks: SlashItem[] = BLOCKS.filter((b) => isAvailable(editor, b)).map((b) => {
    const delegate = DELEGATES[b.id];
    return {
      ...b,
      run: (ed, range) => {
        // Lists and the code block turn the current line into the block; keep the menu's own
        // behaviour for those and hand only true inserts to the feature that owns them.
        if (delegate && !LINE_BLOCKS.has(b.id) && hasCommand(delegate)) {
          ed.chain().focus().deleteRange(range).run();
          runCommand(delegate, ed);
        } else b.run(ed, range);
      },
    };
  });
  const extra: SlashItem[] = getCommands()
    .filter(
      (c) =>
        (c.group === 'Insert' || CLAUDE_ITEMS[c.id]) &&
        !c.id.startsWith('block.') &&
        !DELEGATED_IDS.has(c.id) &&
        (!c.when || c.when(editor)),
    )
    .map((c) => ({
      id: c.id,
      title: c.title,
      section: c.group,
      icon: CLAUDE_ITEMS[c.id] ?? iconOf(c.id) ?? Plus,
      keywords: c.keywords ?? [],
      shortcut: c.shortcut,
      run: (ed, range) => {
        ed.chain().focus().deleteRange(range).run();
        c.run(ed);
      },
    }));
  const all = [...blocks, ...extra];
  return all.sort((a, b) => SECTION_ORDER.indexOf(a.section) - SECTION_ORDER.indexOf(b.section));
}

export const slashMenuKey = new PluginKey('slashMenu');

/**
 * The slash menu: `/` at the start of a block or after a space opens a list of every block, filtered
 * as the person types. The editor keeps focus; the list follows with aria-activedescendant.
 */
export const SlashMenu = Extension.create({
  name: 'slashMenu',
  addProseMirrorPlugins() {
    return [
      Suggestion<SlashItem, SlashItem>({
        editor: this.editor,
        pluginKey: slashMenuKey,
        char: '/',
        allowedPrefixes: [' '],
        decorationClass: 'dc-slash-query',
        allow: ({ state, range }) => {
          const $from = state.doc.resolve(range.from);
          if ($from.parent.type.spec.code) return false;
          return !$from.marks().some((m) => m.type.name === 'code');
        },
        items: ({ query, editor }) => filterItems(slashItems(editor), query),
        command: ({ editor, range, props }) => props.run(editor, range),
        render: () => {
          let renderer: ReactRenderer<SlashListHandle, SlashListProps> | null = null;
          let unmount: (() => void) | null = null;
          return {
            onStart: (props: SuggestionProps<SlashItem, SlashItem>) => {
              renderer = new ReactRenderer(SlashList, {
                editor: props.editor,
                props: listProps(props),
              });
              renderer.element.className = 'dc-slash-layer';
              unmount = props.mount(renderer.element as HTMLElement);
            },
            onUpdate: (props: SuggestionProps<SlashItem, SlashItem>) => {
              renderer?.updateProps(listProps(props));
            },
            onKeyDown: ({ event }: SuggestionKeyDownProps) =>
              renderer?.ref?.onKeyDown(event) ?? false,
            onExit: () => {
              unmount?.();
              renderer?.destroy();
              renderer = null;
              unmount = null;
            },
          };
        },
      }),
    ];
  },
});

function listProps(props: SuggestionProps<SlashItem, SlashItem>): SlashListProps {
  return { items: props.items, query: props.query, editor: props.editor, select: props.command };
}

interface SlashListProps {
  items: SlashItem[];
  query: string;
  editor: Editor;
  select: (item: SlashItem) => void;
}

interface SlashListHandle {
  onKeyDown: (event: KeyboardEvent) => boolean;
}

const SlashList = forwardRef<SlashListHandle, SlashListProps>(function SlashList(
  { items, query, editor, select },
  ref,
) {
  const [active, setActive] = useState(0);
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const optionId = (i: number) => `${listId}-option-${i}`;

  // A new query starts from the best match.
  useLayoutEffect(() => setActive(0), [query]);

  const index = Math.min(active, Math.max(items.length - 1, 0));

  useImperativeHandle(ref, () => ({
    onKeyDown(event) {
      if (event.key === 'ArrowDown' || (event.key === 'n' && event.ctrlKey)) {
        if (items.length) setActive((index + 1) % items.length);
        return true;
      }
      if (event.key === 'ArrowUp' || (event.key === 'p' && event.ctrlKey)) {
        if (items.length) setActive((index - 1 + items.length) % items.length);
        return true;
      }
      if (event.key === 'Home' && items.length) {
        setActive(0);
        return true;
      }
      if (event.key === 'End' && items.length) {
        setActive(items.length - 1);
        return true;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        const item = items[index];
        if (!item) return false;
        select(item);
        return true;
      }
      return false;
    },
  }));

  // The editor keeps focus and points assistive tech at the active option.
  useEffect(() => {
    const dom = editor.view.dom;
    dom.setAttribute('aria-controls', listId);
    dom.setAttribute('aria-autocomplete', 'list');
    return () => {
      for (const a of ['aria-controls', 'aria-activedescendant', 'aria-autocomplete']) {
        dom.removeAttribute(a);
      }
    };
  }, [editor, listId]);
  useEffect(() => {
    const dom = editor.view.dom;
    if (items.length) dom.setAttribute('aria-activedescendant', optionId(index));
    else dom.removeAttribute('aria-activedescendant');
    const list = listRef.current;
    if (list) showOption(list, list.querySelector(`[data-index="${index}"]`));
    // optionId only depends on listId.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, index, items, listId]);

  let lastSection = '';
  return (
    <div
      ref={listRef}
      id={listId}
      role="listbox"
      aria-label="Blocks"
      className="dc-slash"
      onMouseDown={(e) => e.preventDefault()}
    >
      {items.length === 0 && (
        <div className="dc-slash-empty" role="presentation">
          No blocks match “{query}”.
        </div>
      )}
      {items.map((item, i) => {
        const heading =
          item.section !== lastSection ? (
            <div className="dc-slash-heading" role="presentation" aria-hidden="true">
              {item.section}
            </div>
          ) : null;
        lastSection = item.section;
        const Icon = item.icon;
        return (
          <div key={item.id} role="presentation">
            {heading}
            <div
              id={optionId(i)}
              role="option"
              aria-selected={i === index}
              data-index={i}
              data-id={item.id}
              className="dc-slash-item"
              onMouseMove={() => i !== index && setActive(i)}
              onClick={() => select(item)}
            >
              <span className="dc-slash-icon" aria-hidden="true">
                <Icon size={16} strokeWidth={1.75} />
              </span>
              <span className="dc-slash-title">{item.title}</span>
              {item.markdown && item.section !== 'Callouts' ? (
                <code className="dc-slash-hint" aria-hidden="true">
                  {item.markdown}
                </code>
              ) : item.shortcut && item.section !== 'Callouts' ? (
                <span aria-hidden="true">
                  <Kbd keys={item.shortcut} />
                </span>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
});
