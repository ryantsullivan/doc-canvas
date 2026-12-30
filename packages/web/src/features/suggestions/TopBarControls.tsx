import { useEffect } from 'react';
import { ToggleGroup } from 'radix-ui';
import type * as Y from 'yjs';
import type { ClaudeMode, ReviewState } from '@doc-canvas/core';
import { Tooltip, reviewStateName, type BarClaude, type BarReview } from '@canvas/design';
import { PencilLine } from '@canvas/design/icons';
import { registerCommands, type Command } from '../../lib/commands';
import { useSession } from '../../editor/Editor';
import { announce } from '../../lib/announce';
import { editMode, useEditMode, type EditMode } from './store';
import { useDocMeta } from './hooks';
import { useClaudeHearing } from '../comments/claudeLink';
import { LISTENING_TEXT } from './listening';
import { toggleSuggesting } from './actions';
import { SHORTCUTS } from './extension';

/** Whether the person's own changes go in or are suggested. */
export function ModeSwitch({ disabled }: { disabled: boolean }) {
  const mode = useEditMode();
  return (
    <Tooltip content="Suggesting turns your changes into suggestions" shortcut={SHORTCUTS.toggle}>
      <ToggleGroup.Root
        type="single"
        className="dc-mode-switch"
        aria-label="Editing mode"
        value={mode}
        data-mode={mode}
        disabled={disabled}
        onValueChange={(v) => {
          if (v && v !== editMode.get()) toggleSuggesting();
        }}
      >
        <ToggleGroup.Item value={'editing' satisfies EditMode} className="dc-mode-item">
          Editing
        </ToggleGroup.Item>
        <ToggleGroup.Item value={'suggesting' satisfies EditMode} className="dc-mode-item">
          <PencilLine size={14} aria-hidden="true" />
          Suggesting
        </ToggleGroup.Item>
      </ToggleGroup.Root>
    </Tooltip>
  );
}

const MODES: Record<ClaudeMode, { title: string; detail: string }> = {
  auto: {
    title: 'Auto',
    detail:
      'The AI writes directly in an empty document, in a draft of its own until you edit it or comment on it, and in new sections of a draft. Otherwise it suggests.',
  },
  suggest: {
    title: 'Always suggest',
    detail: 'Every change waits for you to accept or reject it.',
  },
  direct: {
    title: 'Edit directly',
    detail: 'The AI changes the document at once. You can still undo each change.',
  },
};
const SAYS = {
  auto: MODES.auto.detail,
  suggest: MODES.suggest.detail,
  direct: MODES.direct.detail,
};
const STATES: ReviewState[] = ['draft', 'in-review', 'approved'];

function chooseMode(meta: Y.Map<unknown>, mode: ClaudeMode) {
  meta.set('claudeMode', mode);
  announce(`AI: ${MODES[mode].title}. ${MODES[mode].detail}`);
}
function chooseState(meta: Y.Map<unknown>, state: ReviewState) {
  meta.set('reviewState', state);
  announce(`Review state: ${reviewStateName(state)}.`);
}

/** Both menus' choices as commands, for the command menu. */
const choiceCommands = (meta: Y.Map<unknown>): Command[] => [
  ...STATES.map((state) => ({
    id: `review.state.${state}`,
    title: `Review state: ${reviewStateName(state)}`,
    group: 'Review',
    keywords: ['status', 'mark as'],
    run: () => chooseState(meta, state),
  })),
  ...(Object.keys(MODES) as ClaudeMode[]).map((mode) => ({
    id: `claude.mode.${mode}`,
    title: `How the AI’s changes land: ${MODES[mode].title}`,
    group: 'AI',
    keywords: ['mode', 'suggestions', 'how claude edits'],
    run: () => chooseMode(meta, mode),
  })),
];

/** How Claude's changes land, whether it is listening, and where the document stands, for the top bar. */
export function useReviewChoices(
  disabled: boolean,
): Pick<BarClaude, 'mode' | 'hears'> & Pick<BarReview, 'state'> {
  const { meta } = useSession();
  useEffect(() => registerCommands(choiceCommands(meta)), [meta]);
  const [mode] = useDocMeta('claudeMode', 'auto');
  const [state] = useDocMeta('reviewState', 'draft');
  const hearing = useClaudeHearing();
  return {
    mode: {
      value: mode && mode in MODES ? mode : 'auto',
      says: SAYS,
      disabled,
      onChange: (to) => chooseMode(meta, to),
    },
    hears: hearing && { listening: hearing === 'yes', ...LISTENING_TEXT[hearing] },
    state: {
      value: state && STATES.includes(state) ? state : 'draft',
      disabled,
      onChange: (to) => chooseState(meta, to),
    },
  };
}
