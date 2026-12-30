import { XmlAttributeComponent, XmlComponent } from 'docx';
import katex from 'katex';

/*
 * Formulas as Word writes its own, so that they are drawn and can be edited there. KaTeX reads the
 * LaTeX and gives MathML, whose elements map onto Word's one by one.
 */

/** An element of a formula: its name, its attributes and what is in it. */
class Part extends XmlComponent {
  constructor(tag: string, children: (XmlComponent | string)[] = [], attrs?: Attrs) {
    super(tag);
    if (attrs) this.root.push(new PartAttributes(attrs));
    for (const child of children) this.root.push(child);
  }
}
type Attrs = Record<string, string>;
class PartAttributes extends XmlAttributeComponent<Attrs> {
  protected override readonly xmlKeys = {
    'm:val': 'm:val',
    'w:ascii': 'w:ascii',
    'w:hAnsi': 'w:hAnsi',
    'xml:space': 'xml:space',
  };
}
const val = (tag: string, value: string) => new Part(tag, [], { 'm:val': value });

interface Node {
  tag: string;
  attrs: Attrs;
  children: Node[];
  text: string;
}

/**
 * The formula as the content of an `m:oMath`, or null where KaTeX cannot read it. It is wrapped by the
 * caller, since a tracked change goes inside.
 */
export function wordMath(latex: string, display: boolean): XmlComponent[] | null {
  let markup: string;
  try {
    markup = katex.renderToString(latex, {
      output: 'mathml',
      displayMode: display,
      strict: 'ignore',
    });
  } catch {
    return null;
  }
  const math = parse(markup);
  const parts = math ? row([math]) : [];
  return parts.length ? parts : null;
}

/** The formula itself, on a line of its own when `display`. */
export function mathElement(content: XmlComponent[], display: boolean): XmlComponent {
  const math = new Part('m:oMath', content);
  return display ? new Part('m:oMathPara', [math]) : math;
}

/** KaTeX writes well-formed MathML without comments or CDATA, so this reads tags and text only. */
function parse(markup: string): Node | null {
  const top: Node = { tag: '', attrs: {}, children: [], text: '' };
  const open = [top];
  for (const [, close, tag, attrs, empty, text] of markup.matchAll(
    /<(\/?)([a-z]+)((?:\s+[\w:-]+="[^"]*")*)\s*(\/?)>|([^<]+)/gi,
  )) {
    const at = open.at(-1)!;
    if (text !== undefined) at.text += readEntities(text);
    else if (close) {
      if (open.length > 1) open.pop();
    } else {
      const node: Node = { tag: tag!, attrs: {}, children: [], text: '' };
      for (const [, name, value] of attrs!.matchAll(/([\w:-]+)="([^"]*)"/g))
        node.attrs[name!] = readEntities(value!);
      at.children.push(node);
      if (!empty) open.push(node);
    }
  }
  const find = (n: Node): Node | null =>
    n.tag === 'semantics' ? n : n.children.reduce<Node | null>((f, c) => f ?? find(c), null);
  return find(top)?.children[0] ?? null;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#x27': "'" };
const readEntities = (text: string) =>
  text.replace(/&(amp|lt|gt|quot|#x27);/g, (_, name: string) => ENTITIES[name]!);

const GROUPS = new Set(['mrow', 'mstyle', 'mpadded', 'math', 'semantics']);
/** What a group holds, or the one element itself. */
const unwrap = (n: Node): Node[] =>
  GROUPS.has(n.tag) || (n.tag === 'mo' && n.children.length) ? n.children : [n];
/** The one element within any groups around it. */
const core = (n: Node): Node => {
  const inside = unwrap(n).filter((c) => c.text !== APPLY);
  return inside.length === 1 && inside[0] !== n ? core(inside[0]!) : n;
};

/** Says that what is before it is a function of what follows. */
const APPLY = '\u2061';
const BIG = /^[∑∏∐⋃⋂⨁⨂⨀⨄⨆⋁⋀∫∬∭∮∯∰]$/;
const INTEGRAL = /^[∫∬∭∮∯∰]$/;
/** Where what a sum is over ends. */
const ENDS = /^[=<>≤≥≠≈≡∼≅→⇒⇔,;]$/;

const SCRIPTS = new Set(['msub', 'msup', 'msubsup', 'munder', 'mover', 'munderover']);

function row(nodes: Node[]): XmlComponent[] {
  const list = nodes.flatMap((n) => (GROUPS.has(n.tag) && !fence(n) ? flat(n) : [n]));
  const out: XmlComponent[] = [];
  for (let i = 0; i < list.length; i++) {
    const node = list[i]!;
    const base = SCRIPTS.has(node.tag) ? core(node.children[0]!) : node;
    if (base.tag === 'mo' && BIG.test(base.text)) {
      const isIntegral = INTEGRAL.test(base.text);
      let end = i + 1;
      while (end < list.length && !isEnd(list[end]!, isIntegral)) end++;
      out.push(big(node, base.text, isIntegral, list.slice(i + 1, end)));
      i = end - 1;
      continue;
    }
    // A name such as `sin` or `lim`, and what it is of.
    const name = isName(node) ? node : null;
    if (name) {
      let next = i + 1;
      if (list[next]?.text === APPLY) next++;
      while (list[next]?.tag === 'mspace') next++;
      const of = list[next];
      if (of && !isEnd(of, false) && of.tag !== 'mo') {
        out.push(new Part('m:func', [new Part('m:fName', one(name)), new Part('m:e', one(of))]));
        i = next;
        continue;
      }
    }
    out.push(...one(node));
  }
  return out;
}

const flat = (n: Node): Node[] =>
  unwrap(n).flatMap((c) => (GROUPS.has(c.tag) && !fence(c) ? flat(c) : [c]));

function isEnd(n: Node, isIntegral: boolean): boolean {
  const { tag, text } = core(n);
  return tag === 'mo' && (ENDS.test(text) || (!isIntegral && /^[+−±]$/.test(text)));
}

function isName(n: Node): boolean {
  const base = SCRIPTS.has(n.tag) ? core(n.children[0]!) : n;
  return base.tag === 'mi' && [...base.text].length > 1;
}

const NOTATION: Record<string, string[]> = {
  updiagonalstrike: ['m:strikeBLTR'],
  downdiagonalstrike: ['m:strikeTLBR'],
  horizontalstrike: ['m:strikeH'],
};
const SIDES = ['m:hideTop', 'm:hideBot', 'm:hideLeft', 'm:hideRight'];

/** One element of MathML in Word's terms. */
function one(node: Node): XmlComponent[] {
  const { tag, children, attrs } = node;
  const e = (n: Node | undefined, name = 'm:e') => new Part(name, n ? row([n]) : []);
  switch (tag) {
    case 'mi':
    case 'mn':
    case 'mtext':
    case 'ms':
      return run(node);
    case 'mo':
      return children.length ? row(children) : run(node);
    case 'mspace': {
      const em = Number.parseFloat(attrs.width ?? '');
      return em >= 0.9 ? [plain('\u2003')] : em > 0 ? [plain('\u2005')] : [];
    }
    case 'mfrac': {
      const bar = !/^0/.test(attrs.linethickness ?? '');
      return [
        new Part('m:f', [
          ...(bar ? [] : [new Part('m:fPr', [val('m:type', 'noBar')])]),
          e(children[0], 'm:num'),
          e(children[1], 'm:den'),
        ]),
      ];
    }
    case 'msqrt':
      return [
        new Part('m:rad', [
          new Part('m:radPr', [val('m:degHide', '1')]),
          new Part('m:deg'),
          new Part('m:e', row(children)),
        ]),
      ];
    case 'mroot':
      return [new Part('m:rad', [e(children[1], 'm:deg'), e(children[0])])];
    case 'msub':
      return [new Part('m:sSub', [e(children[0]), e(children[1], 'm:sub')])];
    case 'msup':
      return [new Part('m:sSup', [e(children[0]), e(children[1], 'm:sup')])];
    case 'msubsup':
      return [
        new Part('m:sSubSup', [e(children[0]), e(children[1], 'm:sub'), e(children[2], 'm:sup')]),
      ];
    case 'munder':
    case 'mover':
      return [overOrUnder(node)];
    case 'munderover':
      return [
        new Part('m:limUpp', [
          new Part('m:e', [new Part('m:limLow', [e(children[0]), e(children[1], 'm:lim')])]),
          e(children[2], 'm:lim'),
        ]),
      ];
    case 'mtable':
      return [table(node)];
    case 'mphantom':
      return [new Part('m:phant', [new Part('m:phantPr', [val('m:show', '0')]), rowPart(node)])];
    case 'menclose': {
      const marks = (attrs.notation ?? '').split(/\s+/).flatMap((name) => NOTATION[name] ?? []);
      const drawn = marks.length ? [...SIDES, ...marks].map((name) => val(name, '1')) : [];
      return [new Part('m:borderBox', [new Part('m:borderBoxPr', drawn), rowPart(node)])];
    }
    default: {
      const pair = fence(node);
      return pair ? [pair] : row(children);
    }
  }
}

const rowPart = (n: Node) => new Part('m:e', row(n.children));

/** A sum, an integral or the like, with its limits and what it is over. */
function big(node: Node, sign: string, isIntegral: boolean, over: Node[]): XmlComponent {
  const [, first, second] = node.children;
  const hasSub = /^m(sub|under)/.test(node.tag);
  const sub = hasSub ? first : undefined;
  const sup = hasSub ? second : first;
  const beside = isIntegral || node.tag.startsWith('ms');
  return new Part('m:nary', [
    new Part('m:naryPr', [
      val('m:chr', sign),
      val('m:limLoc', beside ? 'subSup' : 'undOvr'),
      val('m:subHide', sub ? '0' : '1'),
      val('m:supHide', sup ? '0' : '1'),
    ]),
    new Part('m:sub', sub ? row([sub]) : []),
    new Part('m:sup', sup ? row([sup]) : []),
    new Part('m:e', row(over)),
  ]);
}

/** Marks over a letter, in the characters that Word draws them with. */
const ACCENTS: Record<string, string> = {
  '^': '\u0302',
  '~': '\u0303',
  '\u02d9': '\u0307',
  '\u00a8': '\u0308',
  '\u02c9': '\u0304',
  '\u00af': '\u0304',
  '\u02d8': '\u0306',
  '\u02c7': '\u030c',
  '\u00b4': '\u0301',
  '\u02ca': '\u0301',
  '`': '\u0300',
  '\u02cb': '\u0300',
  '\u20d7': '\u20d7',
};

function overOrUnder(node: Node): XmlComponent {
  const [base, mark] = node.children as [Node, Node];
  const isOver = node.tag === 'mover';
  const inside = new Part('m:e', row([base]));
  const { tag, text } = core(mark);
  const isMark = tag === 'mo' && mark.attrs.minsize === undefined;
  if (isMark && /^[‾_]$/.test(text))
    return new Part('m:bar', [new Part('m:barPr', [val('m:pos', isOver ? 'top' : 'bot')]), inside]);
  if (isMark && isOver && node.attrs.accent === 'true')
    return new Part('m:acc', [new Part('m:accPr', [val('m:chr', ACCENTS[text] ?? text)]), inside]);
  if (isMark && /^[⏞⏟⏠⏡⎴⎵]$/.test(text))
    return new Part('m:groupChr', [
      new Part('m:groupChrPr', [
        val('m:chr', text),
        val('m:pos', isOver ? 'top' : 'bot'),
        val('m:vertJc', isOver ? 'bot' : 'top'),
      ]),
      inside,
    ]);
  return new Part(isOver ? 'm:limUpp' : 'm:limLow', [inside, new Part('m:lim', row([mark]))]);
}

/** A pair of brackets that grow with what is between them. */
function fence(node: Node): XmlComponent | null {
  if (node.tag !== 'mrow' || node.children.length < 2) return null;
  const [first, last] = [node.children[0]!, node.children.at(-1)!];
  const isFence = (n: Node) => n.tag === 'mo' && n.attrs.fence === 'true' && !n.attrs.minsize;
  if (!isFence(first)) return null;
  const closed = isFence(last) && last !== first;
  const inside = node.children.slice(1, closed ? -1 : undefined);
  return new Part('m:d', [
    new Part('m:dPr', [val('m:begChr', first.text), val('m:endChr', closed ? last.text : '')]),
    new Part('m:e', row(inside)),
  ]);
}

function table(node: Node): XmlComponent {
  const rows = node.children.filter((r) => r.tag === 'mtr');
  const width = Math.max(1, ...rows.map((r) => r.children.length));
  const aligns = (node.attrs.columnalign ?? '').split(/\s+/);
  const columns = Array.from({ length: width }, (_, i) => {
    const align = aligns[Math.min(i, aligns.length - 1)] || 'center';
    return new Part('m:mc', [new Part('m:mcPr', [val('m:count', '1'), val('m:mcJc', align)])]);
  });
  // The columns of an aligned equation stand right against each other.
  const tight = /^0/.test(node.attrs.columnspacing ?? '');
  return new Part('m:m', [
    new Part('m:mPr', [
      val('m:plcHide', '1'),
      ...(tight ? [val('m:cGpRule', '3'), val('m:cGp', '0')] : []),
      new Part('m:mcs', columns),
    ]),
    ...rows.map(
      (r) =>
        new Part(
          'm:mr',
          Array.from({ length: width }, (_, i) => {
            const cell = r.children[i];
            return new Part('m:e', cell ? cellRow(cell) : []);
          }),
        ),
    ),
  ]);
}

/** An aligned line starts with its sign. Some readers of Word files want something to be before that. */
function cellRow(cell: Node): XmlComponent[] {
  const first = cell.children.flatMap((c) => (fence(c) ? [c] : flat(c)))[0];
  const inside = row(cell.children);
  return first?.tag === 'mo' ? [plain('\u200b'), ...inside] : inside;
}

const SCRIPT: Record<string, string> = {
  script: 'script',
  fraktur: 'fraktur',
  'double-struck': 'double-struck',
  'sans-serif': 'sans-serif',
  monospace: 'monospace',
};

/** Letters: a single one is slanted, a name, a number and words are upright, as KaTeX draws them. */
function run({ tag, text, attrs }: Node): XmlComponent[] {
  const words = text.replace(/[\u2061-\u2064]/g, '');
  if (!words) return [];
  if (tag === 'mtext') return [plain(words.replace(/\u00a0/g, ' '))];
  const variant = attrs.mathvariant ?? '';
  const isBold = variant.startsWith('bold');
  const isItalic = variant ? variant.includes('italic') : tag === 'mi' && [...text].length === 1;
  const script = Object.keys(SCRIPT).find((name) => variant.endsWith(name));
  const style = isBold ? (isItalic ? 'bi' : 'b') : isItalic ? '' : 'p';
  // Word slants a letter that says nothing else.
  return [
    letters(words, [
      ...(script ? [val('m:scr', SCRIPT[script]!)] : []),
      ...(style ? [val('m:sty', style)] : []),
    ]),
  ];
}

/** Words as they are, with their spaces. */
const plain = (text: string) => letters(text, [new Part('m:nor')]);

function letters(text: string, look: XmlComponent[]): XmlComponent {
  return new Part('m:r', [
    new Part('m:rPr', look),
    new Part('w:rPr', [
      new Part('w:rFonts', [], { 'w:ascii': 'Cambria Math', 'w:hAnsi': 'Cambria Math' }),
    ]),
    new Part('m:t', [text], { 'xml:space': 'preserve' }),
  ]);
}
