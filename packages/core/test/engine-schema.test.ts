import type { AttributeSpec } from '@tiptap/pm/model';
import { expect, it } from 'vitest';
import { docSchema } from '../src/schema.js';

/**
 * The Rust engine reads the schema from a file, so that it is always this one. After a change to the
 * schema, run `pnpm vitest run packages/core/test/engine-schema.test.ts --update`.
 */
it('is the schema that the Rust engine has', async () => {
  const { nodes, marks } = docSchema();
  const defaults = (attrs: Record<string, AttributeSpec> | null | undefined) =>
    Object.fromEntries(Object.entries(attrs ?? {}).map(([name, spec]) => [name, spec.default]));
  const file = {
    nodes: Object.values(nodes).map(({ name, spec, isInline, inlineContent }) => ({
      name,
      content: spec.content ?? '',
      group: spec.group ?? '',
      inline: isInline,
      isolating: spec.isolating ?? false,
      marks: inlineContent && spec.marks !== '',
      attrs: defaults(spec.attrs),
    })),
    marks: Object.values(marks).map((mark) => ({
      name: mark.name,
      excludes: Object.values(marks)
        .filter((other) => mark.excludes(other))
        .map((other) => other.name),
      attrs: defaults(mark.spec.attrs),
    })),
  };
  // The engine takes these for granted.
  for (const { spec } of [...Object.values(nodes), ...Object.values(marks)])
    for (const attr of Object.values((spec.attrs ?? {}) as Record<string, AttributeSpec>))
      expect(attr).toHaveProperty('default');
  for (const node of Object.values(nodes)) expect(node.isAtom).toBe(node.isLeaf);
  await expect(JSON.stringify(file, null, 2) + '\n').toMatchFileSnapshot(
    '../../../engine/crates/doc-model/src/schema.json',
  );
});
