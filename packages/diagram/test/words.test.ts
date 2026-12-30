import { describe, expect, it } from 'vitest';
import { checkWords } from '../src/words.js';

const svg = (inside: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" viewBox="0 0 200 100">${inside}</svg>`;

describe('checkWords', () => {
  it('says which words the edge cuts off, and by how much', () => {
    const lines =
      '<text font-size="12"><tspan x="10" y="90">Lower paddles</tspan>' +
      '<tspan x="10" dy="16">They let water out</tspan></text>';
    expect(checkWords(svg(lines))).toEqual([
      '"They let water out" is cut off at the bottom, by 9 px.',
    ]);
    expect(checkWords(svg('<text x="190" y="50" font-size="12">Harbor</text>'))[0]).toMatch(
      /^"Harbor" is cut off at the right/,
    );
    expect(
      checkWords(svg('<text x="190" y="50" font-size="12" text-anchor="end">Harbor</text>')),
    ).toEqual([]);
  });

  it('counts where the parts around the words are moved to', () => {
    const at = (y: number) =>
      svg(
        `<g transform="translate(10, ${y})"><text y="10" font-size="12">Up &amp; down</text></g>`,
      );
    expect(checkWords(at(20))).toEqual([]);
    expect(checkWords(at(95))).toEqual(['"Up & down" is cut off at the bottom, by 8 px.']);
  });

  it('says which words are on other words', () => {
    const two = (y: number) =>
      svg(
        `<text x="10" y="40" font-size="12">22 m long</text><text x="30" y="${y}" font-size="12">Water out</text>`,
      );
    expect(checkWords(two(44))).toEqual(['"22 m long" and "Water out" overlap.']);
    expect(checkWords(two(56))).toEqual([]);
  });

  it('knows words that are raised, and what a drawing keeps for later', () => {
    const raised =
      '<text x="10" y="50" font-size="12">Harbor <tspan dy="-4" font-size="8">2</tspan> street</text>';
    expect(checkWords(svg(raised))).toEqual([]);
    const pattern = '<defs><pattern id="p"><g><path/></g></pattern></defs>';
    const moved = `<g transform="translate(100, 0)">${pattern}<text x="60" y="50" font-size="12">Harbor street</text></g>`;
    expect(checkWords(svg(moved))[0]).toContain('is cut off at the right');
  });

  it('names no more than a few of many', () => {
    const many = Array.from({ length: 30 }, (_, i) => `<text x="10" y="50">Word ${i}</text>`);
    const notes = checkWords(svg(many.join('')));
    expect(notes).toHaveLength(9);
    expect(notes[8]).toBe('427 more like these.');
  });

  it('leaves out what it cannot measure or what does not show there', () => {
    const turned =
      '<g transform="rotate(-90 5 50)"><text x="5" y="400" font-size="12">Up</text></g>';
    const kept = '<defs><text x="5" y="400">Kept</text></defs><title>A title</title>';
    // The same words under themselves are an outline.
    const outline = '<text x="5" y="50">Name</text><text x="5" y="50">Name</text>';
    expect(checkWords(svg(turned + kept + outline))).toEqual([]);
  });
});
