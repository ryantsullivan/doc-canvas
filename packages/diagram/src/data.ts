import type { EsNode } from './ast.js';

/** Stands for the rows where a label's id is asked for. No label can have it: an id starts with a letter. */
export const DATA_LABEL = '$data';

/** The rows that a module draws from, written in it as CSV: `export const data = `…`;`. */
export interface DataSite {
  /** The CSV, or undefined when it has values in it that are computed. */
  text: string | undefined;
  node: EsNode;
}

/** Find the rows of a parsed module. A `data` that is not text is the module's own business. */
export function findData(ast: EsNode): DataSite | undefined {
  for (const stmt of ast.body as EsNode[]) {
    const decl = stmt.type === 'ExportNamedDeclaration' && (stmt.declaration as EsNode | null);
    if (!decl || decl.type !== 'VariableDeclaration') continue;
    for (const { id, init } of decl.declarations as { id: EsNode; init: EsNode | null }[]) {
      if (id.type !== 'Identifier' || id.name !== 'data' || !init) continue;
      if (init.type === 'Literal' && typeof init.value === 'string')
        return { text: init.value, node: init };
      if (init.type !== 'TemplateLiteral') return undefined;
      const [only, ...more] = init.quasis as { value: { cooked: string } }[];
      return { text: more.length ? undefined : only!.value.cooked, node: init };
    }
  }
  return undefined;
}

/** CSV as it stands in a module. */
export function dataLiteral(csv: string): string {
  const text = csv.trim().replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
  return `\`\n${text}\n\``;
}
