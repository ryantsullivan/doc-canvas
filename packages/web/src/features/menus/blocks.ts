import type { Editor, Range } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import {
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Heading5,
  Heading6,
  Image,
  Info,
  Lightbulb,
  List,
  ListCollapse,
  ListOrdered,
  ListTodo,
  MessageSquareWarning,
  Minus,
  OctagonAlert,
  Quote,
  Radical,
  Sigma,
  SquareCode,
  Superscript,
  Table,
  TriangleAlert,
  Type,
  type LucideIcon,
} from '@canvas/design/icons';
import { CALLOUT_KINDS, type CalloutKind } from '@doc-canvas/core';
import { hasCommand, runCommand } from '../../lib/commands';
import { announce } from '../../lib/announce';
import { openToggle } from '../blocks/details';
import { inTable, leaveTable } from '../blocks/table';

/**
 * Every block the person can insert or turn text into. The slash menu lists them, the command menu
 * lists them as `block.*` commands, and each one is on a key.
 */
export interface BlockAction {
  /** The command id in the registry, such as `block.heading1`. */
  id: string;
  title: string;
  /** The heading the slash menu shows it under. */
  section: 'Text' | 'Lists' | 'Callouts' | 'Insert' | 'More headings';
  icon: LucideIcon;
  keywords: string[];
  /** The key that runs it anywhere in the page. */
  shortcut?: string;
  /** The Markdown typed at the start of a line that makes the same block. */
  markdown?: string;
  /** False when the block cannot be made at all (an image with no upload feature, for one). */
  available?: () => boolean;
  /** Makes the block; `range` is the slash and query to remove first. */
  run: (editor: Editor, range?: Range) => void;
}

type Level = 1 | 2 | 3 | 4 | 5 | 6;

function start(editor: Editor, range?: Range) {
  const chain = editor.chain().focus();
  return range ? chain.deleteRange(range) : chain;
}

/** Turns the current block into a heading; in a list or quote, lifts it out first. */
function heading(level: Level): BlockAction['run'] {
  return (editor, range) => start(editor, range).setNode('heading', { level }).run();
}

const headingIcons = [Heading1, Heading2, Heading3, Heading4, Heading5, Heading6];
const headingKeywords: Record<Level, string[]> = {
  1: ['h1', 'title', 'big'],
  2: ['h2', 'subtitle', 'section'],
  3: ['h3', 'subsection'],
  4: ['h4'],
  5: ['h5'],
  6: ['h6', 'small'],
};

const calloutMeta: Record<CalloutKind, { title: string; icon: LucideIcon; keywords: string[] }> = {
  note: { title: 'Note', icon: Info, keywords: ['callout', 'info', 'aside', 'alert'] },
  tip: { title: 'Tip', icon: Lightbulb, keywords: ['callout', 'hint', 'idea', 'alert'] },
  important: {
    title: 'Important',
    icon: MessageSquareWarning,
    keywords: ['callout', 'key', 'alert'],
  },
  warning: { title: 'Warning', icon: TriangleAlert, keywords: ['callout', 'careful', 'alert'] },
  caution: { title: 'Caution', icon: OctagonAlert, keywords: ['callout', 'danger', 'alert'] },
};

function insertFootnote(editor: Editor, range?: Range) {
  let max = 0;
  editor.state.doc.descendants((node) => {
    if (node.type.name === 'footnoteRef' || node.type.name === 'footnoteDef') {
      const n = Number(node.attrs.label);
      if (Number.isFinite(n)) max = Math.max(max, n);
    }
  });
  const label = String(max + 1);
  start(editor, range)
    .insertContent({ type: 'footnoteRef', attrs: { label } })
    .command(({ tr, state }) => {
      const { footnoteDef, paragraph } = state.schema.nodes;
      if (!footnoteDef || !paragraph) return false;
      const end = tr.doc.content.size;
      tr.insert(end, footnoteDef.create({ label }, paragraph.create()));
      // Into the new note, so the person writes it next.
      tr.setSelection(TextSelection.create(tr.doc, end + 2));
      tr.scrollIntoView();
      return true;
    })
    .run();
  announce(`Footnote ${label} added at the end of the document. Write the note there.`);
}

/** Runs a registered command for blocks that another feature edits, otherwise a plain default. */
function delegate(id: string, fallback: BlockAction['run']): BlockAction['run'] {
  return (editor, range) => {
    if (hasCommand(id)) {
      if (range) editor.chain().focus().deleteRange(range).run();
      runCommand(id, editor);
      return;
    }
    fallback(editor, range);
  };
}

export const BLOCKS: BlockAction[] = [
  {
    id: 'block.paragraph',
    title: 'Text',
    section: 'Text',
    icon: Type,
    keywords: ['paragraph', 'plain', 'body', 'p'],
    shortcut: 'Mod-Alt-0',
    run: (editor, range) => start(editor, range).clearNodes().setParagraph().run(),
  },
  ...([1, 2, 3, 4, 5, 6] as const).map((level): BlockAction => ({
    id: `block.heading${level}`,
    title: `Heading ${level}`,
    section: level <= 3 ? 'Text' : 'More headings',
    icon: headingIcons[level - 1]!,
    keywords: ['heading', ...headingKeywords[level]],
    shortcut: `Mod-Alt-${level}`,
    markdown: `${'#'.repeat(level)}`,
    run: heading(level),
  })),
  {
    id: 'block.quote',
    title: 'Quote',
    section: 'Text',
    icon: Quote,
    keywords: ['blockquote', 'citation', 'pull'],
    shortcut: 'Mod-Shift-B',
    markdown: '>',
    run: (editor, range) => start(editor, range).toggleBlockquote().run(),
  },
  {
    id: 'block.codeBlock',
    title: 'Code block',
    section: 'Text',
    icon: SquareCode,
    keywords: ['code', 'pre', 'snippet', 'fence', 'program'],
    shortcut: 'Mod-Alt-C',
    markdown: '```',
    run: (editor, range) => start(editor, range).toggleCodeBlock().run(),
  },
  {
    id: 'block.mermaid',
    title: 'Mermaid chart',
    section: 'Text',
    icon: SquareCode,
    keywords: ['flowchart'],
    markdown: '```mermaid',
    run: (editor, range) => start(editor, range).setCodeBlock({ language: 'mermaid' }).run(),
  },
  {
    id: 'block.bulletList',
    title: 'Bulleted list',
    section: 'Lists',
    icon: List,
    keywords: ['bullets', 'unordered', 'ul', 'points'],
    shortcut: 'Mod-Shift-8',
    markdown: '-',
    run: (editor, range) => start(editor, range).toggleBulletList().run(),
  },
  {
    id: 'block.orderedList',
    title: 'Numbered list',
    section: 'Lists',
    icon: ListOrdered,
    keywords: ['ordered', 'ol', 'numbers', 'numbering', 'steps'],
    shortcut: 'Mod-Shift-7',
    markdown: '1.',
    run: (editor, range) => start(editor, range).toggleOrderedList().run(),
  },
  {
    id: 'block.taskList',
    title: 'Task list',
    section: 'Lists',
    icon: ListTodo,
    keywords: ['todo', 'checkbox', 'check', 'checklist'],
    shortcut: 'Mod-Shift-9',
    markdown: '[ ]',
    run: (editor, range) => start(editor, range).toggleTaskList().run(),
  },
  ...CALLOUT_KINDS.map((kind, i): BlockAction => ({
    id: `block.callout.${kind}`,
    title: calloutMeta[kind].title,
    section: 'Callouts',
    icon: calloutMeta[kind].icon,
    keywords: calloutMeta[kind].keywords,
    shortcut: `Mod-Alt-Shift-${i + 1}`,
    markdown: `> [!${kind.toUpperCase()}]`,
    run: (editor, range) => start(editor, range).wrapIn('callout', { kind }).run(),
  })),
  {
    id: 'block.table',
    title: 'Table',
    section: 'Insert',
    icon: Table,
    keywords: ['grid', 'rows', 'columns', 'spreadsheet'],
    shortcut: 'Mod-Alt-T',
    run: (editor, range) =>
      start(editor, range)
        .command(leaveTable)
        .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
        .run(),
  },
  {
    id: 'block.divider',
    title: 'Divider',
    section: 'Insert',
    icon: Minus,
    keywords: ['horizontal rule', 'hr', 'line', 'separator', 'break'],
    shortcut: 'Mod-Alt-H',
    markdown: '---',
    run: (editor, range) => start(editor, range).command(leaveTable).setHorizontalRule().run(),
  },
  {
    id: 'block.toggle',
    title: 'Toggle',
    section: 'Insert',
    icon: ListCollapse,
    keywords: ['details', 'collapse', 'expand', 'disclosure', 'fold'],
    shortcut: 'Mod-Alt-D',
    run: (editor, range) =>
      start(editor, range).command(leaveTable).setDetails().command(openToggle).run(),
  },
  {
    id: 'block.mathBlock',
    title: 'Math block',
    section: 'Insert',
    icon: Sigma,
    keywords: ['equation', 'latex', 'katex', 'formula', 'tex'],
    shortcut: 'Mod-Alt-Shift-M',
    markdown: '$$',
    run: delegate('insert.mathBlock', (editor, range) =>
      start(editor, range)
        .insertContent({ type: 'blockMath', attrs: { latex: 'a^2 + b^2 = c^2' } })
        .run(),
    ),
  },
  {
    id: 'block.mathInline',
    title: 'Inline math',
    section: 'Insert',
    icon: Radical,
    keywords: ['equation', 'latex', 'katex', 'formula', 'tex'],
    shortcut: 'Mod-Shift-M',
    run: delegate('insert.mathInline', (editor, range) =>
      start(editor, range)
        .insertContent({ type: 'inlineMath', attrs: { latex: 'x' } })
        .run(),
    ),
  },
  {
    id: 'block.footnote',
    title: 'Footnote',
    section: 'Insert',
    icon: Superscript,
    keywords: ['note', 'reference', 'citation', 'source'],
    shortcut: 'Mod-Alt-F',
    run: delegate('insert.footnote', insertFootnote),
  },
  {
    id: 'block.image',
    title: 'Image',
    section: 'Insert',
    icon: Image,
    keywords: ['picture', 'photo', 'upload', 'figure', 'screenshot'],
    available: () => hasCommand('insert.image'),
    run: (editor, range) => {
      if (range) editor.chain().focus().deleteRange(range).run();
      runCommand('insert.image', editor);
    },
  },
];

/** Whether a block can be made where the cursor is. A cell holds words, and none that a line can become. */
export function isAvailable(editor: Editor, block: BlockAction): boolean {
  return (block.available?.() ?? true) && (block.section === 'Insert' || !inTable(editor));
}

/**
 * Insert commands other features register for blocks this menu already lists. The slash row stays
 * (one row per block) and runs the feature's command when it is there, since the feature knows its
 * block best (the next free footnote label, a table's header row).
 */
export const DELEGATES: Record<string, string> = {
  'block.codeBlock': 'insert.codeBlock',
  'block.bulletList': 'insert.bulletList',
  'block.orderedList': 'insert.orderedList',
  'block.taskList': 'insert.taskList',
  'block.table': 'insert.table',
  'block.toggle': 'insert.toggle',
  'block.mathBlock': 'insert.mathBlock',
  'block.mathInline': 'insert.mathInline',
  'block.footnote': 'insert.footnote',
  'block.image': 'insert.image',
};

/** The registry ids whose actions already appear in the slash menu as blocks. */
export const DELEGATED_IDS = new Set([...Object.values(DELEGATES), 'insert.callout']);

/** The block types the bubble toolbar can turn the selection into. */
export const TURN_INTO = [
  'block.paragraph',
  'block.heading1',
  'block.heading2',
  'block.heading3',
  'block.bulletList',
  'block.orderedList',
  'block.taskList',
  'block.quote',
] as const;

/** Which of TURN_INTO the selection is in now, for the dropdown's label. */
export function currentBlock(editor: Editor): (typeof TURN_INTO)[number] {
  if (editor.isActive('taskList')) return 'block.taskList';
  if (editor.isActive('orderedList')) return 'block.orderedList';
  if (editor.isActive('bulletList')) return 'block.bulletList';
  if (editor.isActive('blockquote')) return 'block.quote';
  for (const level of [1, 2, 3] as const) {
    if (editor.isActive('heading', { level })) return `block.heading${level}`;
  }
  return 'block.paragraph';
}

/** Turns the selected blocks into `id`, lifting them out of any list or quote first. */
export function turnInto(editor: Editor, id: (typeof TURN_INTO)[number]): void {
  const chain = editor.chain().focus().clearNodes();
  switch (id) {
    case 'block.paragraph':
      chain.setParagraph();
      break;
    case 'block.bulletList':
      chain.toggleBulletList();
      break;
    case 'block.orderedList':
      chain.toggleOrderedList();
      break;
    case 'block.taskList':
      chain.toggleTaskList();
      break;
    case 'block.quote':
      chain.setParagraph().wrapIn('blockquote');
      break;
    default:
      chain.setNode('heading', { level: Number(id.slice(-1)) });
  }
  chain.run();
}

export function blockById(id: string): BlockAction | undefined {
  return BLOCKS.find((b) => b.id === id);
}
