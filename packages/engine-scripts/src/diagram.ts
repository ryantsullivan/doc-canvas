/** Everything about diagrams and charts but running a module: see `draw.ts` for that. */
import { serve } from './host.js';
import {
  DEFAULT_TOKENS,
  chartFromBlock,
  plainChart,
  compile,
  convertMermaid,
  finishSvg,
  firstLabel,
  idFromWords,
  resolveTokens,
  setLabel,
  standalone,
  validate,
  type ChartBlock,
  type Theme,
} from '@doc-canvas/diagram/shared';

serve({
  /** Checks a module and turns it into code to run. */
  compile(source: string) {
    const checked = validate(source);
    if (!checked.ok) return { stage: 'validate', issues: checked.issues };
    try {
      const { code } = compile(source);
      const { data, labels, width } = checked;
      const rows = data === undefined ? null : { csv: data, words: labels.map((l) => l.id) };
      return { code, width, rows };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { stage: 'compile', issues: [{ code: 'compile', message }] };
    }
  },
  /** Checks what a module drew. Nothing that the module did can change what is found here. */
  finish({ svg, width, idPrefix }: { svg: string; width: number; idPrefix?: string }) {
    const drawing = finishSvg(svg, width, idPrefix ? { idPrefix } : {});
    if (!drawing.ok) return drawing;
    const title = firstLabel(drawing);
    return { ...drawing, title, id: idFromWords(title), file: standalone(drawing.svg) };
  },
  convertMermaid,
  setLabel: (asked: { source: string; label: string; text: string; before: string | null }) =>
    setLabel(asked.source, asked.label, asked.text, asked.before ?? undefined),
  chart: ({ block, csv }: { block: ChartBlock; csv: string | null }) =>
    chartFromBlock(block, csv ?? undefined),
  plainChart: ({ block, csv }: { block: ChartBlock; csv: string | null }) =>
    plainChart(block, csv ?? undefined),
  /** A picture on the page of a theme, in its colours and in the font that the engine has. */
  themed({ svg, theme }: { svg: string; theme: Theme }) {
    const colours = DEFAULT_TOKENS[theme];
    const page = `<rect width="100%" height="100%" fill="${colours.page}"/>`;
    return resolveTokens(svg, { ...colours, font: 'Inter', 'font-mono': 'Inter' }).replace(
      /<svg\b[^>]*>/,
      (start) => start + page,
    );
  },
});
