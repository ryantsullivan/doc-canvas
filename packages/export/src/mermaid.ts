import type { PMNode } from '@doc-canvas/core';
import { settleSuggestions, type SuggestionView } from './settle.js';

/** A Mermaid chart as a picture in its own colours, and the words that say what it is. */
export interface ChartPicture {
  svg: string;
  alt: string;
}

/**
 * The chart in a code block, as it reads in a copy that shows suggestions this way, or null when the
 * block is no Mermaid. Null too where the copy marks changes in it: a picture could not show them.
 */
export function mermaidText(node: PMNode, view: SuggestionView): string | null {
  if (node.type !== 'codeBlock') return null;
  const [language] = String(node.attrs?.language ?? '')
    .trim()
    .split(/\s+/);
  if (language?.toLowerCase() !== 'mermaid') return null;
  let text = '';
  for (const part of settleSuggestions({ ...node, attrs: {} }, view).content ?? []) {
    if (part.marks?.some((m) => m.type === 'suggestionInsert' || m.type === 'suggestionDelete'))
      return null;
    text += part.text ?? '';
  }
  return text.trim() ? text : null;
}

/** Every chart that an export asks a picture of, for a caller that has to draw them first. */
export function mermaidTexts(doc: PMNode, view: SuggestionView): Set<string> {
  const texts = new Set<string>();
  const visit = (node: PMNode) => {
    const text = mermaidText(node, view);
    if (text !== null) texts.add(text);
    node.content?.forEach(visit);
  };
  visit(doc);
  return texts;
}
