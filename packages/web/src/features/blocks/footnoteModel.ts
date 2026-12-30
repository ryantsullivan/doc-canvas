import type { Node as PMNode } from '@tiptap/pm/model';
import { allOf } from '../../lib/inDoc';

/** Page numbers for footnote labels, in the order their first reference appears. */
export function footnoteNumbers(doc: PMNode): Map<string, number> {
  const numbers = new Map<string, number>();
  for (const { node } of allOf(doc, 'footnoteRef')) {
    const label = String(node.attrs.label);
    if (!numbers.has(label)) numbers.set(label, numbers.size + 1);
  }
  return numbers;
}

/** Every label used by a reference or a note. */
export function footnoteLabels(doc: PMNode): Set<string> {
  const labels = new Set<string>();
  doc.descendants((node) => {
    if (node.type.name === 'footnoteRef' || node.type.name === 'footnoteDef') {
      labels.add(String(node.attrs.label));
    }
  });
  return labels;
}

/** The smallest whole number not yet used as a label. */
export function nextFootnoteLabel(doc: PMNode): string {
  const used = footnoteLabels(doc);
  let n = 1;
  while (used.has(String(n))) n++;
  return String(n);
}

/** Where the note for a label starts, or null. */
export function findFootnoteDef(doc: PMNode, label: string): number | null {
  let found: number | null = null;
  doc.descendants((node, pos) => {
    if (found !== null) return false;
    if (node.type.name === 'footnoteDef' && String(node.attrs.label) === label) {
      found = pos;
      return false;
    }
    return true;
  });
  return found;
}

/** Where the first reference to a label is, or null. */
export function findFootnoteRef(doc: PMNode, label: string): number | null {
  let found: number | null = null;
  doc.descendants((node, pos) => {
    if (found !== null) return false;
    if (node.type.name === 'footnoteRef' && String(node.attrs.label) === label) {
      found = pos;
      return false;
    }
    return true;
  });
  return found;
}
