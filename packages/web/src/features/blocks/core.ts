import { coreExtensions } from '@doc-canvas/core';
import type { Node } from '@tiptap/core';

/**
 * A node extension exactly as core configures it, to extend with a node view or plugins. Extending
 * the core instance (rather than Tiptap's own) keeps every attribute and option core adds.
 */
export function coreNode(name: string): Node {
  const ext = coreExtensions().find((e) => e.name === name);
  if (!ext || ext.type !== 'node') throw new Error(`core has no node named ${name}`);
  return ext as Node;
}
