/**
 * Clean HTML from other editors. Google Docs, and Word on the web, write bold, italic and struck text as
 * inline styles, and Google Docs wraps all it copies in one `<b style="font-weight: normal">`. Styles are
 * dropped before the editor reads a paste, so without this a pasted page would come in all bold, with
 * its italics gone.
 */
const HEADINGS = 'h1, h2, h3, h4, h5, h6, th';
const BLOCKS = new Set(
  'P DIV UL OL TABLE BLOCKQUOTE PRE HR H1 H2 H3 H4 H5 H6 FIGURE SECTION ARTICLE'.split(' '),
);

export function stylesToTags(html: string): string {
  if (!/style\s*=|\salign\s*=/i.test(html)) return html;
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  tableSides(body);
  // What this editor copied is clean otherwise.
  if (body.querySelector('[data-pm-slice]')) return body.innerHTML;
  wordLists(body);

  for (const el of [...body.querySelectorAll<HTMLElement>('b, strong, i, em')]) {
    const bold = el.matches('b, strong');
    const off = bold ? !isBold(el, true) : el.style.fontStyle === 'normal';
    if (off) el.replaceWith(...el.childNodes);
  }
  for (const el of [...body.querySelectorAll<HTMLElement>('span[style], a[style]')]) {
    const line = el.style.textDecorationLine || el.style.textDecoration;
    // A heading is bold as it is.
    const tags = [
      isBold(el, false) && !el.closest(HEADINGS) && 'strong',
      /italic|oblique/.test(el.style.fontStyle) && 'em',
      line.includes('line-through') && 's',
    ].filter((t) => t !== false);
    if (!tags.length || !el.textContent?.trim()) continue;
    spacesOut(el);
    for (const tag of tags) wrap(el, tag);
  }
  // Between blocks, Google Docs writes an empty line as a break: the page has its own space there.
  for (const br of [...body.querySelectorAll('br')]) {
    const near = [br.previousElementSibling, br.nextElementSibling];
    const words = [...br.parentNode!.childNodes].some(
      (n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim(),
    );
    if (!words && near.some((n) => n && BLOCKS.has(n.tagName))) br.remove();
  }
  return body.innerHTML;
}

/**
 * The side that the words of a cell are on, which spreadsheets give as a style or with `align`, as an
 * attribute that stays when styles are dropped. The first row takes the side that all
 * under it have, since in Markdown a side is of the whole column.
 */
function tableSides(body: HTMLElement): void {
  const sideOf = (cell?: HTMLElement) => {
    const side = cell?.style.textAlign || cell?.getAttribute('align')?.toLowerCase() || '';
    return /^(?:left|center|right)$/.test(side) ? side : '';
  };
  for (const table of body.querySelectorAll('table')) {
    const [first, ...rows] = table.rows;
    for (const [i, cell] of [...(first?.cells ?? [])].entries()) {
      const sides = new Set(rows.map((row) => sideOf(row.cells[i])));
      const side = (sides.size === 1 && [...sides][0]) || sideOf(cell);
      if (side) cell.align = side;
    }
    for (const row of rows) for (const cell of row.cells) cell.align = sideOf(cell);
  }
}

const LIST_LEVEL = /mso-list:\s*l\d+\s+level(\d+)/i;

/**
 * Word on a computer writes a list as paragraphs, each with its level in a style of its own and its
 * bullet or number as text: makes the lists they stand for.
 */
function wordLists(body: HTMLElement): void {
  const levelOf = (el: Element | null) =>
    el?.tagName === 'P' ? Number(LIST_LEVEL.exec(el.getAttribute('style') ?? '')?.[1] ?? 0) : 0;
  const items = [...body.querySelectorAll<HTMLElement>('p')].filter((p) => levelOf(p));
  const done = new Set<Element>();
  for (const first of items) {
    if (done.has(first)) continue;
    /** The lists that are open, the outermost first, with the level of each. */
    const open: { level: number; list: HTMLElement }[] = [];
    let next: Element | null = first;
    while (next && levelOf(next)) {
      const item = next as HTMLElement;
      const level = levelOf(item);
      next = item.nextElementSibling;
      done.add(item);
      const marker = takeMarker(item);
      const number = /^\(?(\d+|[a-z]{1,4})[.)]/i.exec(marker)?.[1];
      while (open.length > 1 && open.at(-1)!.level > level) open.pop();
      let last = open.at(-1);
      const tag = number ? 'OL' : 'UL';
      if (!last || last.level < level || last.list.tagName !== tag) {
        const list = body.ownerDocument.createElement(tag);
        if (number && Number(number) > 1) list.setAttribute('start', number);
        if (last && last.level < level) last.list.lastElementChild!.append(list);
        else {
          // Another kind of list at the same level stands after the one before it.
          if (last) open.pop();
          const outer = open.at(-1);
          if (outer) outer.list.lastElementChild!.append(list);
          else item.before(list);
        }
        last = { level, list };
        open.push(last);
      }
      const li = body.ownerDocument.createElement('li');
      item.removeAttribute('style');
      li.append(item);
      last.list.append(li);
    }
  }
}

/** Takes the bullet or number out of a paragraph of Word's, and gives it. */
function takeMarker(item: HTMLElement): string {
  const own = [...item.querySelectorAll<HTMLElement>('span[style]')].find((span) =>
    /mso-list:\s*ignore/i.test(span.getAttribute('style')!),
  );
  if (own) {
    own.remove();
    return own.textContent.trim();
  }
  const text = edgeText(item, 'firstChild');
  const marker = /^\s*([·•▪§o-]|\(?(?:\d+|[a-z]{1,4})[.)])[\s\u00a0]+/i.exec(text?.data ?? '');
  if (!text || !marker) return '';
  text.data = text.data.slice(marker[0].length);
  return marker[1]!;
}

function isBold(el: HTMLElement, otherwise: boolean): boolean {
  const weight = el.style.fontWeight;
  if (!weight || weight === 'inherit') return otherwise;
  return weight === 'bold' || weight === 'bolder' || Number.parseInt(weight, 10) >= 600;
}

/** Moves the spaces at the ends of `el` out of it: Markdown marks words, not the spaces around them. */
function spacesOut(el: HTMLElement): void {
  const first = edgeText(el, 'firstChild');
  const lead = /^\s+/.exec(first?.data ?? '')?.[0];
  if (first && lead) {
    first.data = first.data.slice(lead.length);
    el.before(lead);
  }
  const last = edgeText(el, 'lastChild');
  const trail = /\s+$/.exec(last?.data ?? '')?.[0];
  if (last && trail) {
    last.data = last.data.slice(0, -trail.length);
    el.after(trail);
  }
}

function edgeText(el: Node, side: 'firstChild' | 'lastChild'): Text | null {
  let node: Node | null = el;
  while (node && !(node instanceof Text)) node = node[side];
  return node;
}

/** Puts what is in `el` inside a new `tag`. */
function wrap(el: HTMLElement, tag: string): void {
  const inner = el.ownerDocument.createElement(tag);
  inner.append(...el.childNodes);
  el.append(inner);
}
