import { Component, type ComponentType, type ReactNode } from 'react';
import { NodeViewContent, NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { TriangleAlert } from '@canvas/design/icons';
import { CardHead } from './placeholders';

/** Shows `fallback` when what is inside fails to draw, until the block it draws changes. */
class Guard extends Component<
  { of: unknown; fallback: ReactNode; children: ReactNode },
  { failed: boolean; of: unknown }
> {
  override state = { failed: false, of: this.props.of };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  static getDerivedStateFromProps(props: { of: unknown }, state: { of: unknown }) {
    return props.of === state.of ? null : { of: props.of, failed: false };
  }
  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/**
 * A block's view that cannot take the page down with it: a block that fails to draw says so in its
 * own place, and the rest of the document stays.
 */
export function guarded(
  View: ComponentType<ReactNodeViewProps>,
): ComponentType<ReactNodeViewProps> {
  return function GuardedView(props: ReactNodeViewProps) {
    return (
      <Guard
        of={props.node}
        fallback={
          <NodeViewWrapper className="dc-card" data-selected={props.selected || undefined}>
            <div contentEditable={false}>
              <CardHead
                icon={<TriangleAlert size={16} aria-hidden="true" />}
                kind="This block could not be shown"
                title=""
                meta="Its content is safe in the file."
              />
            </div>
            {!props.node.isAtom && <NodeViewContent />}
          </NodeViewWrapper>
        }
      >
        <View {...props} />
      </Guard>
    );
  };
}
