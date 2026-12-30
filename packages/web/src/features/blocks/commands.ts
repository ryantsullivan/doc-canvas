import { Extension, type Editor } from '@tiptap/core';
import { NodeSelection, Selection, TextSelection } from '@tiptap/pm/state';
import { CALLOUT_KINDS } from '@doc-canvas/core';
import { runCommand, type Command } from '../../lib/commands';
import { requestEdit } from './bus';
import { calloutMeta } from './CalloutView';
import { openToggle, toggleDetails } from './details';
import { backToText, footnoteAtCursor, insertFootnote, jumpToNote } from './footnotes';
import { pickImages, replaceImage } from './images';
import { insertBlock } from './insertBlock';
import { SIZE_COMMANDS } from './imageSize';
import { selectedNode } from './selected';
import { inTaskItem, toggleTask } from './lists';
import { addLine, canMoveLine, inTable, leaveTable, moveLine, setColumnAlign } from './table';

const LIST_ITEMS = ['listItem', 'taskItem'] as const;

function inNode(editor: Editor, name: string): number | null {
  const { $from } = editor.state.selection;
  for (let d = $from.depth; d > 0; d--)
    if ($from.node(d).type.name === name) return $from.before(d);
  return null;
}

/** Moves focus to the controls of the block holding the cursor (Alt-F10, as in most editors). */
export function focusBlockToolbar(editor: Editor): boolean {
  const focus = (root: Element | null | undefined) => {
    const b = root?.querySelector<HTMLElement>('[data-block-toolbar] button:not([disabled])');
    b?.focus();
    return !!b;
  };
  if (inTable(editor)) {
    const b = document.querySelector<HTMLElement>('.dc-table-toolbar button');
    b?.focus();
    if (b) return true;
  }
  const sel = editor.state.selection;
  if (sel instanceof NodeSelection) {
    const b = document.querySelector<HTMLElement>('.dc-block-bar button');
    b?.focus();
    return !!b || focus(editor.view.nodeDOM(sel.from) as Element | null);
  }
  const { $from } = sel;
  for (let d = $from.depth; d > 0; d--) {
    if (focus(editor.view.nodeDOM($from.before(d)) as Element | null)) return true;
  }
  return false;
}

/** Moves focus to the first part of the selected diagram, where Enter edits its label. */
export function focusDiagramParts(editor: Editor): boolean {
  const diagram = selectedNode(editor, ['diagram']);
  const figure = diagram && (editor.view.nodeDOM(diagram.pos) as Element | null);
  const part = figure?.querySelector<SVGElement>(':is([data-anchor], [data-free])[tabindex]');
  part?.focus();
  return !!part;
}

/** Mod-Enter: tick a task, open or close a toggle, or go between a footnote and its note. */
function modEnter(editor: Editor): boolean {
  if (toggleTask(editor)) return true;
  if (toggleDetails(editor)) return true;
  const f = footnoteAtCursor(editor);
  if (f) return f.in === 'ref' ? jumpToNote(editor, f.label) : backToText(editor, f.label);
  return false;
}

const isMac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);

/** Control with Home and End: to the start and the end of the document, with Shift selecting up to there. */
function ends(editor: Editor): Record<string, () => boolean> {
  const go = (end: boolean, extend: boolean) => () => {
    const { doc, tr, selection } = editor.state;
    const to = end ? Selection.atEnd(doc) : Selection.atStart(doc);
    const next = extend ? TextSelection.between(selection.$anchor, to.$head) : to;
    editor.view.dispatch(tr.setSelection(next).scrollIntoView());
    return true;
  };
  return {
    'Ctrl-End': go(true, false),
    'Ctrl-Home': go(false, false),
    'Ctrl-Shift-End': go(true, true),
    'Ctrl-Shift-Home': go(false, true),
  };
}

/** Keys for the rich blocks. Each returns false when it does not apply, so other keys still work. */
export const BlockKeys = Extension.create({
  name: 'dcBlockKeys',
  priority: 1000,
  addKeyboardShortcuts() {
    return {
      'Mod-Enter': () => modEnter(this.editor),
      'Alt-F10': () => focusBlockToolbar(this.editor),
      // The browser goes to the last line of text it finds, which is not in a table at the end.
      ...(isMac ? {} : ends(this.editor)),
      Enter: () => {
        const math = selectedNode(this.editor, ['blockMath', 'inlineMath']);
        if (math) {
          requestEdit(this.editor, { kind: 'math', pos: math.pos });
          return true;
        }
        if (selectedNode(this.editor, ['chart'])) return runCommand('chart.edit', this.editor);
        if (selectedNode(this.editor, ['diagram'])) return focusDiagramParts(this.editor);
        const image = selectedNode(this.editor, ['image']);
        if (image) {
          requestEdit(this.editor, { kind: 'alt', pos: image.pos });
          return true;
        }
        return false;
      },
    };
  },
});

function insertMath(editor: Editor, display: boolean) {
  const { schema } = editor.state;
  if (display) {
    const pos = insertBlock(editor, schema.nodes.blockMath!.create({ latex: '' }));
    if (pos !== null) requestEdit(editor, { kind: 'math', pos });
    return;
  }
  const { from, to } = editor.state.selection;
  const latex = editor.state.doc.textBetween(from, to, ' ');
  editor
    .chain()
    .focus()
    .command(({ tr }) => {
      if (!tr.selection.$from.parent.inlineContent) return false;
      tr.replaceWith(from, to, schema.nodes.inlineMath!.create({ latex }));
      tr.setSelection(TextSelection.create(tr.doc, from + 1));
      return true;
    })
    .run();
  if (!latex) requestEdit(editor, { kind: 'math', pos: from });
}

/** A cell holds words, and none of the blocks that a line can become. */
const outsideTable = (editor: Editor) => !inTable(editor);

/** Every command this slice offers, for the command menu, the slash menu and the toolbars. */
export function blockCommands(docPath: string): Command[] {
  const table = (id: string, title: string, run: (e: Editor) => void): Command => ({
    id: `table.${id}`,
    title,
    group: 'Table',
    when: inTable,
    run,
  });
  const move = (id: string, title: string, line: 'row' | 'column', dir: -1 | 1): Command => ({
    ...table(id, title, (e) => moveLine(e, line, dir)),
    keywords: ['reorder', 'swap'],
    when: (e) => canMoveLine(e, line, dir),
  });
  return [
    {
      id: 'insert.table',
      title: 'Table',
      group: 'Insert',
      keywords: ['grid', 'rows', 'columns'],
      run: (e) =>
        e
          .chain()
          .focus()
          .command(leaveTable)
          .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
          .run(),
    },
    {
      id: 'insert.codeBlock',
      title: 'Code block',
      group: 'Insert',
      shortcut: 'Mod-Alt-c',
      keywords: ['code', 'snippet', 'pre', 'fence'],
      when: outsideTable,
      run: (e) => e.chain().focus().setCodeBlock().run(),
    },
    {
      id: 'insert.callout',
      title: 'Callout',
      group: 'Insert',
      keywords: ['note', 'tip', 'important', 'warning', 'caution', 'alert', 'admonition'],
      when: outsideTable,
      run: (e) => e.chain().focus().wrapIn('callout', { kind: 'note' }).run(),
    },
    {
      id: 'insert.toggle',
      title: 'Toggle',
      group: 'Insert',
      keywords: ['details', 'collapse', 'disclosure', 'summary'],
      run: (e) => e.chain().focus().command(leaveTable).setDetails().command(openToggle).run(),
    },
    {
      id: 'insert.footnote',
      title: 'Footnote',
      group: 'Insert',
      keywords: ['note', 'reference', 'citation'],
      run: (e) => insertFootnote(e),
    },
    {
      id: 'insert.mathBlock',
      title: 'Formula block',
      group: 'Insert',
      keywords: ['math', 'latex', 'katex', 'equation'],
      run: (e) => insertMath(e, true),
    },
    {
      id: 'insert.mathInline',
      title: 'Inline formula',
      group: 'Insert',
      keywords: ['math', 'latex', 'katex', 'equation'],
      run: (e) => insertMath(e, false),
    },
    {
      id: 'insert.image',
      title: 'Image',
      group: 'Insert',
      keywords: ['picture', 'photo', 'upload', 'screenshot'],
      run: (e) => pickImages(e, docPath),
    },
    {
      id: 'insert.chart',
      title: 'Chart',
      group: 'Insert',
      keywords: ['graph', 'plot', 'bar', 'line', 'area', 'pie', 'data', 'numbers'],
      run: (e) => requestEdit(e, { kind: 'chart', pos: -1 }),
    },
    {
      id: 'insert.bulletList',
      title: 'Bulleted list',
      group: 'Insert',
      keywords: ['ul', 'unordered'],
      when: outsideTable,
      run: (e) => e.chain().focus().toggleBulletList().run(),
    },
    {
      id: 'insert.orderedList',
      title: 'Numbered list',
      group: 'Insert',
      keywords: ['ol', 'ordered'],
      when: outsideTable,
      run: (e) => e.chain().focus().toggleOrderedList().run(),
    },
    {
      id: 'insert.taskList',
      title: 'Task list',
      group: 'Insert',
      keywords: ['todo', 'checkbox', 'checklist'],
      when: outsideTable,
      run: (e) => e.chain().focus().toggleTaskList().run(),
    },
    table('addRowBefore', 'Insert row above', (e) => addLine(e, 'row', -1)),
    table('addRowAfter', 'Insert row below', (e) => addLine(e, 'row', 1)),
    move('moveRowUp', 'Move row up', 'row', -1),
    move('moveRowDown', 'Move row down', 'row', 1),
    table('deleteRow', 'Delete row', (e) => e.chain().focus().deleteRow().run()),
    table('addColumnBefore', 'Insert column left', (e) => addLine(e, 'column', -1)),
    table('addColumnAfter', 'Insert column right', (e) => addLine(e, 'column', 1)),
    move('moveColumnLeft', 'Move column left', 'column', -1),
    move('moveColumnRight', 'Move column right', 'column', 1),
    table('deleteColumn', 'Delete column', (e) => e.chain().focus().deleteColumn().run()),
    ...(['left', 'center', 'right'] as const).map((side) =>
      table(`align.${side}`, `Align column ${side}`, (e) => setColumnAlign(e, side)),
    ),
    table('deleteTable', 'Delete table', (e) => e.chain().focus().deleteTable().run()),
    ...CALLOUT_KINDS.map((kind): Command => ({
      id: `callout.${kind}`,
      title: `Make the callout ${calloutMeta(kind).label.toLowerCase()}`,
      group: 'Format',
      when: (e) => inNode(e, 'callout') !== null,
      run: (e) => {
        const pos = inNode(e, 'callout');
        if (pos === null) return;
        e.chain()
          .focus()
          .command(({ tr }) => {
            tr.setNodeMarkup(pos, undefined, { kind });
            return true;
          })
          .run();
      },
    })),
    ...(
      [
        ['list.indent', 'Indent the list item', 'sinkListItem', ['right', 'nest', 'tab', 'level']],
        [
          'list.outdent',
          'Move the list item back out',
          'liftListItem',
          ['left', 'unindent', 'level'],
        ],
      ] as const
    ).map(([id, title, move, keywords]): Command => ({
      id,
      title,
      group: 'Format',
      keywords: ['indent', ...keywords],
      when: (e) => LIST_ITEMS.some((name) => e.can()[move](name)),
      run: (e) => {
        LIST_ITEMS.some((name) => e.can()[move](name) && e.chain().focus()[move](name).run());
      },
    })),
    {
      id: 'list.toggleTask',
      title: 'Tick or untick the task',
      group: 'Format',
      shortcut: 'Mod-Enter',
      when: inTaskItem,
      run: (e) => toggleTask(e),
    },
    {
      id: 'toggle.open',
      title: 'Open or close the toggle',
      group: 'Format',
      shortcut: 'Mod-Enter',
      when: (e) => inNode(e, 'detailsSummary') !== null,
      run: (e) => toggleDetails(e),
    },
    {
      id: 'footnote.jump',
      title: 'Go between the footnote and its note',
      group: 'Navigate',
      shortcut: 'Mod-Enter',
      when: (e) => footnoteAtCursor(e) !== null,
      run: (e) => modEnter(e),
    },
    {
      id: 'block.toolbar',
      title: 'Go to the block’s controls',
      group: 'Navigate',
      shortcut: 'Alt-F10',
      run: (e) => focusBlockToolbar(e),
    },
    {
      id: 'math.edit',
      title: 'Edit the formula',
      group: 'Format',
      shortcut: 'Enter',
      when: (e) => selectedNode(e, ['blockMath', 'inlineMath']) !== null,
      run: (e) => {
        const m = selectedNode(e, ['blockMath', 'inlineMath']);
        if (m) requestEdit(e, { kind: 'math', pos: m.pos });
      },
    },
    {
      id: 'chart.edit',
      title: 'Edit the chart',
      group: 'Format',
      shortcut: 'Enter',
      when: (e) => selectedNode(e, ['chart']) !== null,
      run: (e) => {
        const m = selectedNode(e, ['chart']);
        if (m) requestEdit(e, { kind: 'chart', pos: m.pos });
      },
    },
    {
      id: 'diagram.rows',
      title: 'Edit the diagram’s numbers',
      group: 'Format',
      when: (e) => {
        const m = selectedNode(e, ['diagram']);
        return !!m && !!(e.view.nodeDOM(m.pos) as Element | null)?.querySelector('[data-rows]');
      },
      run: (e) => {
        const m = selectedNode(e, ['diagram']);
        if (m) requestEdit(e, { kind: 'rows', pos: m.pos });
      },
    },
    {
      id: 'diagram.labels',
      title: 'Edit the diagram’s labels',
      group: 'Format',
      shortcut: 'Enter',
      when: (e) => {
        const m = selectedNode(e, ['diagram']);
        const figure = m && (e.view.nodeDOM(m.pos) as Element | null);
        return !!figure?.querySelector('[data-anchor], [data-free]');
      },
      run: (e) => {
        // After the menu has closed and handed focus back.
        setTimeout(() => focusDiagramParts(e), 0);
      },
    },
    {
      id: 'image.alt',
      title: 'Edit the alt text',
      group: 'Format',
      shortcut: 'Enter',
      when: (e) => selectedNode(e, ['image']) !== null,
      run: (e) => {
        const m = selectedNode(e, ['image']);
        if (m) requestEdit(e, { kind: 'alt', pos: m.pos });
      },
    },
    {
      id: 'image.replace',
      title: 'Replace the image',
      group: 'Format',
      keywords: ['picture', 'change', 'swap', 'upload'],
      when: (e) => selectedNode(e, ['image']) !== null,
      run: (e) => {
        const m = selectedNode(e, ['image']);
        if (m) replaceImage(e, docPath, m.pos);
      },
    },
    ...SIZE_COMMANDS,
  ];
}
