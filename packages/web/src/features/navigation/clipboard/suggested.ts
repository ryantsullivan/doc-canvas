import { Fragment, type Node as PMNode } from '@tiptap/pm/model';

const SIDES = { original: 'insert', accepted: 'delete' } as const;

/**
 * Content as it stands without its open suggestions, as the file has it. When all of it is only
 * proposed, that is what was meant, and it comes as proposed.
 */
export function withoutSuggestions(content: Fragment): Fragment {
  const original = only(content, 'original');
  return original.size || !content.size ? original : only(content, 'accepted');
}

function only(content: Fragment, version: keyof typeof SIDES): Fragment {
  const nodes: PMNode[] = [];
  content.forEach((node) => {
    const kind = suggestedAs(node);
    if (kind === SIDES[version]) return;
    if (node.isText || node.isLeaf || kind) {
      const attrs =
        node.isText || !node.attrs.suggestion ? null : { ...node.attrs, suggestion: null };
      const marks = node.marks.filter((m) => !m.type.name.startsWith('suggestion'));
      nodes.push(attrs ? node.type.create(attrs, node.content, marks) : node.mark(marks));
      return;
    }
    const inner = only(node.content, version);
    if (inner.size || !node.content.size) nodes.push(node.copy(inner));
    // A table keeps its cells, also when nothing is left in one.
    else if (/^table(Cell|Header)$/.test(node.type.name)) {
      const empty = node.type.createAndFill(node.attrs);
      if (empty) nodes.push(empty);
    }
  });
  return Fragment.fromArray(nodes);
}

function suggestedAs(node: PMNode): string | null {
  const block = node.attrs.suggestion as { kind: string } | null | undefined;
  if (block) return block.kind;
  const mark = node.marks.find((m) => m.type.name.startsWith('suggestion'));
  return mark ? mark.type.name.slice('suggestion'.length).toLowerCase() : null;
}
