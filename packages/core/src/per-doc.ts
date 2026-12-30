import type { Node } from '@tiptap/pm/model';

/**
 * Remembers what `read` found in a document, or in a block of one. A node never changes, and an edit keeps
 * the blocks that it leaves alone, so what was read of them still holds. Nobody may change what it gives.
 */
export function perDoc<T extends object>(read: (node: Node) => T): (node: Node) => T {
  const known = new WeakMap<Node, T>();
  return (node) => {
    let found = known.get(node);
    if (!found) known.set(node, (found = read(node)));
    return found;
  };
}
