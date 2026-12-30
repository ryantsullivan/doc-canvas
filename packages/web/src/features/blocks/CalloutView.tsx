import {
  ChevronDown,
  Info,
  Lightbulb,
  MessageSquareExclamationPoint,
  OctagonExclamationPoint,
  TriangleExclamationPoint,
  type LucideIcon,
} from '@canvas/design/icons';
import { NodeViewContent, NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { CALLOUT_KINDS, type CalloutKind } from '@doc-canvas/core';
import { MenuLabel, MenuRadioGroup, MenuRadioItem } from '@canvas/design';
import { BlockMenu } from './BlockMenu';
import { announce } from '../../lib/announce';

export const CALLOUT_META: Record<CalloutKind, { label: string; icon: LucideIcon }> = {
  note: { label: 'Note', icon: Info },
  tip: { label: 'Tip', icon: Lightbulb },
  important: { label: 'Important', icon: MessageSquareExclamationPoint },
  warning: { label: 'Warning', icon: TriangleExclamationPoint },
  caution: { label: 'Caution', icon: OctagonExclamationPoint },
};

export function calloutMeta(kind: unknown) {
  return CALLOUT_META[kind as CalloutKind] ?? CALLOUT_META.note;
}

/** A callout: its icon and kind above the content; the kind is a menu to switch it. */
export function CalloutView({ node, updateAttributes, editor }: ReactNodeViewProps) {
  const kind = (CALLOUT_KINDS as readonly string[]).includes(node.attrs.kind as string)
    ? (node.attrs.kind as CalloutKind)
    : 'note';
  const { label, icon: Icon } = CALLOUT_META[kind];
  return (
    <NodeViewWrapper
      as="aside"
      className="dc-callout"
      data-callout=""
      data-kind={kind}
      role="note"
      aria-label={label}
    >
      <div className="dc-callout-head" contentEditable={false} data-block-toolbar="">
        <BlockMenu
          label="Callout kind"
          onPicked={() => editor.commands.focus()}
          trigger={
            <button
              type="button"
              className="dc-callout-kind"
              aria-label={`Callout kind: ${label}`}
              disabled={!editor.isEditable}
            >
              <Icon size={15} aria-hidden="true" />
              <span>{label}</span>
              <ChevronDown size={12} aria-hidden="true" className="dc-callout-chevron" />
            </button>
          }
        >
          {(pick) => (
            <>
              <MenuLabel>Callout kind</MenuLabel>
              <MenuRadioGroup
                value={kind}
                onValueChange={pick((v: string) => {
                  updateAttributes({ kind: v });
                  announce(`Callout set to ${calloutMeta(v).label}.`);
                })}
              >
                {CALLOUT_KINDS.map((k) => (
                  <MenuRadioItem key={k} value={k}>
                    {CALLOUT_META[k].label}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </>
          )}
        </BlockMenu>
      </div>
      <NodeViewContent className="dc-callout-body" />
    </NodeViewWrapper>
  );
}
