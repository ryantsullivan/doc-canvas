import { describe, expect, it } from 'vitest';
import { Document, Packer, Paragraph, type ParagraphChild } from 'docx';
import { unzipSync, strFromU8 } from 'fflate';
import { mathElement, wordMath } from '../src/word-math.js';

/** The formula as Word's XML, without the font that every letter carries. */
async function word(latex: string): Promise<string> {
  const parts = wordMath(latex, true);
  if (!parts) return 'none';
  const math = mathElement(parts, false) as unknown as ParagraphChild;
  const doc = new Document({ sections: [{ children: [new Paragraph({ children: [math] })] }] });
  const file = unzipSync(new Uint8Array(await Packer.toBuffer(doc)))['word/document.xml']!;
  return /<m:oMath>([^]*)<\/m:oMath>/
    .exec(strFromU8(file))![1]!
    .replace(/<w:rPr>[^]*?<\/w:rPr>/g, '')
    .replace(/ xml:space="preserve"/g, '');
}
/** The same, down to its shape: the names of what stands in what, and the letters. */
const shape = async (latex: string) =>
  (await word(latex))
    .replace(/<m:(rPr|\w+Pr)\/>|<m:(rPr|\w+Pr)>[^]*?<\/m:\2>/g, '')
    .replace(/<m:r><m:t>([^<]*)<\/m:t><\/m:r>/g, '$1')
    .replace(/<m:(\w+)\/>/g, '$1()')
    .replace(/<m:(\w+)>/g, '$1(')
    .replace(/<\/m:\w+>/g, ')');

describe('formulas for Word', () => {
  it.each([
    ['\\frac{a}{b}', 'f(num(a)den(b))'],
    ['x_i^2 + y_1', 'sSubSup(e(x)sub(i)sup(2))+sSub(e(y)sub(1))'],
    ['\\sqrt[3]{x} \\sqrt{y}', 'rad(deg(3)e(x))rad(deg()e(y))'],
    ['\\sum_{i=1}^n x_i + 1', 'nary(sub(i=1)sup(n)e(sSub(e(x)sub(i))))+1'],
    ['\\int_0^1 f(x)\\,dx = 1', 'nary(sub(0)sup(1)e(f(x)\u2009dx))=1'],
    ['\\sin^2 x', 'func(fName(sSup(e(sin)sup(2)))e(x))'],
    ['\\lim_{x\\to 0} y', 'func(fName(limLow(e(lim)lim(x→0)))e(y))'],
    ['\\left( \\frac12 \\right]', 'd(e(f(num(1)den(2))))'],
    ['\\hat{x} \\overline{ab}', 'acc(e(x))bar(e(ab))'],
    ['\\begin{cases}a&b\\\\c&d\\end{cases}', 'd(e(m(mr(e(a)e(b))mr(e(c)e(d)))))'],
    ['a < b \\text{ if so}', 'a&lt;b if so'],
  ])('writes %s', async (latex, expected) => {
    // Any thin space will do.
    expect((await shape(latex)).replace(/[\u2005\u2006\u2009\u200a]|&#x20/g, '\u2009')).toBe(
      expected,
    );
  });

  it('keeps the signs and the looks of letters', async () => {
    expect(await word('\\left\\{ x \\right.')).toContain(
      '<m:begChr m:val="{"/><m:endChr m:val=""/>',
    );
    expect(await word('\\binom{n}{k}')).toContain('<m:type m:val="noBar"/>');
    expect(await word('\\mathbb{R}')).toContain('<m:scr m:val="double-struck"/><m:sty m:val="p"/>');
    expect(await word('\\mathbf{x}')).toContain('<m:sty m:val="b"/>');
    expect(await word('\\vec{v}')).toContain('<m:chr m:val="\u20d7"/>');
    expect(await word('\\prod_{i} x')).toContain('<m:chr m:val="∏"/><m:limLoc m:val="undOvr"/>');
  });

  it('gives nothing for what is no formula', () => {
    expect(wordMath('\\frac{', true)).toBeNull();
    expect(wordMath('', false)).toBeNull();
  });
});
