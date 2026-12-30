/** Heuristics for plain text that is really Markdown, such as a README copied from a terminal. */
const blockSignals = [
  /^#{1,6}\s+\S/m, // headings
  /^\s{0,3}[-*+]\s+\S/m, // bullet lists
  /^\s{0,3}\d{1,3}[.)]\s+\S/m, // ordered lists
  /^\s{0,3}>\s?\S/m, // block quotes
  /^\s{0,3}(```|~~~)/m, // code fences
  /^\s*\|.+\|\s*$/m, // table rows
  /^\s{0,3}([-*_])(\s*\1){2,}\s*$/m, // thematic breaks
];
const inlineSignals = [
  /\*\*[^*\n]+\*\*/, // strong
  /__[^_\n]+__/, // strong
  /\[[^\]\n]+\]\([^)\s]+\)/, // links
  /!\[[^\]\n]*\]\([^)\s]+\)/, // images
  /`[^`\n]+`/, // inline code
  /~~[^~\n]+~~/, // strikethrough
];

/** True when pasting this text as Markdown would give a richer result than plain paragraphs. */
export function looksLikeMarkdown(text: string): boolean {
  if (!text.trim()) return false;
  if (blockSignals.some((r) => r.test(text))) return true;
  return inlineSignals.some((r) => r.test(text));
}
