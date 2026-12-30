import { describe, expect, it } from 'vitest';
import { copyTitle } from '../src/features/workspace/Home';
import { freePath } from '../src/features/workspace/paths';
import { readyForMath, svgOf } from '../src/features/workspace/picture';
import { withTitle } from '../src/features/firstSteps/templates';

const colors = {
  text: '#111',
  muted: '#555',
  border: '#ddd',
  sunken: '#eee',
  accent: '#25a',
  surface: '#fff',
};

describe('the picture of a document', () => {
  it('shows the first blocks as they are written', () => {
    const svg = svgOf(
      '---\nowner: Sam\n---\n\n# Plan & <b>more</b>\n\nText *here* with `a < b`.\n\n- [x] Done\n- [ ] Open\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n```js\nif (a && b) {}\n```\n',
      colors,
    );
    expect(svg).toContain('<h1>Plan &amp; ');
    expect(svg).toContain('<em>here</em>');
    expect(svg).toContain('<code>a &lt; b</code>');
    expect(svg).toContain('data-done=""');
    expect(svg).toContain('<th><p>A</p></th>');
    expect(svg).toContain('if (a &amp;&amp; b) {}');
    expect(svg).not.toContain('owner');
  });
});

it('tells an item without a box from a task, and draws formulas', async () => {
  const markdown = 'Area $\\frac{a}{b}$.\n\n- Plain\n- [ ] Open\n';
  expect(svgOf(markdown, colors)).toContain('<em>\\frac{a}{b}</em>');
  await readyForMath();
  const svg = svgOf(markdown, colors);
  expect(svg).toContain('<mfrac>');
  expect(svg).toContain('<li><p>Plain</p></li>');
  expect(svg.match(/class="t"/g)).toHaveLength(1);
});

describe('the name of a new file', () => {
  it('has a number where its place is taken', () => {
    expect(freePath('Spring fair', 1)).toBe('spring-fair.md');
    expect(freePath('Spring fair', 2)).toBe('spring-fair-2.md');
  });

  it('gives a copy a title that no other has', () => {
    const docs = [{ title: 'Plan' }, { title: 'Plan copy' }];
    expect(copyTitle('Memo', docs)).toBe('Memo copy');
    expect(copyTitle('Plan', docs)).toBe('Plan copy 2');
  });
});

it('a title goes into a template as it was typed', () => {
  const heading = { type: 'heading', content: [{ type: 'text', text: 'ADR: {{ title }}' }] };
  expect(withTitle({ type: 'doc', content: [heading] }, '$& *big* <b>')).toEqual({
    type: 'doc',
    content: [{ type: 'heading', content: [{ type: 'text', text: 'ADR: $& *big* <b>' }] }],
  });
});
