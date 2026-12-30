import { Parser, type Node as AcornNode } from 'acorn';
import jsx from 'acorn-jsx';

/** A loose ESTree node: acorn plus the JSX node types from acorn-jsx. */
export interface EsNode extends AcornNode {
  [key: string]: unknown;
}

const JsxParser = Parser.extend(jsx());

/** Parse a diagram module (ES module with JSX). Throws a SyntaxError with `loc` on bad input. */
export function parseModule(source: string): EsNode {
  return JsxParser.parse(source, {
    ecmaVersion: 'latest',
    sourceType: 'module',
    locations: true,
    allowHashBang: false,
  }) as unknown as EsNode;
}

export function isNode(v: unknown): v is EsNode {
  return typeof v === 'object' && v !== null && typeof (v as { type?: unknown }).type === 'string';
}

/** Visit every node depth first, with its parent and the key it sits under. */
export function walk(
  root: EsNode,
  visit: (node: EsNode, parent: EsNode | null, key: string) => void,
): void {
  const stack: [EsNode, EsNode | null, string][] = [[root, null, '']];
  while (stack.length) {
    const [node, parent, key] = stack.pop()!;
    visit(node, parent, key);
    const keys = Object.keys(node);
    for (let i = keys.length - 1; i >= 0; i--) {
      const k = keys[i]!;
      if (k === 'loc' || k === 'start' || k === 'end' || k === 'range') continue;
      const v = node[k];
      if (Array.isArray(v)) {
        for (let j = v.length - 1; j >= 0; j--) if (isNode(v[j])) stack.push([v[j], node, k]);
      } else if (isNode(v)) {
        stack.push([v, node, k]);
      }
    }
  }
}

/** The name of a JSX element (`text`, `Box`, `kit.Box`). */
export function jsxName(name: EsNode): string {
  if (name.type === 'JSXIdentifier') return String(name.name);
  if (name.type === 'JSXMemberExpression') {
    return `${jsxName(name.object as EsNode)}.${String((name.property as EsNode).name)}`;
  }
  if (name.type === 'JSXNamespacedName') {
    return `${String((name.namespace as EsNode).name)}:${String((name.name as EsNode).name)}`;
  }
  return '';
}

/** The attribute name of a JSX attribute (`id`, `xlink:href`). */
export function attrName(attr: EsNode): string {
  return attr.type === 'JSXAttribute' ? jsxName(attr.name as EsNode) : '';
}

/**
 * A JSX attribute's value when it is a plain string (`id="a"` or `id={'a'}`), else undefined.
 * `bare` is true for a JSX attribute string (`id="a"`), which has no escapes, and false for a
 * JavaScript string inside braces (`id={'a'}`).
 */
export function attrString(
  attr: EsNode,
): { value: string; node: EsNode; bare: boolean } | undefined {
  const v = attr.value as EsNode | null;
  if (!v) return undefined;
  if (v.type === 'Literal' && typeof v.value === 'string')
    return { value: v.value, node: v, bare: true };
  if (v.type === 'JSXExpressionContainer') {
    const e = v.expression as EsNode;
    if (e.type === 'Literal' && typeof e.value === 'string')
      return { value: e.value, node: e, bare: false };
    if (e.type === 'TemplateLiteral' && (e.expressions as EsNode[]).length === 0) {
      const q = (e.quasis as EsNode[])[0]!;
      return { value: String((q.value as { cooked: string }).cooked), node: e, bare: false };
    }
  }
  return undefined;
}

/** A property key as a string, for `{ id: 'a' }` and `{ 'id': 'a' }`. */
export function propKey(prop: EsNode): string | undefined {
  if (prop.type !== 'Property' || prop.computed) return undefined;
  const k = prop.key as EsNode;
  if (k.type === 'Identifier') return String(k.name);
  if (k.type === 'Literal') return String(k.value);
  return undefined;
}

/** A string literal (or a template literal with no expressions). */
export function stringValue(node: EsNode | undefined | null): string | undefined {
  if (!node) return undefined;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral' && (node.expressions as EsNode[]).length === 0) {
    return String(((node.quasis as EsNode[])[0]!.value as { cooked: string }).cooked);
  }
  return undefined;
}

/**
 * A string built only from literals (`'constr' + 'uctor'`, `` `a${'b'}` ``), folded to its value.
 * Anything computed from variables or calls is undefined.
 */
export function foldString(node: EsNode | undefined | null): string | undefined {
  if (!node) return undefined;
  if (node.type === 'Literal') {
    return typeof node.value === 'string' || typeof node.value === 'number'
      ? String(node.value)
      : undefined;
  }
  if (node.type === 'TemplateLiteral') {
    const quasis = node.quasis as EsNode[];
    const exprs = node.expressions as EsNode[];
    let out = '';
    for (let i = 0; i < quasis.length; i++) {
      const cooked = (quasis[i]!.value as { cooked: string | null }).cooked;
      if (cooked == null) return undefined;
      out += cooked;
      if (i < exprs.length) {
        const e = foldString(exprs[i]);
        if (e === undefined) return undefined;
        out += e;
      }
    }
    return out;
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    // Walk down the left spine without recursion: `a + b + c` nests to the left.
    const right: EsNode[] = [];
    let n: EsNode = node;
    while (n.type === 'BinaryExpression' && n.operator === '+') {
      right.push(n.right as EsNode);
      n = n.left as EsNode;
    }
    let out = foldString(n);
    for (let i = right.length - 1; i >= 0 && out !== undefined; i--) {
      const r = foldString(right[i]);
      out = r === undefined ? undefined : out + r;
    }
    return out;
  }
  return undefined;
}

const FUNCTION_TYPES = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
]);

/** The names a binding pattern declares (`a`, `{ a, b: [c] }`, `...d`, `e = 1`). */
function patternNames(p: EsNode | null | undefined, out: Set<string>): void {
  if (!p) return;
  switch (p.type) {
    case 'Identifier':
      out.add(String(p.name));
      break;
    case 'ObjectPattern':
      for (const prop of p.properties as EsNode[]) {
        patternNames((prop.type === 'RestElement' ? prop.argument : prop.value) as EsNode, out);
      }
      break;
    case 'ArrayPattern':
      for (const el of p.elements as (EsNode | null)[]) patternNames(el, out);
      break;
    case 'AssignmentPattern':
      patternNames(p.left as EsNode, out);
      break;
    case 'RestElement':
      patternNames(p.argument as EsNode, out);
      break;
  }
}

/** `let`, `const`, `class` and function declarations made directly in a list of statements. */
function lexicalNames(stmts: EsNode[], out: Set<string>): void {
  for (const raw of stmts) {
    const s =
      raw.type === 'ExportNamedDeclaration' || raw.type === 'ExportDefaultDeclaration'
        ? (raw.declaration as EsNode | null)
        : raw;
    if (!s) continue;
    if (s.type === 'VariableDeclaration') {
      for (const d of s.declarations as EsNode[]) patternNames(d.id as EsNode, out);
    } else if ((s.type === 'FunctionDeclaration' || s.type === 'ClassDeclaration') && s.id) {
      out.add(String((s.id as EsNode).name));
    }
  }
}

/** `var` declarations anywhere in a function body (or the module), not inside nested functions. */
function varNames(root: EsNode, out: Set<string>): void {
  const stack = [root];
  while (stack.length) {
    const node = stack.pop()!;
    if (node.type === 'VariableDeclaration' && node.kind === 'var') {
      for (const d of node.declarations as EsNode[]) patternNames(d.id as EsNode, out);
    }
    for (const [child] of children(node)) if (!FUNCTION_TYPES.has(child.type)) stack.push(child);
  }
}

/** The child nodes of a node, with the key each sits under, in source order. */
export function children(node: EsNode): [EsNode, string][] {
  const out: [EsNode, string][] = [];
  for (const k of Object.keys(node)) {
    if (k === 'loc' || k === 'start' || k === 'end' || k === 'range') continue;
    const v = node[k];
    if (Array.isArray(v)) {
      for (const c of v) if (isNode(c)) out.push([c, k]);
    } else if (isNode(v)) {
      out.push([v, k]);
    }
  }
  return out;
}

/** The names a node declares for the code inside it, when it opens a scope. */
function scopeNames(node: EsNode): Set<string> | undefined {
  const names = new Set<string>();
  switch (node.type) {
    case 'Program':
      for (const s of node.body as EsNode[]) {
        if (s.type === 'ImportDeclaration') {
          for (const sp of s.specifiers as EsNode[]) names.add(String((sp.local as EsNode).name));
        }
      }
      lexicalNames(node.body as EsNode[], names);
      varNames(node, names);
      return names;
    case 'FunctionDeclaration':
    case 'FunctionExpression':
    case 'ArrowFunctionExpression':
      // Parameters (and their defaults) see the parameters and the function's own name; the
      // body's declarations open a scope of their own around the body only (see localIdentifiers).
      for (const p of node.params as EsNode[]) patternNames(p, names);
      if (node.type === 'FunctionExpression' && node.id)
        names.add(String((node.id as EsNode).name));
      return names;
    case 'ClassExpression':
      if (node.id) names.add(String((node.id as EsNode).name));
      return names;
    case 'BlockStatement':
    case 'StaticBlock':
      lexicalNames(node.body as EsNode[], names);
      return names;
    case 'ForStatement':
    case 'ForInStatement':
    case 'ForOfStatement': {
      const d = (node.type === 'ForStatement' ? node.init : node.left) as EsNode | null;
      if (d?.type === 'VariableDeclaration') lexicalNames([d], names);
      return names;
    }
    case 'CatchClause':
      patternNames(node.param as EsNode | null, names);
      return names;
  }
  return undefined;
}

/**
 * Identifier nodes whose name resolves to a binding the module declares itself (a parameter, a
 * `const top = 12`, an import), so they do not refer to a global of the same name.
 */
export function localIdentifiers(root: EsNode): Set<EsNode> {
  const local = new Set<EsNode>();
  const scopes: Set<string>[] = [];
  // An explicit stack, so a deeply nested expression cannot overflow the call stack.
  type Entry = EsNode | 'pop' | { open: Set<string> };
  const stack: Entry[] = [root];
  /** Push nodes to visit inside a scope of `names`, in source order. */
  const within = (names: Set<string>, nodes: EsNode[]) => {
    stack.push('pop');
    for (let i = nodes.length - 1; i >= 0; i--) stack.push(nodes[i]!);
    stack.push({ open: names });
  };
  while (stack.length) {
    const node = stack.pop()!;
    if (node === 'pop') {
      scopes.pop();
      continue;
    }
    if ('open' in node && !('type' in node)) {
      scopes.push(node.open);
      continue;
    }
    const n = node as EsNode;
    if (n.type === 'Identifier') {
      const name = String(n.name);
      if (scopes.some((s) => s.has(name))) local.add(n);
    }
    if (n.type === 'SwitchStatement') {
      // The discriminant is outside the cases' block scope.
      const names = new Set<string>();
      for (const c of n.cases as EsNode[]) lexicalNames(c.consequent as EsNode[], names);
      within(names, n.cases as EsNode[]);
      stack.push(n.discriminant as EsNode);
      continue;
    }
    if (FUNCTION_TYPES.has(n.type)) {
      const params = scopeNames(n)!;
      const body = n.body as EsNode;
      const bodyNames = new Set<string>();
      if (body.type === 'BlockStatement') {
        lexicalNames(body.body as EsNode[], bodyNames);
        varNames(body, bodyNames);
      }
      stack.push('pop');
      within(bodyNames, [body]);
      const before = [...(n.id ? [n.id as EsNode] : []), ...(n.params as EsNode[])];
      for (let i = before.length - 1; i >= 0; i--) stack.push(before[i]!);
      stack.push({ open: params });
      continue;
    }
    const own = scopeNames(n);
    if (own) {
      stack.push('pop');
      const kids = children(n);
      for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]![0]);
      stack.push({ open: own });
      continue;
    }
    const kids = children(n);
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]![0]);
  }
  return local;
}

/** The names the module declares at its top level: imports, functions, classes and variables. */
export function topLevelNames(root: EsNode): Set<string> {
  return scopeNames(root) ?? new Set();
}

export function locOf(node: EsNode): { line: number; column: number } {
  const loc = node.loc as { start: { line: number; column: number } } | undefined;
  return loc ? { line: loc.start.line, column: loc.start.column + 1 } : { line: 1, column: 1 };
}
