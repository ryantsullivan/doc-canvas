import type { Fragment, Node as PMNode } from '@tiptap/pm/model';

/**
 * What was copied, for a place that takes only plain text: the words as they are read, with bullets and
 * numbers, and cells apart by tabs as spreadsheets have them. Copy as Markdown gives the signs.
 */
export function plainText(content: Fragment): string {
  // Words out of one block come without the list or the quote around them.
  if (content.firstChild?.type.spec.tableRole === 'row') return rows(content);
  let inner = content;
  while (inner.childCount === 1 && !inner.firstChild!.isTextblock && inner.firstChild!.childCount)
    if (inner.firstChild!.type.spec.tableRole) break;
    else inner = inner.firstChild!.content;
  if (inner.childCount === 1 && inner.firstChild!.isTextblock) return words(inner.firstChild!);
  return content.firstChild?.isInline ? inline(content) : blocks(content);
}

const filled = (parts: string[]) => parts.filter((part) => part.trim());

function children(content: Fragment): PMNode[] {
  const nodes: PMNode[] = [];
  content.forEach((node) => nodes.push(node));
  return nodes;
}

function blocks(content: Fragment): string {
  return filled(children(content).map(block)).join('\n\n');
}

const words = (node: PMNode) => inline(node.content);

function inline(content: Fragment): string {
  return children(content)
    .map((node) => {
      if (node.isText) return node.text ?? '';
      if (node.type.name === 'hardBreak') return '\n';
      if (node.type.name === 'inlineMath') return String(node.attrs.latex);
      if (node.type.name === 'rawInline') return shown(String(node.attrs.source));
      return '';
    })
    .join('');
}

/** The words of a link or a picture that is kept as it is in the file. Tags have none. */
function shown(source: string): string {
  return /^!?\[([^\]]*)\]/.exec(source)?.[1] ?? source.replace(/<[^>]*>/g, '');
}

function block(node: PMNode): string {
  const { name } = node.type;
  if (node.isTextblock) return words(node);
  if (/List$/.test(name)) return list(node);
  if (name === 'table') return rows(node.content);
  if (name === 'blockMath') return String(node.attrs.latex);
  if (name === 'rawBlock') return String(node.attrs.source);
  if (node.isLeaf) {
    const { alt, title, data, src } = node.attrs;
    return String(alt || title || data || src || '');
  }
  return blocks(node.content);
}

function rows(content: Fragment): string {
  return children(content)
    .map((row) =>
      children(row.content)
        .map((cell) => blocks(cell.content).replace(/\s+/g, ' '))
        .join('\t'),
    )
    .join('\n');
}

function list(node: PMNode): string {
  const isOrdered = node.type.name === 'orderedList' || node.attrs.ordered === true;
  return children(node.content)
    .map((item, i) => {
      const isTask = item.type.name === 'taskItem' && !item.attrs.plain;
      const marker = [
        isOrdered ? `${Number(node.attrs.start ?? 1) + i}.` : isTask ? '' : '-',
        isTask && (item.attrs.checked ? '[x]' : '[ ]'),
      ];
      const start = `${marker.filter(Boolean).join(' ')} `;
      return (
        start +
        filled(children(item.content).map(block))
          .join('\n')
          .replaceAll('\n', `\n${' '.repeat(start.length)}`)
      );
    })
    .join('\n');
}
