import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { Code } from '@canvas/design/icons';
import { CardHead } from './placeholders';

/**
 * A part of the file that the page has no block for: HTML, a comment in the file, or Markdown of
 * another tool. It says what it is and shows its first lines, so that nobody deletes it blindly.
 */
export function RawView({ node, selected }: ReactNodeViewProps) {
  const source = String(node.attrs.source).trim();
  const isHtml = node.attrs.format === 'html';
  const isNote = isHtml && /^<!--[\s\S]*-->$/.test(source) && !source.slice(4, -3).includes('-->');
  const kind = isNote ? 'Note in the file' : isHtml ? 'HTML' : 'Markdown';
  return (
    <NodeViewWrapper
      as="figure"
      className="dc-card dc-raw"
      data-raw-block=""
      data-selected={selected || undefined}
      aria-label={`${kind}, kept as it is in the file`}
    >
      <div contentEditable={false}>
        <CardHead
          icon={<Code size={16} aria-hidden="true" />}
          kind={kind}
          title=""
          meta={isNote ? 'Readers do not see it.' : 'Kept as it is in the file.'}
        />
        <pre className="dc-raw-source">{isNote ? source.slice(4, -3).trim() : source}</pre>
      </div>
    </NodeViewWrapper>
  );
}
