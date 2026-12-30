import { useEffect } from 'react';
import { useCurrentEditor, useEditorState } from '@tiptap/react';
import type { Editor } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import { Button, Tooltip } from '@canvas/design';
import { registerCommands } from '../../lib/commands';
import { notify } from '../../lib/notice';
import { scrollToPos } from '../../lib/scrollToPos';
import { factsIn, type PlacedFact } from './extension';

/** The facts that somebody has to look at: those whose source changed, or else those without one. */
function toLookAt(facts: readonly PlacedFact[]): PlacedFact[] {
  const changed = facts.filter((fact) => fact.state === 'changed');
  return changed.length ? changed : facts.filter((fact) => fact.state === 'none');
}

/** Puts the cursor in the next of them, which opens its card. */
export function nextFact(editor: Editor): void {
  const facts = toLookAt(factsIn(editor.state)).sort((a, b) => a.from - b.from);
  if (!facts.length) return notify('Every fact that is marked has its source.');
  const at = editor.state.selection.from;
  const next = facts.find((fact) => fact.from > at) ?? facts[0]!;
  const { doc, tr } = editor.state;
  editor.view.dispatch(tr.setSelection(TextSelection.create(doc, next.from + 1)));
  editor.view.focus();
  scrollToPos(editor, next.from);
}

/** In the status bar, how many facts need a look; pressing it goes to the next one. */
export function FactsStatus() {
  const { editor } = useCurrentEditor();
  useEffect(
    () =>
      registerCommands([
        {
          id: 'facts.next',
          title: 'Next fact without a source',
          group: 'Review',
          keywords: ['facts', 'sources', 'changed', 'cite', 'check'],
          run: nextFact,
        },
      ]),
    [],
  );
  return editor && <Status editor={editor} />;
}

function Status({ editor }: { editor: Editor }) {
  const [changed, count] = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      const facts = toLookAt(factsIn(e.state));
      return [facts[0]?.state === 'changed', facts.length] as const;
    },
  });
  if (!count) return null;
  const facts = count === 1 ? '1 fact' : `${count} facts`;
  return (
    <Tooltip side="top" content="Go to the next one">
      <Button
        size="sm"
        variant="ghost"
        className="dc-facts-status"
        onClick={() => nextFact(editor)}
      >
        {changed ? `${facts}: the source changed` : `${facts} without a source`}
      </Button>
    </Tooltip>
  );
}
