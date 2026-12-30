import {
  attrName,
  attrString,
  locOf,
  parseModule,
  propKey,
  stringValue,
  walk,
  type EsNode,
} from './ast.js';
import { DATA_LABEL, dataLiteral, findData } from './data.js';

/**
 * Elements whose text is a label. Any other element (or object of data) with a `label` is one too,
 * and its `note`, if any, is a second label with the id `<id>.note`. A strip, which has `parts`, can also have
 * an `end`, with the id `<id>.end`.
 */
export const LABEL_ELEMENTS = new Set(['Label']);

export const ID_PATTERN = /^[A-Za-z][\w.-]*$/;

/** Where a label lives in the source. */
export interface LabelSite {
  /** The fixed id, or undefined when the id is computed or missing. */
  id: string | undefined;
  /** Whether the label has an id at all (fixed or computed). */
  hasId: boolean;
  /** The label's words, or undefined when they are computed. */
  text: string | undefined;
  /** How the words are written: a `label` prop, element children, or a `label` key in an object. */
  kind: 'attr' | 'children' | 'prop';
  /**
   * The source range holding the words, when they can be rewritten in place. `bare` marks a JSX
   * attribute string (`label="…"`), which has no escapes, as opposed to `label={'…'}`.
   */
  range?: { start: number; end: number; node: EsNode; bare?: boolean };
  /** The node to report errors against. */
  node: EsNode;
  line: number;
  column: number;
}

/** A label whose id and words are both written out, so the person can edit it. */
export interface EditableLabel {
  id: string;
  text: string;
  line: number;
}

/** Find every label in a parsed module. */
export function findLabelSites(ast: EsNode): LabelSite[] {
  const sites: LabelSite[] = [];
  walk(ast, (node) => {
    if (node.type === 'JSXElement') {
      const open = node.openingElement as EsNode;
      const name = jsxElementName(open);
      const attrs = (open.attributes as EsNode[]).filter((a) => a.type === 'JSXAttribute');
      const labelAttr = attrs.find((a) => attrName(a) === 'label');
      const hasNote = attrs.some((a) => attrName(a) === 'note');
      if (!LABEL_ELEMENTS.has(name) && !labelAttr && !hasNote) return;
      const idAttr = attrs.find((a) => attrName(a) === 'id');
      const id = idAttr ? attrString(idAttr)?.value : undefined;
      const { line, column } = locOf(open);
      const noteAttr = attrs.find((a) => attrName(a) === 'note');
      if (noteAttr) {
        const n = attrString(noteAttr);
        sites.push({
          id: id === undefined ? undefined : `${id}.note`,
          hasId: !!idAttr,
          text: n?.value,
          kind: 'attr',
          ...(n
            ? { range: { start: n.node.start, end: n.node.end, node: n.node, bare: n.bare } }
            : {}),
          node: noteAttr,
          line,
          column,
        });
      }
      if (!labelAttr && !LABEL_ELEMENTS.has(name)) return;
      if (labelAttr) {
        const s = attrString(labelAttr);
        sites.push({
          id,
          hasId: !!idAttr,
          text: s?.value,
          kind: 'attr',
          ...(s
            ? { range: { start: s.node.start, end: s.node.end, node: s.node, bare: s.bare } }
            : {}),
          node: idAttr ?? open,
          line,
          column,
        });
        return;
      }
      const child = soleTextChild(node);
      sites.push({
        id,
        hasId: !!idAttr,
        text: child?.text,
        kind: 'children',
        ...(child ? { range: child.range } : {}),
        node: idAttr ?? open,
        line,
        column,
      });
    } else if (node.type === 'ObjectExpression') {
      const props = node.properties as EsNode[];
      const labelProp = props.find((p) => propKey(p) === 'label');
      if (!labelProp && !props.some((p) => propKey(p) === 'note')) return;
      const idProp = props.find((p) => propKey(p) === 'id');
      const id = idProp ? stringValue(idProp.value as EsNode) : undefined;
      const isStrip = props.some((p) => propKey(p) === 'parts');
      for (const part of isStrip ? ['note', 'end'] : ['note']) {
        const noteProp = props.find((p) => propKey(p) === part);
        if (!noteProp) continue;
        const nv = noteProp.value as EsNode;
        const nt = stringValue(nv);
        sites.push({
          id: id === undefined ? undefined : `${id}.${part}`,
          hasId: !!idProp,
          text: nt,
          kind: 'prop',
          ...(nt !== undefined ? { range: { start: nv.start, end: nv.end, node: nv } } : {}),
          node: noteProp,
          ...locOf(noteProp),
        });
      }
      if (!labelProp) return;
      const value = labelProp.value as EsNode;
      const text = stringValue(value);
      const { line, column } = locOf(labelProp);
      sites.push({
        id,
        hasId: !!idProp,
        text,
        kind: 'prop',
        ...(text !== undefined
          ? { range: { start: value.start, end: value.end, node: value } }
          : {}),
        node: idProp ?? labelProp,
        line,
        column,
      });
    }
  });
  return sites.sort((a, b) => a.node.start - b.node.start);
}

function jsxElementName(open: EsNode): string {
  const n = open.name as EsNode;
  if (n.type === 'JSXIdentifier') return String(n.name);
  if (n.type === 'JSXMemberExpression') return String((n.property as EsNode).name);
  return '';
}

/** The element's words when it has exactly one text child (or one string expression). */
function soleTextChild(
  el: EsNode,
): { text: string; range: { start: number; end: number; node: EsNode } } | undefined {
  const kids = (el.children as EsNode[]).filter(
    (c) => !(c.type === 'JSXText' && String(c.value).trim() === ''),
  );
  if (kids.length !== 1) return undefined;
  const k = kids[0]!;
  if (k.type === 'JSXText') {
    const raw = String(k.raw ?? k.value);
    const lead = raw.length - raw.trimStart().length;
    const trail = raw.length - raw.trimEnd().length;
    return {
      text: cleanJsxText(String(k.value)),
      range: { start: k.start + lead, end: k.end - trail, node: k },
    };
  }
  if (k.type === 'JSXExpressionContainer') {
    const e = k.expression as EsNode;
    const text = stringValue(e);
    if (text !== undefined) return { text, range: { start: k.start, end: k.end, node: k } };
  }
  return undefined;
}

/** JSX whitespace rules: lines are trimmed, blank lines dropped, the rest joined by a space. */
function cleanJsxText(value: string): string {
  return value
    .split(/\r\n|\n|\r/)
    .map((l, i, all) => {
      let s = l;
      if (i > 0) s = s.trimStart();
      if (i < all.length - 1) s = s.trimEnd();
      return s;
    })
    .filter((l) => l !== '')
    .join(' ');
}

/** Every label the person can edit, in source order. Throws on a module that does not parse. */
export function listLabels(source: string): EditableLabel[] {
  return findLabelSites(parseModule(source))
    .filter((s) => s.id !== undefined && s.text !== undefined && s.range)
    .map((s) => ({ id: s.id!, text: s.text!, line: s.line }));
}

export class LabelError extends Error {
  constructor(
    message: string,
    readonly code: 'not-found' | 'computed' | 'ambiguous' | 'parse' | 'changed',
  ) {
    super(message);
  }
}

/**
 * Write new words for the label with this id back into the module source, or new rows with `DATA_LABEL`. Only
 * these change; the rest of the file stays byte for byte, so Claude's next redraw keeps the person's edit.
 * With `before`, new rows only take the place of those, not of rows that someone else wrote since.
 */
export function setLabel(source: string, id: string, text: string, before?: string): string {
  let ast: EsNode;
  try {
    ast = parseModule(source);
  } catch (e) {
    throw new LabelError(`The module does not parse: ${(e as Error).message}`, 'parse');
  }
  if (id === DATA_LABEL) {
    const data = findData(ast);
    if (data?.text === undefined)
      throw new LabelError('The diagram has no rows that can be changed.', 'not-found');
    if (before !== undefined && before.trim() !== data.text.trim())
      throw new LabelError(
        'Someone changed these numbers in the meantime, so yours were not saved.',
        'changed',
      );
    const { start, end } = data.node;
    return source.slice(0, start) + dataLiteral(text) + source.slice(end);
  }
  const sites = findLabelSites(ast).filter((s) => s.id === id);
  if (sites.length === 0) throw new LabelError(`No label has the id "${id}".`, 'not-found');
  if (sites.length > 1)
    throw new LabelError(`More than one label has the id "${id}".`, 'ambiguous');
  const site = sites[0]!;
  if (!site.range || site.text === undefined) {
    throw new LabelError(
      `The words of label "${id}" are computed in code, so they cannot be edited in place.`,
      'computed',
    );
  }
  const { start, end, node, bare } = site.range;
  const original = source.slice(start, end);
  let replacement: string;
  if (site.kind === 'children') {
    replacement =
      node.type === 'JSXText' && isPlainJsxText(text)
        ? text
        : `{${jsString(text, quoteOf(original))}}`;
  } else if (site.kind === 'attr' && bare) {
    // A JSX attribute string has no escapes, so anything awkward moves into an expression.
    const q = original[0]!;
    replacement = isPlainAttr(text, q) ? `${q}${text}${q}` : `{${jsString(text, '"')}}`;
  } else {
    replacement = jsString(text, quoteOf(original));
  }
  return source.slice(0, start) + replacement + source.slice(end);
}

function isPlainJsxText(text: string): boolean {
  return text !== '' && text === text.trim() && !/[{}<>&\n\r]/.test(text) && !/\s{2,}/.test(text);
}

function isPlainAttr(text: string, quote: string): boolean {
  return !text.includes(quote) && !/[&\n\r\\]/.test(text);
}

function quoteOf(original: string): string {
  const q = original.replace(/^\{/, '')[0];
  return q === "'" || q === '`' ? "'" : '"';
}

/** A JavaScript string literal in the given quote style. */
export function jsString(text: string, quote = '"'): string {
  const body = JSON.stringify(text).slice(1, -1);
  if (quote === "'") return `'${body.replace(/\\"/g, '"').replace(/'/g, "\\'")}'`;
  return `"${body}"`;
}
