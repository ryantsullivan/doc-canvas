/** What a diagram is called and what is kept of it beside the doc. */
import { resolveTokens } from './tokens.js';

/** The words a diagram opens with: its title, or its first label. */
export function firstLabel(built: { svg: string; labels: { text: string }[] }): string {
  const title = /<title[^>]*>([^<]*)<\/title>/.exec(built.svg)?.[1]?.trim();
  const decode = (t: string) =>
    t.replace(/&(amp|lt|gt|quot|#39);/g, (_, e: string) =>
      e === 'amp' ? '&' : e === 'lt' ? '<' : e === 'gt' ? '>' : e === 'quot' ? '"' : "'",
    );
  return title ? decode(title) : (built.labels[0]?.text ?? '');
}

/** A diagram id from a chart's first words: `Sign-up flow` gives `sign-up-flow`. */
export function idFromWords(words: string): string {
  const slug = words
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .split('-')
    .slice(0, 5)
    .join('-')
    .slice(0, 40)
    .replace(/-+$/, '');
  return slug || 'diagram';
}

/** The SVG file beside the doc: colours resolved to the light theme, so it shows anywhere. */
/** Words with an outline in the color of the page behind them. */
const HALO =
  /<text((?:\s[\w:-]+="[^"]*")*?)\spaint-order="stroke"((?:\s[\w:-]+="[^"]*")*)>([\s\S]*?)<\/text>/g;

export function standalone(svg: string): string {
  const out = resolveTokens(svg, 'light').replace(HALO, (_, before, after, words) => {
    // Some programs, such as word processors, draw the outline over the words. The words come after it.
    const plain = `${before}${after}`.replace(/ stroke(?:-[a-z]+)?="[^"]*"/g, '');
    return `<text aria-hidden="true"${before}${after}>${words}</text><text${plain}>${words}</text>`;
  });
  return out.endsWith('\n') ? out : out + '\n';
}
