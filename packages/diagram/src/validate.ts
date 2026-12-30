import {
  attrName,
  attrString,
  foldString,
  jsxName,
  localIdentifiers,
  topLevelNames,
  locOf,
  parseModule,
  propKey,
  stringValue,
  walk,
  type EsNode,
} from './ast.js';
import { readCsv } from './csv.js';
import { findData } from './data.js';
import { ID_PATTERN, findLabelSites, type EditableLabel } from './labels.js';
import { TOKEN_NAMES, TOKEN_PREFIX } from './tokens.js';
import { SVG_ELEMENTS } from './elements.js';

export type IssueCode =
  | 'parse'
  | 'size'
  | 'import'
  | 'export'
  | 'width'
  | 'network'
  | 'eval'
  | 'global'
  | 'loop'
  | 'element'
  | 'handler'
  | 'colour'
  | 'label-id'
  | 'duplicate-id'
  | 'data';

export interface Issue {
  code: IssueCode;
  message: string;
  line: number;
  column: number;
}

export interface Validation {
  ok: boolean;
  issues: Issue[];
  /** The frame width the module declares (`export const width = 720`). */
  width: number | undefined;
  /** Labels with a fixed id and fixed words, which the person can edit in place. */
  labels: EditableLabel[];
  /** The rows that it draws from, as CSV, which the person can edit too. */
  data?: string;
}

/** The module specifiers a diagram may import. */
export const ALLOWED_IMPORTS = new Set(['react', '@doc-canvas/diagram/kit']);

export const MIN_WIDTH = 240;
export const MAX_WIDTH = 1600;
export const MAX_SOURCE_BYTES = 256 * 1024;

/**
 * The only globals a module may name: plain data and maths. Everything else (the page, the network,
 * timers, reflection, the host) is out of reach, whatever new globals a browser adds.
 */
export const ALLOWED_GLOBALS = new Set([
  'undefined',
  'NaN',
  'Infinity',
  'Math',
  'JSON',
  'Number',
  'String',
  'Boolean',
  'Array',
  'Object',
  'Date',
  'Intl',
  'Map',
  'Set',
  'Symbol',
  'parseInt',
  'parseFloat',
  'isNaN',
  'isFinite',
  'Error',
  'TypeError',
  'RangeError',
]);

const EVAL_GLOBALS = new Set(['eval', 'Function', 'AsyncFunction', 'GeneratorFunction']);
const NETWORK_GLOBALS = new Set([
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'WebTransport',
  'RTCPeerConnection',
  'Request',
  'Image',
  'Audio',
  'importScripts',
]);

/** Property names that climb from a value to its constructor, and so to `Function`. */
const BANNED_MEMBERS = new Set([
  'prepareStackTrace',
  'captureStackTrace',
  'stackTraceLimit',
  'constructor',
  '__proto__',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
  'caller',
  'callee',
]);

export { SVG_ELEMENTS };

/** Attributes (JSX spelling and SVG spelling) and style keys that take a colour. */
export const COLOUR_KEYS = new Set([
  'fill',
  'stroke',
  'color',
  'stopColor',
  'stop-color',
  'floodColor',
  'flood-color',
  'lightingColor',
  'lighting-color',
  'background',
  'backgroundColor',
  'background-color',
  'borderColor',
  'border-color',
  'outlineColor',
  'outline-color',
  'textDecorationColor',
  'text-decoration-color',
  'caretColor',
  'caret-color',
  'columnRuleColor',
  'column-rule-color',
]);

/** Colour values that are not a colour of their own. */
export const NEUTRAL_COLOURS = new Set([
  'none',
  'currentcolor',
  'transparent',
  'inherit',
  'context-fill',
  'context-stroke',
]);

const TOKENS = new Set<string>(TOKEN_NAMES);

const HEX_RE = /(?<![\w&#(])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])/i;
const COLOUR_FN_RE = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|device-cmyk)\s*\(/i;
const NETWORK_RE =
  /(?:[a-z][a-z0-9+.-]*:\/\/|^\/\/|\bjavascript:|\bdata:[a-z]+\/|\bblob:|@import\b)/i;
// Any url( whose target is not `#id`, closed or not, quoted or not: CSS forgives a lot.
const URL_FN_RE = /url\(\s*(?!['"]?#)([^)]*)\)?/gi;
const VAR_RE = /var\(\s*(--[\w-]+)/g;

/** Check a diagram module before it is compiled or shown. Pure: no network, nothing run. */
export function validate(source: string): Validation {
  const issues: Issue[] = [];
  const add = (code: IssueCode, message: string, node?: EsNode) =>
    issues.push({ code, message, ...(node ? locOf(node) : { line: 1, column: 1 }) });

  if (new TextEncoder().encode(source).length > MAX_SOURCE_BYTES) {
    add(
      'size',
      `The module is over ${MAX_SOURCE_BYTES / 1024} KB. Split the data into rows or simplify it.`,
    );
    return { ok: false, issues, width: undefined, labels: [] };
  }

  let ast: EsNode;
  try {
    ast = parseModule(source);
  } catch (e) {
    const err = e as SyntaxError & { loc?: { line: number; column: number } };
    issues.push({
      code: 'parse',
      message: err.message.replace(/\s*\(\d+:\d+\)$/, ''),
      line: err.loc?.line ?? 1,
      column: (err.loc?.column ?? 0) + 1,
    });
    return { ok: false, issues, width: undefined, labels: [] };
  }

  let width: number | undefined;
  let hasDefault = false;

  for (const stmt of ast.body as EsNode[]) {
    if (stmt.type === 'ImportDeclaration') {
      const from = String((stmt.source as EsNode).value);
      if (!ALLOWED_IMPORTS.has(from)) {
        add(
          'import',
          `Import only from ${[...ALLOWED_IMPORTS].map((s) => `"${s}"`).join(' or ')}, not "${from}".`,
          stmt,
        );
      }
    } else if (stmt.type === 'ExportAllDeclaration') {
      add('import', 'Re-exports are not allowed in a diagram module.', stmt);
    } else if (stmt.type === 'ExportNamedDeclaration') {
      if (stmt.source) add('import', 'Re-exports are not allowed in a diagram module.', stmt);
      const decl = stmt.declaration as EsNode | null;
      if (decl?.type === 'VariableDeclaration') {
        for (const d of decl.declarations as EsNode[]) {
          const id = d.id as EsNode;
          if (id.type === 'Identifier' && id.name === 'width') {
            const init = d.init as EsNode | null;
            if (
              decl.kind !== 'const' ||
              init?.type !== 'Literal' ||
              typeof init.value !== 'number'
            ) {
              add('width', 'Declare the frame width as a number: `export const width = 720;`.', d);
            } else {
              width = init.value;
            }
          }
        }
      }
    } else if (stmt.type === 'ExportDefaultDeclaration') {
      hasDefault = true;
      const decl = stmt.declaration as EsNode;
      if (
        ![
          'FunctionDeclaration',
          'ArrowFunctionExpression',
          'FunctionExpression',
          'Identifier',
        ].includes(decl.type)
      ) {
        add('export', 'The default export must be the diagram component (a function).', stmt);
      }
    }
  }
  if (!hasDefault) add('export', 'Export the diagram component as the default export.');
  if (width === undefined) {
    if (!issues.some((i) => i.code === 'width')) {
      add('width', 'Declare a fixed frame width: `export const width = 720;`.');
    }
  } else if (!Number.isInteger(width) || width < MIN_WIDTH || width > MAX_WIDTH) {
    add(
      'width',
      `The frame width must be a whole number from ${MIN_WIDTH} to ${MAX_WIDTH}; it is ${width}.`,
    );
  }

  const data = findData(ast);
  if (data && data.text === undefined)
    add('data', 'Write the rows of `data` out as CSV, with nothing computed in them.', data.node);
  else if (data && !readCsv(data.text!).rows.length)
    add('data', '`data` needs a line of column names and at least one row under it.', data.node);

  const locals = localIdentifiers(ast);
  const boundNames = topLevelNames(ast);
  walk(ast, (node, parent) => {
    if (parent) PARENTS.set(node, parent);
  });
  walk(ast, (node, parent, key) => {
    switch (node.type) {
      case 'ImportExpression':
        add('network', 'Dynamic import() is not allowed.', node);
        break;
      case 'MetaProperty':
        add(
          'global',
          `${String((node.meta as EsNode).name)}.${String((node.property as EsNode).name)} is not allowed.`,
          node,
        );
        break;
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        if (node.async || node.generator)
          add(
            'loop',
            'A diagram draws in one pass: async functions and generators are not allowed.',
            node,
          );
        break;
      case 'AwaitExpression':
      case 'YieldExpression':
        add('loop', 'A diagram draws in one pass: await and yield are not allowed.', node);
        break;
      case 'WhileStatement':
      case 'DoWhileStatement':
        add(
          'loop',
          'Use a bounded `for` loop or `.map()` instead of `while`, so a drawing always finishes.',
          node,
        );
        break;
      case 'ForStatement': {
        const test = node.test as EsNode | null;
        if (!test || (test.type === 'Literal' && test.value))
          add('loop', 'A `for` loop needs a condition, so a drawing always finishes.', node);
        break;
      }
      case 'Identifier': {
        const name = String(node.name);
        if (!isReference(node, parent, key) || locals.has(node) || ALLOWED_GLOBALS.has(name)) break;
        if (EVAL_GLOBALS.has(name))
          add('eval', `${name} is not allowed: a diagram cannot run code from a string.`, node);
        else if (NETWORK_GLOBALS.has(name))
          add('network', `${name} is not allowed: a diagram cannot reach the network.`, node);
        else
          add(
            'global',
            `${name} is not available in a diagram module. A module may use its imports and ${[...ALLOWED_GLOBALS].join(', ')}.`,
            node,
          );
        break;
      }
      case 'MemberExpression': {
        const p = node.property as EsNode;
        const name = node.computed
          ? foldString(p)
          : p.type === 'Identifier'
            ? String(p.name)
            : undefined;
        if (name !== undefined && BANNED_MEMBERS.has(name)) {
          add('eval', `.${name} is not allowed in a diagram module.`, p);
        } else if (name === 'dangerouslySetInnerHTML') {
          add('element', 'dangerouslySetInnerHTML is not allowed; write the SVG as JSX.', p);
        }
        break;
      }
      case 'Literal':
        if (typeof node.value === 'string') {
          checkString(node.value, node, parent, key);
          checkMemberName(node, parent, key);
        }
        break;
      case 'TemplateLiteral':
        // The words of a template belong to whatever holds it: `label={`PR #12`}` is prose.
        for (const q of node.quasis as EsNode[]) {
          checkString(String((q.value as { cooked: string }).cooked ?? ''), q, parent, key);
        }
        checkMemberName(node, parent, key);
        break;
      case 'BinaryExpression':
        if (!(parent?.type === 'BinaryExpression' && parent.operator === '+'))
          checkMemberName(node, parent, key);
        break;
      case 'JSXText':
        checkString(String(node.value), node, parent, key, true);
        break;
      case 'JSXOpeningElement':
        checkElement(node);
        break;
      case 'Property': {
        const k = propKey(node);
        if (parent?.type === 'ObjectPattern') {
          // `const { constructor: F } = Box` climbs to Function just like `Box.constructor`.
          const name = node.computed ? foldString(node.key as EsNode) : k;
          if (name !== undefined && BANNED_MEMBERS.has(name))
            add('eval', `.${name} is not allowed in a diagram module.`, node.key as EsNode);
        } else {
          const name = node.computed ? foldString(node.key as EsNode) : k;
          if (name === 'dangerouslySetInnerHTML') {
            add('element', 'dangerouslySetInnerHTML is not allowed; write the SVG as JSX.', node);
          } else if (name !== undefined && /^on[A-Z]/.test(name)) {
            add(
              'handler',
              `${name} is not allowed: a diagram is a picture, and the page handles clicks.`,
              node,
            );
          }
          if (k && COLOUR_KEYS.has(k)) checkColourValue(node.value as EsNode, k);
        }
        break;
      }
    }
  });

  /**
   * A string that spells a banned property (`Reflect.get(Box, 'constructor')`,
   * `'constr' + 'uctor'`) is refused too, unless it is someone's words or a member key already
   * checked above. Strings computed at run time are the runner's job: it blocks code generation.
   */
  function checkMemberName(node: EsNode, parent: EsNode | null, key: string): void {
    const value = foldString(node);
    if (value === undefined || !BANNED_MEMBERS.has(value)) return;
    if (parent?.type === 'MemberExpression' && key === 'property') return;
    if (parent?.type === 'Property' && key === 'key') return;
    if (parent?.type === 'JSXAttribute' || isProse(parent, key)) return;
    add('eval', `"${value}" is not allowed in a diagram module.`, node);
  }

  function isReference(node: EsNode, parent: EsNode | null, key: string): boolean {
    if (!parent) return true;
    if (parent.type === 'MemberExpression' && key === 'property' && !parent.computed) return false;
    if (parent.type === 'Property' && key === 'key' && !parent.computed && !parent.shorthand)
      return false;
    if (
      (parent.type === 'MethodDefinition' || parent.type === 'PropertyDefinition') &&
      key === 'key' &&
      !parent.computed
    )
      return false;
    if (
      parent.type === 'LabeledStatement' ||
      parent.type === 'BreakStatement' ||
      parent.type === 'ContinueStatement'
    )
      return false;
    if (parent.type === 'ImportSpecifier' && key === 'imported') return false;
    if (parent.type === 'ExportSpecifier' && key === 'exported') return false;
    return true;
  }

  function checkString(
    value: string,
    node: EsNode,
    parent: EsNode | null,
    key: string,
    prose = false,
  ): void {
    // Words people read (labels, titles, notes) may mention a link; only values that load are checked.
    if (prose || isProse(parent, key)) return;
    // So may the rows. What the picture makes of them is checked when it is drawn.
    if (data && node.start >= data.node.start && node.end <= data.node.end) return;
    if (NETWORK_RE.test(value)) {
      add(
        'network',
        `"${clip(value)}" points outside the diagram; a module cannot load anything.`,
        node,
      );
    }
    for (const m of value.matchAll(URL_FN_RE)) {
      add('network', `url(${clip(m[1]!)}) loads a resource; only url(#id) is allowed.`, node);
    }
    if (value.includes('\\') && key !== 'key') {
      add(
        'network',
        'A backslash outside words can hide a CSS escape such as u\\72l(; write it plainly.',
        node,
      );
    }
    // An attribute value that refers to an element by id is not a colour.
    const inHref =
      parent?.type === 'JSXAttribute' && /^(?:href|xlink:href|xlinkHref)$/.test(attrName(parent));
    if (!inHref && key !== 'key') checkColourText(value, node);
    for (const m of value.matchAll(VAR_RE)) {
      const v = m[1]!;
      if (v.startsWith(TOKEN_PREFIX) && !TOKENS.has(v.slice(TOKEN_PREFIX.length))) {
        add(
          'colour',
          `${v} is not a diagram token. Use one of: ${TOKEN_NAMES.map((t) => TOKEN_PREFIX + t).join(', ')}.`,
          node,
        );
      }
    }
  }

  /**
   * A string that is a colour and nothing else ('#fff', 'rgb(0 0 0)') is refused wherever it sits.
   * Words that merely contain one ('PR #128', 'Vision lab (Paris)') are data; a colour built some
   * other way is caught when the rendered SVG is checked.
   */
  function checkColourText(value: string, node: EsNode): void {
    const v = value.trim();
    if (!(/^#[0-9a-f]+$/i.test(v) || /^[a-z-]+\s*\([^()]*(?:\([^()]*\)[^()]*)*\)$/i.test(v)))
      return;
    const hex = HEX_RE.exec(v);
    if (hex)
      add(
        'colour',
        `${hex[0]} is a hard-coded colour; use a token such as var(--dc-diagram-ink).`,
        node,
      );
    const fn = COLOUR_FN_RE.exec(v);
    if (fn && /^[a-z-]+\s*\(/i.test(v) && v.toLowerCase().startsWith(fn[0].toLowerCase()))
      add(
        'colour',
        `${fn[0].replace(/\s*\($/, '')}() is a hard-coded colour; use a diagram token.`,
        node,
      );
  }

  function checkColourValue(value: EsNode | null | undefined, key: string): void {
    const s = stringValue(value ?? undefined);
    if (s === undefined || !value) return;
    if (!isAllowedColour(s)) {
      add(
        'colour',
        `${key}="${clip(s)}" is not a diagram token; use var(--dc-diagram-…), none or currentColor.`,
        value,
      );
    }
  }

  function checkElement(open: EsNode): void {
    const name = jsxName(open.name as EsNode);
    const root = name.split(/[.:]/)[0]!;
    if (name === 'text' || name === 'tspan' || name === 'textPath') {
      add(
        'element',
        `Write words with <Label id="…"> rather than <${name}>, so the person can edit them in place.`,
        open,
      );
    } else if (/^[a-z]/.test(name) && !SVG_ELEMENTS.has(name)) {
      add('element', `<${name}> is not allowed in a diagram; draw with SVG shapes and text.`, open);
    } else if (/^[A-Z_$]/.test(root) || name.includes('.')) {
      // A component is called with the element's props, so its name must be the module's own
      // (declared or imported), never a global such as <Reflect.ownKeys />.
      if (!boundNames.has(root)) {
        add(
          'global',
          `<${name}> is not defined in the module; import it from the kit or declare it at the top of the module.`,
          open,
        );
      }
    }
    for (const a of open.attributes as EsNode[]) {
      if (a.type !== 'JSXAttribute') continue;
      const an = attrName(a);
      if (an === 'dangerouslySetInnerHTML') {
        add('element', 'dangerouslySetInnerHTML is not allowed; write the SVG as JSX.', a);
      } else if (/^on[A-Z]/.test(an) || /^on[a-z]+$/.test(an)) {
        add(
          'handler',
          `${an} is not allowed: a diagram is a picture, and the page handles clicks.`,
          a,
        );
      } else if (/^(?:href|xlink:href|xlinkHref)$/.test(an)) {
        const s = attrString(a);
        if (!s || !s.value.startsWith('#'))
          add('network', `${an} may only point at an element in the diagram ("#id").`, a);
      } else if (COLOUR_KEYS.has(an)) {
        const s = attrString(a);
        if (s && !isAllowedColour(s.value)) {
          add(
            'colour',
            `${an}="${clip(s.value)}" is not a diagram token; use var(--dc-diagram-…), none or currentColor.`,
            a,
          );
        }
      }
    }
  }

  // Labels: every label has a fixed id that names it alone.
  const sites = findLabelSites(ast);
  for (const s of sites) {
    if (!s.hasId) {
      add('label-id', 'Every label needs a fixed id, such as id="watcher".', s.node);
    } else if (s.id === undefined) {
      // A computed id (rows.map(r => <Label id={r.id} …/>)) is checked for uniqueness after render.
    } else if (!ID_PATTERN.test(s.id)) {
      add(
        'label-id',
        `"${s.id}" is not a usable id: start with a letter, then letters, digits, ".", "-" or "_".`,
        s.node,
      );
    }
  }
  const seen = new Map<string, EsNode>();
  const checkId = (id: string, node: EsNode) => {
    if (seen.has(id)) add('duplicate-id', `The id "${id}" is used more than once.`, node);
    else seen.set(id, node);
  };
  walk(ast, (node) => {
    if (node.type === 'JSXOpeningElement') {
      const attrs = node.attributes as EsNode[];
      const idAttr = attrs.find((a) => attrName(a) === 'id');
      const s = idAttr ? attrString(idAttr) : undefined;
      if (!s) return;
      checkId(s.value, idAttr!);
      // A note is a label of its own, `<id>.note`; it must not collide with another label.
      const noteAttr = attrs.find((a) => attrName(a) === 'note');
      if (noteAttr) checkId(`${s.value}.note`, noteAttr);
    } else if (node.type === 'ObjectExpression') {
      const props = node.properties as EsNode[];
      if (!props.some((p) => propKey(p) === 'label' || propKey(p) === 'note')) return;
      const idProp = props.find((p) => propKey(p) === 'id');
      const id = idProp ? stringValue(idProp.value as EsNode) : undefined;
      if (id === undefined) return;
      checkId(id, idProp!);
      const noteProp = props.find((p) => propKey(p) === 'note');
      if (noteProp) checkId(`${id}.note`, noteProp);
    }
  });

  const labels = sites
    .filter((s) => s.id !== undefined && s.text !== undefined && s.range)
    .map((s) => ({ id: s.id!, text: s.text!, line: s.line }));

  issues.sort((a, b) => a.line - b.line || a.column - b.column);
  return {
    ok: issues.length === 0,
    issues,
    width,
    labels,
    ...(data?.text === undefined ? {} : { data: data.text }),
  };
}

const PROSE_ATTRS = new Set(['label', 'title', 'note', 'caption', 'aria-label', 'alt', 'children']);
const PROSE_KEYS = new Set(['label', 'title', 'note', 'caption', 'name', 'text', 'description']);

/** Words for people (labels, titles, text children) are not checked for colour syntax. */
const PARENTS = new WeakMap<EsNode, EsNode>();

function isProse(parent: EsNode | null, key: string): boolean {
  if (!parent) return false;
  if (parent.type === 'JSXAttribute') return PROSE_ATTRS.has(attrName(parent));
  if (parent.type === 'Property' && key === 'value') return PROSE_KEYS.has(propKey(parent) ?? '');
  // `{'…'}` as an element's child is words; `attr={'…'}` is prose only for a prose attribute.
  if (parent.type === 'JSXExpressionContainer') {
    const holder = PARENTS.get(parent);
    if (holder?.type === 'JSXAttribute') return PROSE_ATTRS.has(attrName(holder));
    return true;
  }
  return false;
}

/** True for a colour value a diagram may use: a diagram token, a neutral keyword, or url(#id). */
export function isAllowedColour(value: string): boolean {
  const v = value.trim();
  if (NEUTRAL_COLOURS.has(v.toLowerCase())) return true;
  if (/^url\(\s*['"]?#[\w.-]+['"]?\s*\)$/.test(v)) return true;
  const m = /^var\(\s*(--[\w-]+)\s*\)$/.exec(v);
  return !!m && m[1]!.startsWith(TOKEN_PREFIX) && TOKENS.has(m[1]!.slice(TOKEN_PREFIX.length));
}

function clip(s: string): string {
  return s.length > 48 ? `${s.slice(0, 45)}…` : s;
}
