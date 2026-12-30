/** The checks before an export, the exports, and the reviews that come back. */
import type { CommentThread, PMNode, SuggestionMeta } from '@doc-canvas/core';
import {
  check,
  docAnchors,
  exportHtml,
  foldReview,
  parseReview,
  wordFiles,
  type ChartPicture,
  type PartPicture,
  type SuggestionView,
  type WordChart,
} from '@doc-canvas/export';
import { standalone } from '@doc-canvas/diagram/shared';
import { ask, host, serve } from './host.js';

interface Doc {
  doc: PMNode;
  frontmatter: string | null;
  path: string;
  threads: CommentThread[];
  /** The person who exports it, when git has their name. */
  author?: string | null;
}

function readAsset(path: string): Uint8Array | null {
  const file = ask<string | null>('file', path);
  return file === null ? null : host.fromBase64(file);
}

/** A chart as a picture in its own colours, or null for a table of its rows. */
function renderChart(block: unknown): string | null {
  const svg = ask<string | null>('chart', block);
  return svg === null ? null : standalone(svg);
}

/** The numbers and colours of a chart that Word can draw itself, or null for one that stays a picture. */
const wordChart = (block: unknown) => ask<WordChart | null>('plainChart', block);

/** A Mermaid block as a picture in its own colours, or null when it cannot be drawn. */
function renderMermaid(text: string): ChartPicture | null {
  const drawn = ask<ChartPicture | null>('mermaid', text);
  return drawn && { ...drawn, svg: standalone(drawn.svg) };
}

serve({
  check: (doc: Doc & { suggestions: SuggestionMeta[] }) =>
    check({
      ...doc,
      exists: (path) => ask('exists', path),
      anchorsOf(path) {
        const other = ask<PMNode | null>('document', path);
        return other ? docAnchors(other) : undefined;
      },
    }),
  html: (doc: Doc & { suggestions: SuggestionView; exportId: string }) =>
    exportHtml({
      ...doc,
      readAsset,
      renderChart,
      renderMermaid,
      renderPart: (block) => ask('part', block),
    }),
  async word(doc: Doc & { suggestions: 'original' | 'accepted' | 'tracked' }) {
    // Packing them here would take longer than all the rest.
    const files = await wordFiles({
      ...doc,
      readAsset,
      renderChart,
      renderMermaid,
      wordChart,
      rasterize(svg) {
        const picture = ask<string | null>('picture', host.decode(svg));
        return Promise.resolve(picture === null ? null : host.fromBase64(picture));
      },
      renderPart(block) {
        const part = ask<(Omit<PartPicture, 'png'> & { png: string }) | null>('pixels', block);
        return Promise.resolve(part && { ...part, png: host.fromBase64(part.png) });
      },
    });
    return [...files].map(([path, data]) =>
      typeof data === 'string' ? { path, text: data } : { path, base64: host.toBase64(data) },
    );
  },
  review: ({ text, threads, path, applied, doc }: Doc & { text: string; applied: string[] }) => {
    const review = parseReview(text);
    const { reviewer, exportId } = review;
    return { reviewer, exportId, ...foldReview(threads, review, path, { applied, doc }) };
  },
});
