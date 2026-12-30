import {
  AlignmentType,
  Bookmark,
  BorderStyle,
  CommentRangeEnd,
  CommentRangeStart,
  CommentReference,
  DeletedTextRun,
  Document,
  ExternalHyperlink,
  FootnoteReferenceRun,
  HeadingLevel,
  ImageRun,
  ImportedXmlComponent,
  LineRuleType,
  InsertedTextRun,
  InternalHyperlink,
  LevelFormat,
  Packer,
  Paragraph,
  Run,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  XmlAttributeComponent,
  XmlComponent,
  type ICommentOptions,
  type ILevelsOptions,
  type IParagraphOptions,
  type IRunOptions,
  type ParagraphChild,
} from 'docx';
import {
  AI,
  isRightToLeft,
  commentedBlock,
  findThread,
  indexText,
  plainText,
  type Author,
  type CommentThread,
  type PMMark,
  type PMNode,
} from '@doc-canvas/core';
import { mermaidText, type ChartPicture } from './mermaid.js';
import { mathElement, wordMath } from './word-math.js';
import { zipSync, strToU8 } from 'fflate';
import { addCharts, canWordDraw, chartDrawing, type WordChart } from './word-chart.js';
import { chartRows } from './csv.js';
import { INLINE_LEAVES, leftOut, wholeBlockHidden } from './nodes.js';
import { imageInfo, type ImageInfo } from './image-size.js';
import {
  countHeadings,
  decodeEscapes,
  docRefDefs,
  docTitle,
  headingSlugs,
  isExternal,
  isTextBlock,
  markOf,
  normalizeLabel,
  partOf,
  scanRefDefs,
  resolveRepoPath,
  walk,
} from './walk.js';
import { htmlHeadings, htmlTokens, tagName, tokenizeHtml } from './sanitize.js';

export interface DocxInput {
  doc: PMNode;
  frontmatter?: string | null;
  /** The doc's POSIX path relative to the repo root; images resolve against its folder. */
  path: string;
  /** Open threads become Word comments with their replies; resolved threads are left out. */
  threads?: CommentThread[];
  /**
   * `original` (default): the text before any suggestion, as in the file on disk. `accepted`: as if every
   * suggestion were accepted. `tracked`: suggestions as Word tracked changes, to accept or reject in Word.
   */
  suggestions?: 'original' | 'accepted' | 'tracked';
  /** Bytes of a repo-relative file, or null when it cannot be read. */
  readAsset?: (repoPath: string) => Uint8Array | null;
  /** A chart block as SVG, or null: then its rows are a table. Needs `rasterize`. */
  renderChart?: (attrs: Record<string, unknown>) => string | null;
  /** A chart block as one that Word draws itself, or null for one that it cannot, which stays a picture. */
  wordChart?: (attrs: Record<string, unknown>) => WordChart | null;
  /** Draws a Mermaid block; without a picture its code shows. Needs `rasterize`. */
  renderMermaid?: (text: string) => ChartPicture | null;
  /** SVG to PNG, for diagrams and SVG images; without it they show as their alt text. */
  rasterize?: (svg: Uint8Array) => Promise<Uint8Array | null>;
  /** Draws a part of another canvas's file, for an embed with a `kind`. Null when it cannot be. */
  renderPart?: (attrs: Record<string, unknown>) => Promise<PartPicture | null>;
  title?: string;
  /** The person whose copy it is: the author in Word. */
  author?: string | null;
}

/** A part of another canvas's file as pixels, with the size that it has in the doc. */
export interface PartPicture {
  png: Uint8Array;
  width: number;
  height: number;
  title: string;
}

/** Content width of an A4 page with 1 inch margins, in pixels at 96 to the inch. */
const MAX_IMAGE_WIDTH = 600;
/** Content height of that page, in pixels: a taller image would not fit on one page. */
const MAX_IMAGE_HEIGHT = 930;
/** Text width of that page in twips. */
const PAGE_WIDTH_TW = 9026;
/** Twips to a pixel at 96 to the inch. */
const TWIPS_PER_PX = 15;
/** The narrowest an image is drawn, however deep the container it sits in. */
const MIN_IMAGE_WIDTH = 48;
/** A table cell's left and right margins together, in pixels. */
const CELL_MARGINS_PX = Math.ceil(200 / TWIPS_PER_PX);
const MONO = 'Consolas';
const MATH = 'Cambria Math';
const QUIET = '6B6B6B';
const CODE_FILL = 'F3F3F1';
const EMU_PER_PX = 9525;

/**
 * How Word turns a picture upright for each EXIF orientation: the flip comes first, then the
 * clockwise rotation, as DrawingML applies them.
 */
const ORIENTATION: Record<
  number,
  { rotation?: number; flip?: { horizontal?: boolean; vertical?: boolean } }
> = {
  2: { flip: { horizontal: true } },
  3: { rotation: 180 },
  4: { flip: { vertical: true } },
  5: { rotation: 270, flip: { horizontal: true } },
  6: { rotation: 90 },
  7: { rotation: 90, flip: { horizontal: true } },
  8: { rotation: 270 },
};

const CALLOUT: Record<string, { label: string; color: string; fill: string }> = {
  note: { label: 'Note', color: '3B6FD8', fill: 'EEF3FC' },
  tip: { label: 'Tip', color: '2F8A4F', fill: 'EDF7F0' },
  important: { label: 'Important', color: '7A4CC4', fill: 'F3EEFB' },
  warning: { label: 'Warning', color: 'B7791F', fill: 'FCF5E8' },
  caution: { label: 'Caution', color: 'C2413A', fill: 'FCEEEE' },
};
const HEADINGS = [
  HeadingLevel.HEADING_1,
  HeadingLevel.HEADING_2,
  HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4,
  HeadingLevel.HEADING_5,
  HeadingLevel.HEADING_6,
] as const;

type Block = Paragraph | Table;

/** How far the number of a list's item stands out from its words, in twentieths of a point. */
const HANGING = 360;

/** Paragraph properties a container (quote, callout, list item) passes to what it holds. */
interface Ctx {
  indent: number;
  /** The bar beside a quote or a callout, and the indent of what it stands beside. */
  border?: { color: string; at: number };
  fill?: string;
  /** The list paragraph numbering for the next paragraph only. */
  numbering?: { reference: string; level: number; instance: number };
  align?: (typeof AlignmentType)[keyof typeof AlignmentType];
  /** Less space after each paragraph, as in a list. */
  tight?: boolean;
  /** The words run from right to left. */
  rtl?: boolean;
  /** Run formatting for every paragraph inside, such as bold in a header cell. */
  run?: IRunOptions;
}

interface Marker {
  pos: number;
  end: boolean;
  id: number;
  /** A range of no characters (an anchor that was not found): its start must still come first. */
  empty: boolean;
}

/** Writes a doc as a Word document: headings, lists, tables, code, images, footnotes and comments. */
export async function exportDocx(raw: DocxInput): Promise<Uint8Array> {
  const files = [...(await wordFiles(raw))];
  return zipSync(
    Object.fromEntries(
      files.map(([path, data]) => [path, typeof data === 'string' ? strToU8(data) : data]),
    ),
  );
}

const { compiler } = Packer as unknown as {
  compiler: { compile(document: Document): Map<string, string | Uint8Array> };
};

/** The files in a Word document, by their paths, before they are packed into one. */
export async function wordFiles(raw: DocxInput): Promise<Map<string, string | Uint8Array>> {
  // Characters XML cannot hold leave Word unable to open the file. Each is swapped for one of the
  // same length, so positions and comment anchors still line up.
  const safe = xmlSafeDeep(raw);
  const input = { ...safe, doc: cleanNode(safe.doc) ?? { type: 'doc', content: [] } };
  const w = new DocxWriter(input);
  const body = await w.blocks(input.doc.content ?? [], 0, { indent: 0 });
  // Markers no block took (a range ending after the last text) still need their place.
  pushAll(body, w.rest());
  w.finishNotes();
  const document = new Document({
    title: input.title ?? docTitle(input.doc, input.frontmatter, input.path),
    // Left out when there is no name: the package would write "Un-named" by itself.
    creator: input.author ?? '',
    lastModifiedBy: input.author ?? '',
    styles: {
      default: {
        document: {
          run: { font: 'Calibri', size: 22 },
          // `auto` makes the line grow with a picture in it. Without it some readers cut the picture.
          paragraph: { spacing: { after: 120, line: 276, lineRule: LineRuleType.AUTO } },
        },
        ...Object.fromEntries(
          [1, 2, 3, 4, 5, 6].map((n) => [
            `heading${n}`,
            {
              // As dark as the text, and not the blue that Word gives headings by itself.
              run: { color: '1F1F1F', bold: true, size: [40, 32, 28, 24, 22, 22][n - 1] },
              paragraph: { spacing: { before: n <= 2 ? 360 : 240, after: 80 }, keepNext: true },
            },
          ]),
        ),
      },
    },
    numbering: { config: w.numberingConfig() },
    footnotes: w.footnotes,
    comments: { children: w.comments },
    // What a reviewer changes comes back as suggestions, so Word tracks it from the start.
    features: { trackRevisions: true },
    sections: [{ children: body }],
  });
  return addCharts(compiler.compile(document), w.charts);
}

class DocxWriter {
  readonly footnotes: Record<string, { children: Paragraph[] }> = {};
  readonly comments: ICommentOptions[] = [];
  /** The charts that Word draws, in the order that they are in the document. */
  readonly charts: WordChart[] = [];
  private readonly noteIds = new Map<string, number>();
  /** Footnotes already referenced once. */
  private readonly cited = new Set<number>();
  /** The one marker of each note that becomes Word's footnote reference. */
  private readonly realRefs = new Set<PMNode>();
  /** True while a footnote's own text is written: references there are plain numbers. */
  private inNote = false;
  /** Where comment markers flushed into a table go too, for footnotes that turn it into lines. */
  private readonly captures: ParagraphChild[][] = [];
  /** Bookmarks of headings (and markers with no row to go in) from table rows left out, for after the table. */
  private afterTable: ParagraphChild[] = [];
  private readonly noteDefs = new Map<string, PMNode>();
  private readonly markers: Marker[] = [];
  private nextMarker = 0;
  private readonly bookmarks = new Map<string, string>();
  private readonly slugs: string[];
  private headingIndex = 0;
  /** Ordered list numberings in use, by level and start, as `level:start`. */
  private readonly orderedStarts = new Set<string>();
  /** Width in pixels of the container being written: the page, or a table cell's share of it. */
  private availPx = MAX_IMAGE_WIDTH;
  /** Left indent in twips of the block being written, for images inside its text. */
  private indentTw = 0;
  private listInstance = 0;
  private revisionId = 1;
  /** The suggestion of the block being written, for `tracked` mode: its text is a tracked change. */
  private blockChange: PMMark | undefined;
  /** Repo files read so far, pictures among them with their size, and SVGs made PNG, by path. */
  private readonly files = new Map<string, Uint8Array | null>();
  private readonly pictures = new Map<string, { data: Uint8Array; info: ImageInfo } | null>();
  private readonly rasters = new Map<string, Promise<Uint8Array | null>>();
  /** {@link blockHidden} for each suggestion mode asked about, each keeping its answers. */
  private readonly hiddenTests = new Map<string, (node: PMNode) => boolean>();
  /** The text of each table built, row by row, for footnotes, which cannot hold a table. */
  private readonly tableRows = new WeakMap<Table, Paragraph[]>();

  /** Link reference definitions (`[label]: url`), by normalized label; the first one wins. */
  private readonly refs: Map<string, { url: string; title: string | null }>;

  constructor(private readonly input: DocxInput) {
    // Slugs of the doc as this mode shows it, so `#section` links land on the heading the reader
    // sees. Tracked mode shows both sides; its slugs follow the accepted text, the doc as it will
    // read once the changes are taken.
    const view = this.mode === 'tracked' ? 'accepted' : this.mode;
    const shown = headingSlugs(input.doc, {
      hiddenBlock: (n) => this.blockHidden(n, view),
      hiddenText: (n) => this.hidden(n.marks, view),
    });
    shown.forEach((slug, i) => {
      if (slug && !this.bookmarks.has(slug)) this.bookmarks.set(slug, `_h${i + 1}`);
    });
    // A heading left out keeps its slug from the whole doc where no heading shown has it, so a
    // link to it still lands where the section was. The whole doc's slugs are only read for that.
    let whole: string[] | undefined;
    this.slugs = shown.map((slug, i) => {
      if (slug) return slug;
      whole ??= headingSlugs(input.doc);
      const fallback = whole[i] ?? '';
      if (!fallback || this.bookmarks.has(fallback)) return slug;
      this.bookmarks.set(fallback, `_h${i + 1}`);
      return fallback;
    });
    this.refs = docRefDefs(input.doc);
    // A note may be defined anywhere, in a quote or a list item too; the first definition wins, as
    // it is the one written. A note left out by the suggestion mode, or inside a block that is, is
    // never written, so nothing may refer to it.
    walk(input.doc, (n) => {
      // The writer leaves out any block whose content is all hidden; so is every note inside it.
      if (this.attrHidden(n) || (n !== input.doc && this.blockHidden(n))) return false;
      if (n.type === 'footnoteDef') {
        const label = normalizeLabel(String(n.attrs?.label ?? ''));
        if (!this.blockHidden(n) && !this.noteDefs.has(label)) this.noteDefs.set(label, n);
        return false;
      }
      return undefined;
    });
    // Number the notes in the order their written markers appear, as Word numbers them: a marker
    // left out by the suggestion mode, or inside a note (Word allows no reference there), gets none.
    // In tracked mode the real reference goes to the first marker that is not a suggested deletion,
    // so accepting the deletion keeps the note; only a note cited nowhere else keeps a deleted one.
    const refs: { node: PMNode; label: string; deleted: boolean }[] = [];
    const visit = (n: PMNode, deleted: boolean) => {
      if (n.type === 'footnoteDef' || this.blockHidden(n)) return;
      const gone = deleted || this.changeOf(n)?.type === 'suggestionDelete';
      if (n.type === 'footnoteRef') {
        const label = normalizeLabel(String(n.attrs?.label ?? ''));
        if (!this.hidden(n.marks) && this.noteDefs.has(label)) {
          // Only tracked mode keeps a deletion as a change a reviewer may accept; in the other
          // modes what is shown is plain text, and what is hidden never reaches this list.
          const deleted = this.mode === 'tracked' && (gone || !!markOf(n, 'suggestionDelete'));
          refs.push({ node: n, label, deleted });
        }
        return;
      }
      for (const c of n.content ?? []) visit(c, gone);
    };
    for (const n of input.doc.content ?? []) visit(n, false);
    const real = new Map<string, PMNode>();
    for (const r of refs) if (!r.deleted && !real.has(r.label)) real.set(r.label, r.node);
    for (const r of refs) if (!real.has(r.label)) real.set(r.label, r.node);
    for (const r of refs) {
      if (real.get(r.label) === r.node) {
        this.noteIds.set(r.label, this.noteIds.size + 1);
        this.realRefs.add(r.node);
      }
    }
    this.placeComments();
    // Comments and tracked changes share one id space in the file: changes number on from the
    // last comment, so no two annotations carry the same id.
    this.revisionId = this.comments.length;
  }

  /**
   * Gives every footnote that a reference points at a body. Word reports a file as corrupt when a
   * reference names a footnote that is not there, so a note that was never written (it sat in a
   * block that was left out) still gets an empty one.
   */
  finishNotes() {
    for (const id of this.cited) {
      if (!this.footnotes[id]) this.footnotes[id] = { children: [new Paragraph({})] };
    }
  }

  /** Turns each open thread into Word comments and the range markers that place them in the text. */
  private placeComments() {
    const threads = normalizeThreads(this.input.threads).filter((t) => t.status === 'open');
    if (threads.length === 0) return;
    const index = indexText(this.input.doc);
    // A footnote is its own part of the file: a range must start and end in the same part.
    const notes: [number, number][] = [];
    const findNotes = (n: PMNode, pos: number) => {
      const label = normalizeLabel(String(n.attrs?.label ?? ''));
      if (n.type === 'footnoteDef') {
        if (this.noteIds.has(label) && this.noteDefs.get(label) === n)
          notes.push([pos, pos + nodeSize(n)]);
        return;
      }
      let inner = pos + 1;
      for (const c of n.content ?? []) {
        findNotes(c, inner);
        inner += nodeSize(c);
      }
    };
    let at = 0;
    for (const n of this.input.doc.content ?? []) {
      findNotes(n, at);
      at += nodeSize(n);
    }
    // Notes and blocks are in order and do not nest, so the first one that ends at or after a place
    // is the only one that can hold it.
    const part = (pos: number) => {
      const i = firstEndingAfter(notes, pos, 1);
      return i < notes.length && notes[i]![0] <= pos ? i : -1;
    };
    // Where each block's text ends: a text block at its last content position, an atom right after
    // itself. A range ends no later than the end of the block that holds its last character, so an
    // anchor that ends on a block break never closes in the next block (which may be another part).
    const blocks: [number, number][] = [];
    // The first diagram with each id, where a comment on one of its parts goes, as in the canvas.
    const diagrams = new Map<string, number>();
    const scan = (n: PMNode, pos: number) => {
      const size = nodeSize(n);
      const diagramId = n.type === 'diagram' ? String(n.attrs?.id ?? '') : '';
      if (diagramId && !diagrams.has(diagramId)) diagrams.set(diagramId, pos);
      if (isTextBlock(n.type)) blocks.push([pos + 1, pos + size - 1]);
      else if (!n.content && n.type !== 'text') blocks.push([pos, pos + 1]);
      else {
        let inner = pos + 1;
        for (const c of n.content ?? []) {
          scan(c, inner);
          inner += nodeSize(c);
        }
      }
    };
    let top = 0;
    for (const n of this.input.doc.content ?? []) {
      scan(n, top);
      top += nodeSize(n);
    }
    const clamp = (last: number) => {
      const b = blocks[firstEndingAfter(blocks, last, 0)];
      return b && b[0] <= last ? Math.min(last + 1, b[1]) : last + 1;
    };
    let id = 0;
    for (const t of threads) {
      const onPart = partOf(t);
      // A comment on a named part of a diagram covers the whole diagram, which Word cannot divide.
      const diagramAt = onPart ? diagrams.get(onPart.diagram) : undefined;
      const found = onPart ? diagramAt !== undefined : findThread(this.input.doc, index, t.anchor);
      // `positions[text.length]` closes the last character, so a point at the very end of the text
      // has a place; should an index ever lack it, the point goes after the last character (or to
      // the start of a doc with no text) rather than nowhere.
      const end = index.positions.at(-1) ?? 0;
      const at = (i: number) => index.positions[i] ?? end;
      let from = 0;
      let to = 0;
      if (diagramAt !== undefined) {
        // The same end as a text anchor on the diagram's object character: inside its own block.
        from = diagramAt;
        to = clamp(diagramAt);
      } else if (found && found !== true) {
        from = at(found.from);
        const last = found.to > found.from ? index.positions[found.to - 1] : undefined;
        to = last === undefined ? from : clamp(last);
      }
      const partName = onPart ? onPart.text?.trim() || onPart.name : '';
      const parentId = id;
      t.comments.forEach((c, i) => {
        const children = c.body
          .split(/\n{2,}/)
          .map((p) => new Paragraph({ children: [new TextRun(p.replace(/\n/g, ' '))] }));
        if (i === 0 && onPart) {
          children.unshift(
            new Paragraph({
              children: [
                new TextRun({
                  text: found
                    ? `On the diagram: “${partName}”`
                    : `The diagram this comment was on is no longer in the document. It was on: “${partName}”`,
                  italics: true,
                }),
              ],
            }),
          );
        } else if (i === 0 && !found && commentedBlock(t.anchor)) {
          const words = t.anchor.part?.text?.trim();
          children.unshift(
            new Paragraph({
              children: [
                new TextRun({
                  text: `The ${commentedBlock(t.anchor)} this comment was on is no longer in the document.${words ? ` It was: “${words}”` : ''}`,
                  italics: true,
                }),
              ],
            }),
          );
        } else if (i === 0 && !found) {
          children.unshift(
            new Paragraph({
              children: [
                new TextRun({
                  text: `The text this comment was on has changed. It was: “${t.anchor.quote}”`,
                  italics: true,
                }),
              ],
            }),
          );
        }
        // A hand-edited file may hold no date, or a bad one: leave it out rather than fail the export.
        const date = new Date(c.createdAt);
        this.comments.push({
          id,
          author: c.author.name,
          initials: initials(c.author.name),
          ...(Number.isNaN(date.getTime()) ? {} : { date }),
          children,
          ...(i > 0 ? { parentId } : {}),
        });
        // A range that crosses into or out of a footnote shrinks to its start, in one part.
        const close = part(from) === part(Math.max(from, to) - 1) ? Math.max(from, to) : from;
        const empty = close === from;
        this.markers.push(
          { pos: from, end: false, id, empty },
          { pos: close, end: true, id, empty },
        );
        id++;
      });
    }
    // At one place: ends of ranges that hold text first (they close the character before), then
    // starts, then ends of empty ranges, whose start must come before them.
    const rank = (m: Marker) => (m.end && !m.empty ? 0 : m.end ? 2 : 1);
    this.markers.sort((a, b) => a.pos - b.pos || rank(a) - rank(b) || a.id - b.id);
  }

  /**
   * Comment markers up to `pos`, as paragraph children. With `closing`, also the ends of ranges that
   * close right after `pos`: a block atom ends at its last position, so a range over it ends with it
   * and not in whatever block comes next (which may be a footnote, another part of the file).
   */
  private flush(pos: number, closing = false): ParagraphChild[] {
    const out: ParagraphChild[] = [];
    for (;;) {
      const m = this.markers[this.nextMarker];
      if (!m || !(m.pos <= pos || (closing && m.pos === pos + 1 && m.end && !m.empty))) break;
      this.nextMarker++;
      if (m.end) {
        out.push(
          new CommentRangeEnd(m.id),
          new TextRun({ children: [new CommentReference(m.id)] }),
        );
      } else out.push(new CommentRangeStart(m.id));
    }
    // Every capture on the stack gets them: a table in a cell of a table in a footnote is written
    // as part of the outer row's line, so the outer row must hold the inner cells' markers too.
    for (const cap of this.captures) pushAll(cap, out);
    return out;
  }

  /**
   * A hidden bookmark with the block's id, by which its paragraph is known when the file comes back
   * from Word. A block that holds others has none: theirs say enough.
   */
  private nameBlock(node: PMNode, first: Block | undefined): void {
    const bid = node.attrs?.bid;
    const own = isTextBlock(node.type) || isBlockAtom(node);
    if (!own || this.inNote || typeof bid !== 'string' || !bid) return;
    if (!(first instanceof Paragraph)) return;
    const { start, end } = new Bookmark({ id: `_dc_${bid}`, children: [] });
    // Each goes before all the rest, so the start is the last one.
    for (const part of [end, start]) first.addRunToFront(part as unknown as TextRun);
  }

  /** Markers left after the body, in a closing paragraph. */
  rest(): Paragraph[] {
    const markers = this.flush(Number.POSITIVE_INFINITY);
    return markers.length ? [new Paragraph({ children: markers })] : [];
  }

  /**
   * Moves past the headings inside a node that is not written, so later bookmarks stay in step with
   * the slugs, and returns their bookmarks so links to them still land where the section was.
   */
  private skipHeadings(node: PMNode): Bookmark[] {
    const out: Bookmark[] = [];
    for (let k = countHeadings(node); k > 0; k--) {
      const name = this.nextBookmark();
      if (name) out.push(new Bookmark({ id: name, children: [] }));
    }
    return out;
  }

  /** The bookmark of the next heading in the doc, which moves on to the one after. */
  private nextBookmark(): string | undefined {
    return this.bookmarks.get(this.slugs[this.headingIndex++] ?? '');
  }

  /** A suggestion attribute as the mark its text would carry, for tracked changes. */
  private changeOf(node: PMNode): PMMark | undefined {
    const s = node.attrs?.suggestion as { kind?: string } | null | undefined;
    if (!s || this.mode !== 'tracked') return undefined;
    return {
      type: s.kind === 'delete' ? 'suggestionDelete' : 'suggestionInsert',
      attrs: s as Record<string, unknown>,
    };
  }

  numberingConfig() {
    // One numbering per level and start: a nested list keeps its own start at its own level.
    const ordered = (key: string) => {
      const [at, start] = key.split(':').map(Number) as [number, number];
      return {
        reference: `ordered-${at}-${start}`,
        levels: levels((level) => ({
          format: [LevelFormat.DECIMAL, LevelFormat.LOWER_LETTER, LevelFormat.LOWER_ROMAN][
            level % 3
          ]!,
          text: `%${level + 1}.`,
          ...(level === at ? { start } : {}),
        })),
      };
    };
    return [
      {
        reference: 'bullet',
        levels: levels((level) => ({
          format: LevelFormat.BULLET,
          text: ['•', '◦', '▪'][level % 3]!,
        })),
      },
      ...[...this.orderedStarts].map(ordered),
    ];
  }

  private get mode() {
    return this.input.suggestions ?? 'original';
  }

  /** Whether inline content with these marks is left out under the suggestion mode. */
  private hidden(marks: PMMark[] | undefined, mode = this.mode): boolean {
    if (!marks || mode === 'tracked') return false;
    const type = mode === 'original' ? 'suggestionInsert' : 'suggestionDelete';
    return marks.some((m) => m.type === type);
  }

  /** Whether a block tracked by its `suggestion` attribute is left out, as the Markdown writer does. */
  private attrHidden(node: PMNode, mode = this.mode): boolean {
    const s = node.attrs?.suggestion as { kind?: string } | null | undefined;
    if (!s || mode === 'tracked') return false;
    return mode === 'original' ? s.kind === 'insert' : s.kind === 'delete';
  }

  /**
   * A block that exists only as a proposed insertion (or an accepted deletion) is left out whole, so the
   * export matches the file on disk: no empty paragraph or bullet where the suggestion was.
   */
  private blockHidden(node: PMNode, mode = this.mode): boolean {
    let test = this.hiddenTests.get(mode);
    if (!test) {
      test = wholeBlockHidden(
        (n) => this.attrHidden(n, mode),
        (n) => this.hidden(n.marks, mode),
      );
      this.hiddenTests.set(mode, test);
    }
    return test(node);
  }

  /** Whether a list has an item that is written in the current mode. */
  private anyShown(list: PMNode): boolean {
    return (list.content ?? []).some((item) => !this.blockHidden(item));
  }

  async blocks(nodes: PMNode[], pos: number, ctx: Ctx): Promise<Block[]> {
    const out: Block[] = [];
    let p = pos;
    for (const node of nodes) {
      const written = await this.one(node, p, ctx);
      pushAll(out, written.blocks);
      if (written.shown) ctx = { ...ctx, numbering: undefined };
      p += nodeSize(node);
    }
    return out;
  }

  /**
   * One block with its suggestion handled: left out when the mode hides it (its comment markers and
   * bookmarks kept in place), written as a tracked change in tracked mode, its markers flushed after.
   * `build` writes the block itself; by default `block()`.
   */
  private async one(
    node: PMNode,
    p: number,
    ctx: Ctx,
    build: () => Promise<Block[]> = () => this.block(node, p, ctx),
  ): Promise<{ blocks: Block[]; shown: boolean }> {
    const atom = isBlockAtom(node);
    if (this.blockHidden(node)) {
      const marks = [...this.flush(p + nodeSize(node) - 1, atom), ...this.skipHeadings(node)];
      return { blocks: marks.length ? [this.para(marks, { indent: 0 })] : [], shown: false };
    }
    const outer = this.blockChange;
    this.blockChange = this.changeOf(node) ?? outer;
    const indent = this.indentTw;
    this.indentTw = ctx.indent;
    const out = await build().finally(() => {
      this.indentTw = indent;
    });
    this.blockChange = outer;
    this.nameBlock(node, out[0]);
    // A block that writes nothing (an HTML comment, a link definition) is not shown: a list number
    // waiting for it goes to the next block that is.
    const shown = out.length > 0;
    // A block that holds no text (an image, a rule) passes its markers on to here.
    const markers = this.flush(p + nodeSize(node) - 1, atom);
    if (markers.length) out.push(this.para(markers, { indent: 0 }));
    return { blocks: out, shown };
  }

  private async block(node: PMNode, pos: number, ctx: Ctx): Promise<Block[]> {
    const attrs = node.attrs ?? {};
    const inner = pos + 1;
    switch (node.type) {
      case 'paragraph':
        return [
          this.para(
            await this.inlines(node, inner, inScript(node, ctx.run)),
            { ...ctx, rtl: isRtl(node) },
            this.paraMark(this.wholeChange(node)),
          ),
        ];
      case 'heading': {
        const n = Number(attrs.level);
        const level = Number.isFinite(n) ? Math.min(6, Math.max(1, Math.round(n))) : 1;
        const name = this.nextBookmark();
        const runs = await this.inlines(node, inner, inScript(node));
        const at = { ...ctx, rtl: isRtl(node) };
        return [
          this.para(name ? [new Bookmark({ id: name, children: runs })] : runs, at, {
            heading: HEADINGS[level - 1],
            ...this.paraMark(this.wholeChange(node)),
          }),
        ];
      }
      case 'blockquote':
        return this.blocks(node.content ?? [], inner, {
          ...ctx,
          indent: ctx.indent + 360,
          border: { color: 'C8C8C8', at: ctx.indent + 360 },
        });
      case 'callout': {
        const kind =
          (Object.hasOwn(CALLOUT, String(attrs.kind)) && CALLOUT[String(attrs.kind)]) ||
          CALLOUT.note!;
        const c: Ctx = {
          ...ctx,
          indent: ctx.indent + 240,
          // In the color of the ground, so that it is only room beside the words.
          border: { color: kind.fill, at: ctx.indent + 240 },
          fill: kind.fill,
        };
        const label = this.para(
          // The label is part of the block, so rejecting a suggested callout removes it too.
          this.textRuns(kind.label, { bold: true, color: kind.color }),
          c,
          {
            keepNext: true,
          },
        );
        // The item's number goes on the label only.
        return [
          label,
          ...(await this.blocks(node.content ?? [], inner, { ...c, numbering: undefined })),
        ];
      }
      case 'codeBlock': {
        const drawn = await this.mermaidRun(node, ctx.indent);
        if (drawn) {
          // Comments on its code go to the picture.
          const last = pos + nodeSize(node) - 1;
          return [this.pictureLine(drawn, ctx, this.flush(pos), this.flush(last, true))];
        }
        const runs = await this.inlines(node, inner, { font: MONO, size: 19 });
        return [
          this.para(runs, { ...ctx, fill: CODE_FILL }, { spacing: { before: 120, after: 120 } }),
        ];
      }
      case 'horizontalRule':
        // Through para(), so a suggested rule is tracked and keeps its container's border and fill.
        return [
          // Its tracked paragraph mark carries the change; a label would outlive it in Word.
          this.para([...this.flush(pos), ...this.flush(pos, true)], ctx, {
            border: {
              bottom: { style: BorderStyle.SINGLE, size: 6, color: 'C8C8C8', space: 1 },
            },
            spacing: { after: 200 },
          }),
        ];
      case 'bulletList':
      case 'orderedList':
      case 'taskList':
        return this.list(node, pos, ctx, 0);
      case 'table': {
        // A table cannot carry a list number: an item that starts with one keeps it on a line above.
        const lead = ctx.numbering ? [this.para([], ctx)] : [];
        const table = await this.table(node, inner, { ...ctx, numbering: undefined });
        // Headings in rows left out keep their bookmarks, on a line right after the table.
        const after = this.afterTable.splice(0);
        // Word joins a table with one right after it, and leaves no room before what follows.
        const gap = after.length
          ? [this.para(after, { indent: 0 })]
          : this.inNote
            ? []
            : [new Paragraph({ spacing: { before: 0, after: 0, line: 160, lineRule: 'exact' } })];
        return [...lead, table, ...gap];
      }
      case 'image':
      case 'diagram':
        return [
          await this.picture(String(attrs.src ?? ''), String(attrs.alt ?? ''), ctx, pos, {
            width: Number(attrs.width) || undefined,
          }),
        ];
      case 'chart':
        return this.chart(node, ctx, pos);
      case 'embed': {
        const part = attrs.kind ? ((await this.input.renderPart?.(attrs)) ?? null) : null;
        if (part) return this.part(part, String(attrs.title || part.title), ctx, pos);
        const what = String(attrs.title || attrs.src || 'an embedded page');
        return [
          this.para(
            [
              ...this.flush(pos),
              ...this.textRuns(
                attrs.kind
                  ? leftOut(attrs)
                  : `Embedded page: ${what}. Open the document to see it.`,
                {
                  italics: true,
                  color: QUIET,
                },
              ),
              ...this.flush(pos, true),
            ],
            ctx,
          ),
        ];
      }
      case 'blockMath':
        return [
          this.para(
            [
              ...this.flush(pos),
              ...this.formula(String(attrs.latex ?? ''), true, {}, this.blockChange),
              ...this.flush(pos, true),
            ],
            ctx,
            { alignment: AlignmentType.CENTER },
          ),
        ];
      case 'details': {
        const out: Block[] = [];
        let p = inner;
        let c = ctx;
        for (const child of node.content ?? []) {
          if (child.type === 'detailsSummary') {
            out.push(
              this.para(await this.inlines(child, p + 1, { bold: true }), c, { keepNext: true }),
            );
          } else pushAll(out, await this.blocks(child.content ?? [], p + 1, c));
          // The item's number goes on the first paragraph only.
          c = { ...c, numbering: undefined };
          p += nodeSize(child);
        }
        return out;
      }
      case 'footnoteDef': {
        // Written into the footnotes part where its marker is.
        const label = String(attrs.label ?? '');
        const id = this.noteIds.get(normalizeLabel(label));
        if (id === undefined) {
          // A note nothing refers to stays where it was written, so nothing is lost and comments on
          // it keep their place.
          // Its body is still a note's body: a marker in it gets a number, never the one reference
          // Word allows a note, which belongs to the marker in the text.
          const body = await this.withinNote(() =>
            this.blocks(node.content ?? [], inner, { ...ctx, numbering: undefined }),
          );
          return [this.para(this.textRuns(`[${label}]`, { superScript: true }), ctx), ...body];
        }
        if (!this.footnotes[id]) {
          // A footnote holds paragraphs only: a table in it becomes one line per row.
          const blocks = await this.withinNote(() =>
            this.blocks(node.content ?? [], inner, { indent: 0 }),
          );
          const children = blocks.flatMap((b) => (isParagraph(b) ? [b] : this.tableLines(b)));
          this.footnotes[id] = { children: children.length ? children : [new Paragraph({})] };
          return [];
        }
        // A second note with the same label is not written: its headings still count, so later
        // bookmarks stay in step with the slugs.
        const marks = this.skipHeadings(node);
        return marks.length ? [this.para(marks, { indent: 0 })] : [];
      }
      case 'rawBlock': {
        const source = String(attrs.source ?? '');
        // Keep heading bookmarks in step with the slugs, which count headings written as HTML.
        // Each such heading gets its bookmark here, so links to it land on this block.
        const marks: Bookmark[] = [];
        const tokens = attrs.format === 'html' ? htmlTokens(source) : [];
        if (attrs.format === 'html') {
          for (let k = htmlHeadings(tokens).length; k > 0; k--) {
            const name = this.nextBookmark();
            if (name) marks.push(new Bookmark({ id: name, children: [] }));
          }
        }
        // Reference definitions are read for the links that use them and are not shown; any other
        // text in the block is. A picture written as `<img>` becomes a picture of its own, as a
        // Markdown image does: it stands in the text as a marker that no text can hold.
        const images: { src: string; alt: string }[] = [];
        const marked =
          attrs.format === 'html'
            ? tokens
                .map((t) => {
                  if (!t.tag) return t.text;
                  const { name, close } = tagName(t.text);
                  if (close || name !== 'img') return t.text;
                  images.push(imgAttrs(t.text));
                  return `\n\n${IMG_MARK}${images.length - 1}${IMG_MARK}\n\n`;
                })
                .join('')
            : source;
        const text = attrs.format === 'html' ? stripTags(marked) : scanRefDefs(source).rest;
        if (!text.trim()) return marks.length ? [this.para(marks, ctx)] : [];
        const out: Block[] = [];
        const parts = text.split(/\n{2,}/).filter((t) => t.trim());
        for (const [i, t] of parts.entries()) {
          // The item's number goes on the first paragraph written only, and a comment on the block
          // closes after its last part.
          const first = out.length === 0;
          const last = i === parts.length - 1;
          const lead = first ? [...marks, ...this.flush(pos)] : [];
          const img = new RegExp(`^${IMG_MARK}(\\d+)${IMG_MARK}$`).exec(t.trim());
          if (img) {
            if (lead.length) out.push(this.para(lead, ctx));
            const at = out.length === 0 ? ctx : { ...ctx, numbering: undefined };
            const { src, alt } = images[Number(img[1])]!;
            out.push(await this.picture(src, alt, at, pos, { close: last }));
            continue;
          }
          const at = first ? ctx : { ...ctx, numbering: undefined };
          const runs = this.textRuns(t.replace(/\s*\n\s*/g, ' ').trim());
          out.push(this.para([...lead, ...runs, ...(last ? this.flush(pos, true) : [])], at));
        }
        return out;
      }
      default:
        return node.content ? this.blocks(node.content, inner, ctx) : [];
    }
  }

  /** Writes a note's body: references in it are plain numbers. */
  private async withinNote<T>(write: () => Promise<T>): Promise<T> {
    const was = this.inNote;
    this.inNote = true;
    try {
      return await write();
    } finally {
      this.inNote = was;
    }
  }

  private para(children: ParagraphChild[], ctx: Ctx, extra: IParagraphOptions = {}): Paragraph {
    const opts: Record<string, unknown> = {
      children,
      ...this.paraMark(this.blockChange),
      ...extra,
    };
    if (ctx.numbering) opts.numbering = ctx.numbering;
    // A numbered line keeps the indent of its container (a quote, a callout) as well as its own.
    if (ctx.indent) opts.indent = indentOf(ctx);
    if (ctx.border) {
      // A list stands further in, and the bar stays where it is. Word has room for 31 points between them.
      const further = ctx.indent - (ctx.numbering ? HANGING : 0) - ctx.border.at;
      const space = Math.min(31, 8 + Math.max(0, Math.round(further / 20)));
      opts.border = {
        ...(opts.border as object | undefined),
        left: { style: BorderStyle.SINGLE, size: 18, color: ctx.border.color, space },
      };
    }
    if (ctx.align) opts.alignment = ctx.align;
    if (ctx.rtl) opts.bidirectional = true;
    if (ctx.tight && !extra.spacing) opts.spacing = { after: 40 };
    if (ctx.fill) opts.shading = { type: ShadingType.CLEAR, fill: ctx.fill, color: 'auto' };
    return new Paragraph(opts as IParagraphOptions);
  }

  private async list(
    node: PMNode,
    pos: number,
    ctx: Ctx,
    level: number,
    instance?: number,
  ): Promise<Block[]> {
    const task = node.type === 'taskList';
    let reference = 'bullet';
    if (node.type === 'orderedList' || (task && node.attrs?.ordered)) {
      const n = Number(node.attrs?.start ?? 1);
      // Markdown allows nine digits; anything past that is no number Word can write.
      const start = Number.isFinite(n) && n >= 0 ? Math.min(Math.round(n), 999_999_999) : 1;
      const at = Math.min(level, 8);
      this.orderedStarts.add(`${at}:${start}`);
      reference = `ordered-${at}-${start}`;
    }
    const inst = instance ?? ++this.listInstance;
    const out: Block[] = [];
    // A list that opens an item's quote does not take the item's number: the number goes on an
    // empty line above, so the items after it keep their count.
    if (ctx.numbering && this.anyShown(node)) out.push(this.para([], ctx));
    // A list inside an item's quote or callout must not pass the outer item's number on.
    ctx = { ...ctx, numbering: undefined };
    let p = pos + 1;
    const outer = this.blockChange;
    for (const item of node.content ?? []) {
      if (this.blockHidden(item)) {
        const marks = [...this.flush(p + nodeSize(item) - 1), ...this.skipHeadings(item)];
        if (marks.length) out.push(this.para(marks, { indent: 0 }));
        p += nodeSize(item);
        continue;
      }
      // A suggested item is a tracked change as a whole, in tracked mode.
      this.blockChange = this.changeOf(item) ?? outer;
      let q = p + 1;
      let first = true;
      // A numbered task list is numbered too, with the box after the number, and an item without a box
      // among tasks has its bullet.
      const isNumbered = !task || Boolean(node.attrs?.ordered || item.attrs?.plain);
      /**
       * The item's own number (or box) on a line of its own, for an item that opens with a block
       * that cannot carry it: a list, or in a task list anything but a paragraph.
       */
      const leadLine = () => {
        const leadCtx: Ctx = {
          ...ctx,
          indent: ctx.indent + 720 * (level + 1),
          tight: !node.attrs?.spread,
        };
        if (isNumbered)
          leadCtx.numbering = { reference, level: Math.min(level, 8), instance: inst };
        const box = !task || item.attrs?.plain ? '' : item.attrs?.checked ? '☒ ' : '☐ ';
        return this.para(
          box ? this.textRuns(box, { font: 'Segoe UI Symbol' }) : [],
          leadCtx.numbering ? leadCtx : { ...leadCtx, indent: leadCtx.indent - 360 },
        );
      };
      for (const child of item.content ?? []) {
        if (
          child.type === 'bulletList' ||
          child.type === 'orderedList' ||
          child.type === 'taskList'
        ) {
          const sameKind =
            child.type === node.type && child.type !== 'orderedList' && !child.attrs?.ordered;
          // An item that opens with a list still has its own number (or box), on a line of its own.
          if (first && !this.blockHidden(child) && this.anyShown(child)) {
            out.push(leadLine());
            first = false;
          }
          // Through `one()`, so a list suggested as a whole is left out or tracked like any block.
          const at = q;
          const written = await this.one(child, q, ctx, () =>
            this.list(child, at, ctx, level + 1, sameKind ? inst : undefined),
          );
          pushAll(out, written.blocks);
        } else {
          const itemCtx: Ctx = {
            ...ctx,
            indent: ctx.indent + 720 * (level + 1),
            tight: !node.attrs?.spread,
          };
          if (first && isNumbered)
            itemCtx.numbering = { reference, level: Math.min(level, 8), instance: inst };
          const at = q;
          const build =
            first && task && child.type === 'paragraph'
              ? async () => {
                  // Built once, with the box in front, so the item's comment markers are written once.
                  const box = item.attrs?.plain ? '' : item.attrs?.checked ? '☒ ' : '☐ ';
                  // The box goes with the item's change, or with its text when that is wholly a
                  // suggestion, so rejecting the item leaves no box behind.
                  const change = this.blockChange ?? this.wholeChange(child);
                  return [
                    this.para(
                      [
                        ...this.run(box, { font: 'Segoe UI Symbol' }, change),
                        ...(await this.inlines(child, at + 1)),
                      ],
                      // Unnumbered, the box hangs where a bullet would; numbered, it follows the number.
                      itemCtx.numbering ? itemCtx : { ...itemCtx, indent: itemCtx.indent - 360 },
                      this.paraMark(this.wholeChange(child)),
                    ),
                  ];
                }
              : undefined;
          // A task item that opens with a code block, quote, table or other block keeps its box on
          // a line above it; that line takes the number too, so the block is written without one.
          const boxAbove = first && task && child.type !== 'paragraph';
          const written = await this.one(
            child,
            q,
            boxAbove ? { ...itemCtx, numbering: undefined } : itemCtx,
            build,
          );
          if (boxAbove && written.shown) out.push(leadLine());
          // Item children go through the same suggestion handling as any other block.
          pushAll(out, written.blocks);
          if (written.shown) first = false;
        }
        q += nodeSize(child);
      }
      this.blockChange = outer;
      p += nodeSize(item);
    }
    return out;
  }

  private async table(node: PMNode, pos: number, ctx: Ctx): Promise<Table> {
    const rows: TableRow[] = [];
    const kept: PMNode[] = [];
    const { widths, size } = columnsFor(node.content ?? [], this.tableWidth(ctx));
    const rowMarkers: ParagraphChild[][] = [];
    let p = pos;
    // The last paragraph of the row before, where markers of a row left out go, and the cell that
    // holds it, which gets an empty paragraph for them when its content wrote none.
    let lastPara: Paragraph | undefined;
    let lastCell: TableCell | undefined;
    for (const [r, row] of (node.content ?? []).entries()) {
      // The header row stays, as in the Markdown, so the table keeps its shape.
      if (r > 0 && this.blockHidden(row)) {
        // Comment markers in the row stay where it was, at the end of the row before, so a comment
        // on it does not move into the next row.
        const held: ParagraphChild[] = [];
        this.captures.push(held);
        this.flush(p + nodeSize(row) - 1);
        this.captures.pop();
        if (held.length && !lastPara && lastCell) {
          lastPara = new Paragraph({});
          lastCell.addChildElement(lastPara);
        }
        if (held.length && lastPara) {
          for (const m of held) lastPara.addChildElement(m as XmlComponent);
          const last = rowMarkers.at(-1);
          if (last) pushAll(last, held);
        } else pushAll(this.afterTable, held);
        pushAll(this.afterTable, this.skipHeadings(row));
        p += nodeSize(row);
        continue;
      }
      kept.push(row);
      const outer = this.blockChange;
      // A row suggested as a whole is a tracked row insertion or deletion, so accepting or rejecting
      // it in Word removes the row and not only its text.
      const rowChange = this.changeOf(row) ?? outer ?? this.wholeChange(row);
      this.blockChange = this.changeOf(row) ?? outer;
      const captured: ParagraphChild[] = [];
      this.captures.push(captured);
      const cells: TableCell[] = [];
      let q = p + 1;
      const header = (row.content ?? []).every((c) => c.type === 'tableHeader');
      lastPara = undefined;
      const avail = this.availPx;
      for (const [column, cell] of (row.content ?? []).entries()) {
        const align = alignment(cell.attrs?.align);
        // What the column has, less its margins, for images.
        this.availPx = widths[column]! / TWIPS_PER_PX - CELL_MARGINS_PX;
        const blocks = await this.blocks(cell.content ?? [], q + 1, {
          indent: 0,
          ...(align ? { align } : {}),
          ...(header || size
            ? { run: { ...(header && { bold: true }), ...(size && { size }) } }
            : {}),
        }).finally(() => {
          this.availPx = avail;
        });
        // Every cell must hold a paragraph, even one whose content is left out.
        if (!blocks.length) blocks.push(new Paragraph({}));
        const last = blocks.at(-1);
        lastPara = last instanceof Paragraph ? last : undefined;
        lastCell = new TableCell({
          children: blocks,
          ...(header
            ? { shading: { type: ShadingType.CLEAR, fill: 'F3F3F1', color: 'auto' } }
            : {}),
          margins: { top: 60, bottom: 60, left: 100, right: 100 },
        });
        cells.push(lastCell);
        q += nodeSize(cell);
      }
      this.captures.pop();
      this.blockChange = outer;
      rowMarkers.push(captured);
      rows.push(
        new TableRow({
          children: cells,
          ...(header && rows.length === 0 ? { tableHeader: true } : {}),
          ...this.rowRevision(rowChange),
        }),
      );
      p += nodeSize(row);
    }
    const table = new Table({
      rows,
      // In twips, not 100%: Word sizes a percentage on the full text width and then shifts it by
      // the indent, so an indented table would run past the right margin.
      width: { size: this.tableWidth(ctx), type: WidthType.DXA },
      columnWidths: widths,
      ...(isRtl(node) ? { visuallyRightToLeft: true } : {}),
      ...(ctx.indent ? { indent: { size: ctx.indent, type: WidthType.DXA } } : {}),
    });
    const outerChange = this.blockChange;
    this.tableRows.set(
      table,
      // Comment markers from the cells go with each line, so a footnote's ranges stay whole.
      kept.map((row, i) => {
        const markers = rowMarkers[i] ?? [];
        const starts = markers.filter((m) => m instanceof CommentRangeStart);
        const ends = markers.filter((m) => !(m instanceof CommentRangeStart));
        return new Paragraph({
          children: [...starts, ...this.lineRuns(row, this.changeOf(row) ?? outerChange), ...ends],
        });
      }),
    );
    return table;
  }

  /**
   * The width in twips a table at `ctx` may take: the page's text width, or inside a table cell
   * that cell's share, less the indent.
   */
  private tableWidth(ctx: Ctx): number {
    const full =
      this.availPx >= MAX_IMAGE_WIDTH ? PAGE_WIDTH_TW : Math.floor(this.availPx * TWIPS_PER_PX);
    return Math.max(MIN_IMAGE_WIDTH * TWIPS_PER_PX, full - ctx.indent);
  }

  /** A table as one paragraph per row, cells separated by tabs, for parts that hold only text. */
  private tableLines(table: Table): Paragraph[] {
    return this.tableRows.get(table) ?? [];
  }

  private async chart(node: PMNode, ctx: Ctx, pos: number): Promise<Block[]> {
    const attrs = node.attrs ?? {};
    const drawn = this.inNote
      ? null
      : (this.wordChart(attrs, ctx.indent) ?? (await this.chartRun(attrs, ctx.indent)));
    if (drawn) return [this.pictureLine(drawn, ctx, this.flush(pos))];
    const rows = chartRows(attrs, (src) => {
      const repo = resolveRepoPath(this.input.path, decodeEscapes(src.split(/[?#]/)[0]!));
      const bytes = repo !== null ? this.read(repo) : null;
      return bytes ? xmlSafe(new TextDecoder().decode(bytes)) : null;
    });
    const title = String(attrs.title || 'Chart');
    const caption = this.para([...this.flush(pos), ...this.textRuns(title)], ctx, {
      style: 'Caption',
      keepNext: true,
    });
    if (rows.length === 0) return [caption];
    // A loop, not a spread: a spread of a very long file's rows overflows the call stack.
    const width = rows.reduce((w, r) => Math.max(w, r.length), 0);
    const table = new Table({
      width: { size: this.tableWidth(ctx), type: WidthType.DXA },
      columnWidths: columns(width, this.tableWidth(ctx)),
      ...(ctx.indent ? { indent: { size: ctx.indent, type: WidthType.DXA } } : {}),
      rows: rows.map(
        (r, i) =>
          new TableRow({
            tableHeader: i === 0,
            // A suggested chart's rows are tracked too, so resolving it in Word leaves no empty grid.
            ...this.rowRevision(this.blockChange),
            children: Array.from({ length: width }, (_, j) => {
              const v = r[j] ?? '';
              const numeric = i > 0 && /^-?[\d.,]+%?$/.test(v.trim());
              return new TableCell({
                children: [
                  new Paragraph({
                    // In tracked mode a proposed chart's rows are part of the change too.
                    children: this.textRuns(v, { bold: i === 0 }),
                    ...this.paraMark(this.blockChange),
                    ...(numeric ? { alignment: AlignmentType.RIGHT } : {}),
                  }),
                ],
                margins: { top: 40, bottom: 40, left: 100, right: 100 },
              });
            }),
          }),
      ),
    });
    // In a footnote, which cannot hold a table, the rows become lines.
    this.tableRows.set(
      table,
      rows.map((r) => new Paragraph({ children: this.textRuns(r.join('\t')) })),
    );
    return [caption, table];
  }

  /**
   * An image or diagram in a paragraph of its own, or its alt text when the file cannot be read.
   * `close` ends the comments that end with it (not when more follows).
   */
  private async picture(
    src: string,
    alt: string,
    ctx: Ctx,
    pos: number,
    { close = true, width }: { close?: boolean; width?: number } = {},
  ): Promise<Paragraph> {
    const markers = this.flush(pos);
    const closing = () => (close ? this.flush(pos, true) : []);
    const run = await this.imageRun(src, alt, ctx.indent, width);
    const label = alt ? `Image: ${alt}` : `Image: ${src || 'not available'}`;
    if (run) {
      return this.pictureLine(run, ctx, markers, closing());
    }
    return this.para(
      [...markers, ...this.textRuns(label, { italics: true, color: QUIET }), ...closing()],
      ctx,
    );
  }

  /**
   * A picture in a paragraph of its own. In tracked mode the picture itself is the tracked change:
   * no label, which would stay behind once the change is accepted.
   */
  private pictureLine(
    run: ImageRun | Run,
    ctx: Ctx,
    before: ParagraphChild[],
    after: ParagraphChild[] = [],
  ): Paragraph {
    return this.para([...before, ...this.revised(this.blockChange, [run]), ...after], ctx, {
      alignment: AlignmentType.CENTER,
    });
  }

  /** A chart that Word draws itself, or null for one that has something it cannot draw. */
  private wordChart(attrs: Record<string, unknown>, indent: number): Run | null {
    // Its rows can come from a file, which was not in the input.
    const own = xmlSafeDeep(this.input.wordChart?.(attrs));
    if (!own) return null;
    const chart = {
      ...own,
      ...this.fitted({ width: own.width, height: own.height } as ImageInfo, indent),
    };
    // Whether all of it has room depends on its size in the document.
    if (!canWordDraw(chart)) return null;
    const drawing = chartDrawing(chart, this.charts.length, String(attrs.title || 'Chart'));
    this.charts.push(chart);
    return new Run({ children: [ImportedXmlComponent.fromXmlString(drawing)] });
  }

  /** A chart as the canvas draws it, or null when it cannot be drawn. */
  private async chartRun(attrs: Record<string, unknown>, indent: number): Promise<ImageRun | null> {
    const svg = this.input.renderChart?.(attrs);
    return svg ? this.drawnRun(svg, String(attrs.title || 'Chart'), indent) : null;
  }

  /** A Mermaid block as the canvas draws it, or null when its code has to do. */
  private async mermaidRun(node: PMNode, indent: number): Promise<ImageRun | null> {
    if (this.inNote || !this.input.renderMermaid) return null;
    const text = mermaidText(node, this.mode === 'tracked' ? 'show' : this.mode);
    const drawn = text === null ? null : this.input.renderMermaid(text);
    return drawn && this.drawnRun(drawn.svg, drawn.alt || 'Chart', indent);
  }

  private async drawnRun(svg: string, title: string, indent: number): Promise<ImageRun | null> {
    const data = new TextEncoder().encode(svg);
    const info = safeInfo(data);
    const png = info && (await this.raster(svg, data));
    if (!png) return null;
    return new ImageRun({
      type: 'svg',
      data,
      fallback: { type: 'png', data: png },
      transformation: this.fitted(info, indent),
      altText: { name: title, description: title, title },
    });
  }

  /**
   * The size of a picture as wide as it is, or as `wanted`, that fits the container it sits in
   * (`indent` in twips) and one page.
   */
  private fitted(
    info: ImageInfo,
    indent: number,
    wanted = info.width,
  ): { width: number; height: number } {
    const maxWidth = Math.max(MIN_IMAGE_WIDTH, this.availPx - indent / TWIPS_PER_PX);
    const scale = Math.min(
      wanted / info.width,
      maxWidth / info.width,
      MAX_IMAGE_HEIGHT / info.height,
    );
    return {
      width: Math.max(1, Math.round(info.width * scale)),
      height: Math.max(1, Math.round(info.height * scale)),
    };
  }

  /** A part of another canvas's file, as wide as the page allows, and its title. */
  private part({ png, width, height }: PartPicture, title: string, ctx: Ctx, pos: number) {
    const room = Math.max(MIN_IMAGE_WIDTH, this.availPx - ctx.indent / TWIPS_PER_PX);
    const scale = Math.min(1, room / width, MAX_IMAGE_HEIGHT / height);
    const run = new ImageRun({
      type: 'png',
      data: png,
      transformation: { width: Math.round(width * scale), height: Math.round(height * scale) },
      altText: { name: title, description: title, title },
    });
    const markers = this.flush(pos);
    const alignment = AlignmentType.CENTER;
    const picture = [...markers, ...this.revised(this.blockChange, [run])];
    if (!title) return [this.para([...picture, ...this.flush(pos, true)], ctx, { alignment })];
    return [
      this.para(picture, ctx, { alignment, keepNext: true }),
      this.para([...this.textRuns(title), ...this.flush(pos, true)], ctx, {
        style: 'Caption',
        alignment,
      }),
    ];
  }

  /** Plain runs, as a tracked change when the block being written is a suggestion. */
  private textRuns(text: string, opts: IRunOptions = {}): ParagraphChild[] {
    return this.run(text, opts, this.blockChange);
  }

  /**
   * A table row as runs on one line, cells separated by tabs, as the suggestion mode shows it: in
   * tracked mode each suggestion stays a tracked change. Formatting, formulas, line breaks, links
   * and note numbers come out as `inline()` writes them; a picture is shown by its alt text, since
   * the lines stand in for a table in a part that holds only text.
   */
  private lineRuns(row: PMNode, change: PMMark | undefined): ParagraphChild[] {
    const out: ParagraphChild[] = [];
    const tracked = (n: PMNode, own: PMMark | undefined) =>
      this.mode === 'tracked'
        ? (markOf(n, 'suggestionInsert') ?? markOf(n, 'suggestionDelete') ?? own)
        : undefined;
    const atom = (n: PMNode, own: PMMark | undefined, base: IRunOptions): ParagraphChild[] => {
      if (this.attrHidden(n) || this.hidden(n.marks)) return [];
      const c = tracked(n, own);
      const a = n.attrs ?? {};
      switch (n.type) {
        case 'text':
          return this.run(n.text ?? '', { ...base, ...runFormat(n.marks ?? []) }, c);
        case 'hardBreak':
          return [this.breakRun(base, c)];
        case 'inlineMath':
          return this.formula(String(a.latex ?? ''), false, base, c);
        case 'footnoteRef': {
          // Inside a note Word allows no reference: a marker shows its number, or its label.
          const label = String(a.label);
          const id = this.noteIds.get(normalizeLabel(label));
          return id === undefined
            ? this.run(`[${label}]`, { ...base, superScript: true }, c)
            : this.run(String(id), { ...base, style: 'FootnoteReference', superScript: true }, c);
        }
        case 'rawInline': {
          const source = String(a.source ?? '');
          if (a.format === 'html') return soleTag(source) === 'br' ? [this.breakRun(base, c)] : [];
          const img = source.match(/^!\[([^\]]*)\]\(\s*<?([^)\s>]+)/);
          if (img) return this.run(img[1] || img[2]!, { ...base, italics: true }, c);
          const ref = this.refLink(source);
          if (ref?.image) return this.run(ref.text || ref.url, { ...base, italics: true }, c);
          if (ref) return this.refLinkRuns(ref, base, c);
          return this.run(source, base, c);
        }
        default:
          return [];
      }
    };
    const walkNode = (n: PMNode, inherited: PMMark | undefined) => {
      if (this.attrHidden(n)) return;
      const own = this.changeOf(n) ?? inherited;
      const kids = n.content ?? [];
      // A block atom has no text of its own: it is written as the body labels it.
      const label = atomText(n);
      if (label) {
        const c = this.mode === 'tracked' ? own : undefined;
        pushAll(out, this.run(label.text, label.opts, c));
        return;
      }
      if (kids.length > 0 && kids.every((k) => INLINE_LEAVES.has(k.type))) {
        // Text nodes that share one link become one hyperlink, as in `inlines()`.
        const hrefOf = (k: PMNode) => {
          const m = markOf(k, 'link');
          return m ? String(m.attrs?.href ?? '') : null;
        };
        for (let i = 0; i < kids.length; i++) {
          const href = hrefOf(kids[i]!);
          if (href === null) {
            pushAll(out, atom(kids[i]!, own, {}));
            continue;
          }
          const group: ParagraphChild[] = [];
          const style = this.live(href) ? { style: 'Hyperlink' } : {};
          let j = i;
          do {
            pushAll(group, atom(kids[j]!, own, style));
            j++;
          } while (j < kids.length && hrefOf(kids[j]!) === href);
          i = j - 1;
          if (group.length) pushAll(out, this.hyperlink(href, group));
        }
        return;
      }
      // The blocks of a cell are joined by a space.
      const cell = n.type === 'tableCell' || n.type === 'tableHeader';
      kids.forEach((k, i) => {
        if (i > 0 && cell) out.push(new TextRun(' '));
        walkNode(k, own);
      });
    };
    (row.content ?? []).forEach((cell, i) => {
      if (i > 0) out.push(new TextRun('\t'));
      walkNode(cell, change);
    });
    return out;
  }

  /** An image scaled to fit the container it sits in (`indent` in twips) and one page's height. */
  private async imageRun(
    src: string,
    alt: string,
    indent: number,
    width?: number,
  ): Promise<ImageRun | null> {
    if (!src || isExternal(src)) return null;
    const repo = resolveRepoPath(this.input.path, decodeEscapes(src.split(/[?#]/)[0]!));
    const picture = repo === null ? null : this.pictureFile(repo);
    if (repo === null || !picture) return null;
    const { data, info } = picture;
    const transformation = this.fitted(info, indent, width);
    const altText = { name: alt || src, description: alt, title: alt };
    const turn = ORIENTATION[info.orientation ?? 1];
    if (turn) {
      // Word draws the stored pixels, so a photo with an EXIF orientation is turned or flipped back
      // upright, as the canvas shows it. A quarter turn draws a shape with its sides swapped, and the
      // effect extent makes the space it takes in the line the upright size.
      const { width, height } = transformation;
      const quarter = turn.rotation === 90 || turn.rotation === 270;
      const shape = quarter ? { width: height, height: width } : { width, height };
      const dx = Math.round(((width - shape.width) / 2) * EMU_PER_PX);
      const dy = Math.round(((height - shape.height) / 2) * EMU_PER_PX);
      return new TurnedImageRun(
        {
          type: 'jpg',
          data,
          transformation: {
            ...shape,
            ...(turn.rotation ? { rotation: turn.rotation } : {}),
            ...(turn.flip ? { flip: turn.flip } : {}),
          },
          altText,
        },
        quarter ? { t: dy, r: dx, b: dy, l: dx } : undefined,
      );
    }
    if (info.type === 'svg') {
      // A rasterizer that fails leaves the alt text in place, not a failed export.
      const png = await this.raster(repo, data);
      if (!png) return null;
      return new ImageRun({
        type: 'svg',
        data,
        fallback: { type: 'png', data: png },
        transformation,
        altText,
      });
    }
    return new ImageRun({ type: info.type, data, transformation, altText });
  }

  /**
   * A file from the repo, or null when it cannot be read: one bad file never fails the export. Each
   * file is read once, however many times the doc shows it.
   */
  private read(repo: string): Uint8Array | null {
    if (this.files.has(repo)) return this.files.get(repo)!;
    let bytes: Uint8Array | null = null;
    try {
      const read = this.input.readAsset?.(repo);
      if (read instanceof Uint8Array) bytes = read;
    } catch {
      // Left as null.
    }
    this.files.set(repo, bytes);
    return bytes;
  }

  /** A picture file from the repo with its size and type, or null when it is not one. */
  private pictureFile(repo: string): { data: Uint8Array; info: ImageInfo } | null {
    if (this.pictures.has(repo)) return this.pictures.get(repo)!;
    const data = this.read(repo);
    const info = data ? safeInfo(data) : null;
    const picture = data && info ? { data, info } : null;
    this.pictures.set(repo, picture);
    return picture;
  }

  /** An SVG as PNG, made once per file, or per chart; null when the rasterizer fails or gives no PNG. */
  private raster(name: string, svg: Uint8Array): Promise<Uint8Array | null> {
    let png = this.rasters.get(name);
    if (!png) {
      png = Promise.resolve()
        .then(() => this.input.rasterize?.(svg))
        .catch(() => null)
        .then((out) => (out instanceof Uint8Array && safeInfo(out)?.type === 'png' ? out : null));
      this.rasters.set(name, png);
    }
    return png;
  }

  /** The runs of a text block whose content starts at document position `pos`. */
  private async inlines(
    node: PMNode,
    pos: number,
    base: IRunOptions = {},
  ): Promise<ParagraphChild[]> {
    const out: ParagraphChild[] = [];
    let p = pos;
    const children = node.content ?? [];
    for (let i = 0; i < children.length; i++) {
      const child = children[i]!;
      const link = markOf(child, 'link');
      if (link) {
        // Text nodes that share one link become one hyperlink.
        const hrefOf = (c: PMNode) => {
          const m = markOf(c, 'link');
          return m ? String(m.attrs?.href ?? '') : null;
        };
        const href = hrefOf(child)!;
        const group: ParagraphChild[] = [];
        // A link Word will not make live is written as plain text, not styled as a link.
        const style = this.live(href) ? { ...base, style: 'Hyperlink' } : base;
        // The first node always joins its own group, so the loop moves on whatever the href holds.
        let j = i;
        do {
          pushAll(group, await this.inline(children[j]!, p, style));
          p += nodeSize(children[j]!);
          j++;
        } while (j < children.length && hrefOf(children[j]!) === href);
        i = j - 1;
        pushAll(out, this.hyperlink(href, group));
        continue;
      }
      pushAll(out, await this.inline(child, p, base));
      p += nodeSize(child);
    }
    pushAll(out, this.flush(p));
    return out;
  }

  /**
   * A reference link or image (`[text][ref]`, `[text][]`, `[text]`, `![alt][ref]`) that resolves
   * through its definition; null for one with no definition, which stays as written.
   */
  private refLink(source: string): { image: boolean; text: string; url: string } | null {
    const ref = REF_LINK.exec(source);
    const url = ref ? this.refs.get(normalizeLabel(ref[3] || ref[2]!))?.url : undefined;
    return ref && url !== undefined ? { image: !!ref[1], text: ref[2]!, url } : null;
  }

  /** A reference link's text, as a link where Word makes it live. */
  private refLinkRuns(
    ref: { text: string; url: string },
    base: IRunOptions,
    change: PMMark | undefined,
  ): ParagraphChild[] {
    const label = this.run(ref.text, base, change);
    // Inside a link already, the text stays plain: Word allows no link within a link.
    if (base.style === 'Hyperlink') return label;
    const linked = this.run(ref.text, { ...base, style: 'Hyperlink' }, change);
    const link = this.hyperlink(ref.url, linked);
    return link === linked ? label : link;
  }

  /** Whether `href` becomes a live link in Word; text of any other link is written plain. */
  private live(href: string): boolean {
    if (href.startsWith('#')) return this.bookmarks.has(decodeEscapes(href.slice(1)).toLowerCase());
    // Only web and mail links stay live: a `file:`, `javascript:` or app-handler link in a shared doc
    // must not become something to click in Word.
    return isExternal(href) && /^(?:https?:|mailto:)/i.test(href);
  }

  private hyperlink(href: string, children: ParagraphChild[]): ParagraphChild[] {
    if (!this.live(href)) return children;
    if (href.startsWith('#')) {
      const anchor = this.bookmarks.get(decodeEscapes(href.slice(1)).toLowerCase())!;
      return [new InternalHyperlink({ anchor, children })];
    }
    return [new ExternalHyperlink({ link: href, children })];
  }

  /** One inline node, after the comment markers that come before it. */
  private async inline(node: PMNode, pos: number, base: IRunOptions): Promise<ParagraphChild[]> {
    const markers = this.flush(pos);
    pushAll(markers, await this.inlineRuns(node, pos, base));
    return markers;
  }

  private async inlineRuns(
    node: PMNode,
    pos: number,
    base: IRunOptions,
  ): Promise<ParagraphChild[]> {
    const attrs = node.attrs ?? {};
    // A line break, note marker or formula that is itself a suggestion follows the mode like text.
    if (node.type !== 'text' && this.hidden(node.marks)) return [];
    const change = this.inlineChange(node);
    switch (node.type) {
      case 'text':
        return this.text(node, pos, base);
      case 'hardBreak':
        return [this.breakRun(base, change)];
      case 'footnoteRef': {
        const label = String(attrs.label);
        const key = normalizeLabel(label);
        const id = this.noteIds.get(key);
        if (id === undefined) return this.run(`[${label}]`, { ...base, superScript: true }, change);
        // Word expects one reference per footnote, and none inside a note: a note cited again, or
        // from another note, gets its number, styled alike.
        if (this.cited.has(id) || this.inNote || !this.realRefs.has(node))
          return this.run(
            String(id),
            { ...base, style: 'FootnoteReference', superScript: true },
            change,
          );
        this.cited.add(id);
        return this.revised(change, [new FootnoteReferenceRun(id)]);
      }
      case 'inlineMath':
        return this.formula(String(attrs.latex ?? ''), false, base, change);
      case 'rawInline': {
        const source = String(attrs.source ?? '');
        const img = source.match(/^!\[([^\]]*)\]\(\s*<?([^)\s>]+)/);
        if (img) return this.inlineImage(img[2]!, img[1]!, img[1] || img[2]!, base, change);
        if (attrs.format === 'html') {
          // A `<br>` is a line break, as in a table cell, and an `<img>` a picture, as a Markdown
          // image is; other inline tags are left out.
          const sole = soleTag(source);
          if (sole === 'br') return [this.breakRun(base, change)];
          if (sole !== 'img') return [];
          const { src, alt } = imgAttrs(source.trim());
          return this.inlineImage(src, alt, alt || src, base, change);
        }
        const ref = this.refLink(source);
        if (ref?.image)
          return this.inlineImage(ref.url, ref.text, ref.text || ref.url, base, change);
        if (ref) return this.refLinkRuns(ref, base, change);
        return this.run(source, base, change);
      }
      default:
        return [];
    }
  }

  /** A picture in a line of text, or `label` in italics when it cannot be drawn (nothing when empty). */
  private async inlineImage(
    src: string,
    alt: string,
    label: string,
    base: IRunOptions,
    change: PMMark | undefined,
  ): Promise<ParagraphChild[]> {
    const run = await this.imageRun(src, alt, this.indentTw);
    if (run) return this.revised(change, [run]);
    return label ? this.run(label, { ...base, italics: true }, change) : [];
  }

  /** Runs that are not text (a note reference, a picture) inside a tracked insertion or deletion. */
  private revised(change: PMMark | undefined, runs: ParagraphChild[]): ParagraphChild[] {
    if (!change) return runs;
    const tag = change.type === 'suggestionDelete' ? 'w:del' : 'w:ins';
    return [new Revision(tag, this.revision(change), runs) as unknown as ParagraphChild];
  }

  /** In tracked mode, the suggestion an inline atom carries, or the one its block carries. */
  private inlineChange(node: PMNode): PMMark | undefined {
    if (this.mode !== 'tracked') return undefined;
    return markOf(node, 'suggestionInsert') ?? markOf(node, 'suggestionDelete') ?? this.blockChange;
  }

  /**
   * The paragraph mark of a paragraph that is a tracked change as a whole, inserted or deleted with
   * its text, so that accepting a deletion (or rejecting an insertion) removes the paragraph itself
   * and not only its text.
   */
  private paraMark(change: PMMark | undefined): IParagraphOptions {
    if (!change || this.mode !== 'tracked') return {};
    const rev = this.revision(change);
    return { run: change.type === 'suggestionDelete' ? { deletion: rev } : { insertion: rev } };
  }

  /** The suggestion every piece of text in a text block carries, when they all carry one kind. */
  private wholeChange(node: PMNode): PMMark | undefined {
    if (this.blockChange || this.mode !== 'tracked') return undefined;
    let found: PMMark | undefined;
    let whole = true;
    walk(node, (c) => {
      if (c.type !== 'text' || !c.text) return;
      const m = markOf(c, 'suggestionInsert') ?? markOf(c, 'suggestionDelete');
      if (!m || (found && found.type !== m.type)) whole = false;
      else found ??= m;
    });
    return whole ? found : undefined;
  }

  /** A table row inserted or deleted as a whole, for a row (or chart) that is a suggestion. */
  private rowRevision(change: PMMark | undefined) {
    if (!change) return {};
    const rev = this.revision(change);
    return change.type === 'suggestionDelete' ? { deletion: rev } : { insertion: rev };
  }

  /** Revision properties for a tracked change; a missing or bad date falls back to now. */
  private revision(change: PMMark) {
    const date = new Date(String(change.attrs?.createdAt ?? ''));
    return {
      id: this.revisionId++,
      author: authorName(change),
      date: (Number.isNaN(date.getTime()) ? new Date() : date).toISOString(),
    };
  }

  /** A text node, split where comment ranges start or end inside it. */
  private text(node: PMNode, pos: number, base: IRunOptions): ParagraphChild[] {
    if (this.hidden(node.marks)) return this.flush(pos);
    const text = node.text ?? '';
    const opts: IRunOptions = { ...base, ...runFormat(node.marks ?? []) };
    // Text of a block suggested whole is tracked like text with its own mark.
    const change = this.inlineChange(node);
    const lines = base.font === MONO;
    // The markers are in order, so the places they cut this text are the ones from the next marker
    // on, up to its end.
    const cuts: number[] = [];
    for (let k = this.nextMarker; k < this.markers.length; k++) {
      const o = this.markers[k]!.pos - pos;
      if (o >= text.length) break;
      if (o > 0 && o !== cuts.at(-1)) cuts.push(o);
    }
    cuts.push(text.length);
    const out: ParagraphChild[] = [];
    let at = 0;
    for (const cut of cuts) {
      pushAll(out, this.flush(pos + at));
      const piece = text.slice(at, cut);
      if (piece) pushAll(out, this.run(piece, opts, change, lines));
      at = cut;
    }
    return out;
  }

  /** Runs of text, as a tracked change when `change` is given; `lines` keeps its line breaks. */
  private run(
    text: string,
    opts: IRunOptions,
    change: PMMark | undefined,
    lines = false,
  ): ParagraphChild[] {
    const parts = lines ? text.split('\n') : [text];
    const runs: ParagraphChild[] = [];
    parts.forEach((line, i) => {
      const o: IRunOptions = { ...opts, text: line, ...(i > 0 ? { break: 1 } : {}) };
      runs.push(this.changedRun(o, change));
    });
    return runs;
  }

  /** A formula of Word's own, or its LaTeX where that cannot be read. */
  private formula(
    latex: string,
    display: boolean,
    base: IRunOptions,
    change: PMMark | undefined,
  ): ParagraphChild[] {
    const parts = wordMath(latex, display);
    if (!parts) return this.run(latex, { ...base, font: MATH }, change);
    const content = this.revised(change, parts as unknown as ParagraphChild[]);
    return [
      mathElement(content as unknown as XmlComponent[], display) as unknown as ParagraphChild,
    ];
  }

  /** A line break, as a tracked change when `change` is given. */
  private breakRun(base: IRunOptions, change: PMMark | undefined): ParagraphChild {
    return change
      ? this.changedRun({ ...base, break: 1, text: '' }, change)
      : new TextRun({ ...base, break: 1 });
  }

  /** One run, inserted or deleted as `change` says, or plain without one. */
  private changedRun(o: IRunOptions, change: PMMark | undefined): ParagraphChild {
    if (!change) return new TextRun(o);
    const rev = this.revision(change);
    return change.type === 'suggestionDelete'
      ? new DeletedTextRun({ ...o, ...rev })
      : new InsertedTextRun({ ...o, ...rev });
  }
}

class RevisionAttributes extends XmlAttributeComponent<{
  id: number;
  author: string;
  date: string;
}> {
  protected override readonly xmlKeys = { id: 'w:id', author: 'w:author', date: 'w:date' };
}

/**
 * A picture turned a quarter, whose effect extent makes the line hold it at its turned size. The
 * library writes a zero effect extent for every picture, so this one sets it as it is written.
 */
class TurnedImageRun extends ImageRun {
  constructor(
    options: ConstructorParameters<typeof ImageRun>[0],
    private readonly effect: { t: number; r: number; b: number; l: number } | undefined,
  ) {
    super(options);
  }

  override prepForXml(context: Parameters<ImageRun['prepForXml']>[0]) {
    const out = super.prepForXml(context);
    const effect = this.effect;
    if (!effect) return out;
    const visit = (o: unknown) => {
      if (Array.isArray(o)) o.forEach(visit);
      else if (o && typeof o === 'object') {
        const rec = o as Record<string, unknown>;
        if ('wp:effectExtent' in rec) rec['wp:effectExtent'] = { _attr: { ...effect } };
        else Object.values(rec).forEach(visit);
      }
    };
    visit(out);
    return out;
  }
}

/** A `w:ins` or `w:del` around runs of any kind, which the library's text-only classes cannot hold. */
class Revision extends XmlComponent {
  constructor(
    tag: 'w:ins' | 'w:del',
    rev: { id: number; author: string; date: string },
    runs: ParagraphChild[],
  ) {
    super(tag);
    this.root.push(new RevisionAttributes(rev));
    for (const run of runs) this.root.push(run);
  }
}

function runFormat(marks: PMMark[]): IRunOptions {
  const o: Record<string, unknown> = {};
  for (const m of marks) {
    if (m.type === 'bold') o.bold = true;
    else if (m.type === 'italic') o.italics = true;
    else if (m.type === 'strike') o.strike = true;
    else if (m.type === 'highlight') o.highlight = 'yellow';
    else if (m.type === 'code') {
      o.font = MONO;
      o.shading = { type: ShadingType.CLEAR, fill: CODE_FILL, color: 'auto' };
    }
  }
  return o as IRunOptions;
}

function levels(make: (level: number) => Partial<ILevelsOptions>): ILevelsOptions[] {
  return Array.from({ length: 9 }, (_, level) => ({
    level,
    alignment: AlignmentType.LEFT,
    style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
    ...make(level),
  }));
}

/** The size of a node in ProseMirror positions, kept once known: blocks ask it at every depth. */
function nodeSize(node: PMNode): number {
  if (node.type === 'text') return node.text?.length ?? 0;
  if (!node.content) return isLeaf(node) ? 1 : 2;
  let size = SIZES.get(node);
  if (size === undefined) {
    size = 2 + node.content.reduce((n, c) => n + nodeSize(c), 0);
    SIZES.set(node, size);
  }
  return size;
}

const SIZES = new WeakMap<PMNode, number>();

/**
 * The index of the first range in `ranges` (in order, none inside another) whose end is at or after
 * `pos` (past `pos` when `open`, for ranges whose end is not part of them); `ranges.length` if none.
 */
function firstEndingAfter(ranges: [number, number][], pos: number, open: 0 | 1): number {
  let lo = 0;
  let hi = ranges.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ranges[mid]![1] - open < pos) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function isLeaf(node: PMNode): boolean {
  return !isTextBlock(node.type);
}

/** Whether a block starts in a script that runs from right to left, which is how the page shows it too. */
function isRtl(node: PMNode): boolean {
  return isRightToLeft(plainText(node)) === true;
}

const inScript = (node: PMNode, run?: IRunOptions): IRunOptions | undefined =>
  isRtl(node) ? { ...run, rightToLeft: true } : run;

function alignment(align: unknown) {
  if (align === 'center') return AlignmentType.CENTER;
  if (align === 'right') return AlignmentType.RIGHT;
  return undefined;
}

/**
 * Even column widths in twips for a table of `count` columns in `width` twips. Given here, the
 * library need not count the columns itself, which it does with a spread that overflows on a long
 * table.
 */
function columns(count: number, width: number): number[] {
  const each = Math.max(1, Math.floor(width / Math.max(1, count)));
  return Array.from({ length: Math.max(1, count) }, () => each);
}

/** About how wide a letter of a table is, and the room beside the words of a cell. */
const LETTER_TW = 125;
const CELL_TW = 260;

/**
 * Column widths for a table's words: even ones where every word fits, and otherwise each column gets
 * room for its longest word first, and then a share of the rest by how much it has to say. With no
 * room for every word, the letters are smaller too: `size` is in half points, 22 being the usual one.
 */
function columnsFor(rows: readonly PMNode[], width: number): { widths: number[]; size?: number } {
  const count = rows.reduce((n, row) => Math.max(n, row.content?.length ?? 0), 0);
  const even = columns(count, width);
  const least = even.map(() => 0);
  const most = even.map(() => 0);
  for (const row of rows)
    (row.content ?? []).forEach((cell, i) => {
      const text = plainText(cell).trim();
      const word = text.split(/\s+/).reduce((n, w) => Math.max(n, w.length), 0);
      // A long address is broken, and takes no room from the others.
      least[i] = Math.max(least[i]!, Math.min(word, 24) * LETTER_TW + CELL_TW);
      most[i] = Math.max(most[i]!, Math.min(text.length, 60) * LETTER_TW + CELL_TW);
    });
  const needed = least.reduce((a, b) => a + b, 0);
  if (least.every((w, i) => w <= even[i]!)) return { widths: even };
  if (needed > width) {
    const share = width / needed;
    return {
      widths: least.map((w) => Math.floor(w * share)),
      size: Math.max(12, Math.floor(22 * share)),
    };
  }
  const wants = most.map((w, i) => Math.max(0, w - least[i]!));
  const all = wants.reduce((a, b) => a + b, 0);
  const rest = width - needed;
  return {
    widths: least.map((w, i) => Math.floor(w + rest * (all ? wants[i]! / all : 1 / count))),
  };
}

/** Left indent of a paragraph in a container; a numbered one hangs its number as the level does. */
function indentOf(ctx: Ctx): { left: number; hanging?: number } {
  return ctx.numbering ? { left: ctx.indent, hanging: HANGING } : { left: ctx.indent };
}

/** A block that holds no positions inside it: its comment ranges end at its last position. */
function isBlockAtom(node: PMNode): boolean {
  return node.type !== 'text' && !node.content && isLeaf(node);
}

function isParagraph(b: Block): b is Paragraph {
  return b instanceof Paragraph;
}

const ENTITIES: Record<string, string> = {
  nbsp: ' ',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  amp: '&',
  copy: '©',
  reg: '®',
  trade: '™',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  laquo: '«',
  raquo: '»',
  bull: '•',
  middot: '·',
  deg: '°',
  times: '×',
  divide: '÷',
  plusmn: '±',
  euro: '€',
  pound: '£',
  yen: '¥',
  cent: '¢',
  sect: '§',
  para: '¶',
  shy: '',
};

/** One entity as its character, or as written when it names none. */
function decodeEntity(whole: string, name: string): string {
  if (name[0] === '#') {
    const hex = name[1] === 'x' || name[1] === 'X';
    const code = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
    const ok =
      Number.isFinite(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
    return ok ? xmlSafe(String.fromCodePoint(code)) : '\uFFFD';
  }
  // Own keys only, so `&constructor;` is not read from Object.prototype.
  if (Object.hasOwn(ENTITIES, name)) return ENTITIES[name]!;
  const lower = name.toLowerCase();
  return Object.hasOwn(ENTITIES, lower) ? ENTITIES[lower]! : whole;
}

/** The name of the one opening tag `source` holds, as the copy reads tags, or null. */
function soleTag(source: string): string | null {
  const tokens = tokenizeHtml(source.trim());
  if (tokens.length !== 1 || !tokens[0]!.tag) return null;
  const { name, close } = tagName(tokens[0]!.text);
  return close ? null : name;
}

/** A reference link or image as raw Markdown: `[text][ref]`, `[text][]`, `[text]`, `![alt][ref]`. */
const REF_LINK = /^(!?)\[([^\]]*)\](?:\[([^\]]*)\])?$/;

/** Stands in for a picture while raw HTML is turned to text; input text cannot hold it. */
const IMG_MARK = '\u0000';

/** The `src` and `alt` of an `<img>` tag, read in one pass. */
function imgAttrs(tag: string): { src: string; alt: string } {
  const out = new Map<string, string>();
  let i = 4;
  const n = tag.length;
  const space = (c: string) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';
  while (i < n) {
    while (i < n && (space(tag[i]!) || tag[i] === '/')) i++;
    if (i >= n || tag[i] === '>') break;
    let name = '';
    while (i < n && !space(tag[i]!) && tag[i] !== '=' && tag[i] !== '>' && tag[i] !== '/')
      name += tag[i++];
    while (i < n && space(tag[i]!)) i++;
    let value = '';
    if (tag[i] === '=') {
      i++;
      while (i < n && space(tag[i]!)) i++;
      const q = tag[i];
      if (q === '"' || q === "'") {
        const close = tag.indexOf(q, i + 1);
        const stop = close < 0 ? n : close;
        value = tag.slice(i + 1, stop);
        i = stop + 1;
      } else {
        while (i < n && !space(tag[i]!) && tag[i] !== '>') value += tag[i++];
      }
    }
    const key = name.toLowerCase();
    if (key && !out.has(key)) out.set(key, value);
  }
  const decode = (v: string) =>
    v.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, decodeEntity).trim();
  return { src: decode(out.get('src') ?? ''), alt: decode(out.get('alt') ?? '') };
}

/**
 * A block atom as one line of text, for parts that hold only text: a picture by its alt text, a
 * formula by its LaTeX, a chart by its title, an embed by the notice the body shows.
 */
function atomText(n: PMNode): { text: string; opts: IRunOptions } | null {
  const a = n.attrs ?? {};
  const quiet: IRunOptions = { italics: true, color: QUIET };
  switch (n.type) {
    case 'image':
    case 'diagram': {
      const alt = String(a.alt ?? '');
      return { text: `Image: ${alt || String(a.src ?? '') || 'not available'}`, opts: quiet };
    }
    case 'blockMath':
      return { text: String(a.latex ?? ''), opts: { font: MATH } };
    case 'chart':
      return { text: `Chart: ${String(a.title || a.src || 'untitled')}`, opts: quiet };
    case 'embed': {
      const what = String(a.title || a.src || 'an embedded page');
      if (a.kind) return { text: leftOut(a), opts: quiet };
      return { text: `Embedded page: ${what}. Open the document to see it.`, opts: quiet };
    }
    case 'horizontalRule':
      return { text: '———', opts: { color: QUIET } };
    case 'rawBlock': {
      const source = String(a.source ?? '');
      const text = a.format === 'html' ? stripTags(source) : scanRefDefs(source).rest;
      const line = text.replace(/\s+/g, ' ').trim();
      return line ? { text: line, opts: {} } : null;
    }
    default:
      return null;
  }
}

function stripTags(html: string): string {
  // Comments, and style and script bodies, hold no text: they go, read as the HTML copy reads them.
  // Tags are read as the copy reads them too, so a `>` inside a quoted value does not end one.
  let text = '';
  for (const t of htmlTokens(html)) {
    if (!t.tag) {
      text += t.text;
      continue;
    }
    const { name, close } = tagName(t.text);
    if (!close && name === 'br') text += '\n';
    else if (close && /^(?:p|div|li|tr|h[1-6])$/.test(name)) text += '\n\n';
  }
  return (
    text
      // One pass, so `&amp;lt;` stays `&lt;` as a browser shows it.
      .replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, decodeEntity)
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  );
}

/**
 * The doc with every node in the shape the writer expects: attrs an object, content and marks arrays,
 * text a string. Live documents always are; a doc assembled from hand-edited data may not be.
 */
function cleanNode(node: unknown): PMNode | null {
  if (!node || typeof node !== 'object') return null;
  const n = node as Record<string, unknown>;
  if (typeof n.type !== 'string') return null;
  const out: PMNode = { type: n.type };
  if (n.attrs && typeof n.attrs === 'object' && !Array.isArray(n.attrs)) {
    const attrs = { ...(n.attrs as Record<string, unknown>) };
    // A suggestion is an object with a kind, or nothing.
    if ('suggestion' in attrs && (!attrs.suggestion || typeof attrs.suggestion !== 'object')) {
      attrs.suggestion = null;
    }
    out.attrs = attrs;
  }
  if (typeof n.text === 'string') out.text = n.text;
  if (Array.isArray(n.marks)) {
    out.marks = n.marks
      .filter(
        (m): m is Record<string, unknown> =>
          !!m && typeof m === 'object' && typeof m.type === 'string',
      )
      .map((m) => ({
        type: m.type as string,
        ...(m.attrs && typeof m.attrs === 'object'
          ? { attrs: m.attrs as Record<string, unknown> }
          : {}),
      }));
  }
  if (Array.isArray(n.content)) {
    out.content = n.content.map(cleanNode).filter((c): c is PMNode => c !== null);
  }
  return out;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/**
 * Threads as read from hand-editable side files: any field may be missing or of the wrong type, so
 * each one is read defensively and a thread or comment that cannot be shown is left out.
 */
function normalizeThreads(threads: unknown): CommentThread[] {
  if (!Array.isArray(threads)) return [];
  const out: CommentThread[] = [];
  for (const t of threads as unknown[]) {
    if (!t || typeof t !== 'object') continue;
    const r = t as Record<string, unknown>;
    const a = (r.anchor && typeof r.anchor === 'object' ? r.anchor : {}) as Record<string, unknown>;
    const comments = (Array.isArray(r.comments) ? r.comments : [])
      .filter((c): c is Record<string, unknown> => !!c && typeof c === 'object')
      .map((c) => {
        const author = (c.author && typeof c.author === 'object' ? c.author : {}) as Record<
          string,
          unknown
        >;
        return {
          id: str(c.id),
          threadId: str(c.threadId) || str(r.id),
          author: {
            kind: author.kind === 'claude' ? 'claude' : 'person',
            name: author.kind === 'claude' ? AI : str(author.name) || 'Unknown',
          },
          body: str(c.body),
          createdAt: str(c.createdAt),
        } as CommentThread['comments'][number];
      });
    if (comments.length === 0) continue;
    out.push({
      id: str(r.id),
      // As the canvas reads side files: only an explicit `resolved` closes a thread.
      status: r.status === 'resolved' ? 'resolved' : 'open',
      anchor: {
        quote: str(a.quote),
        prefix: str(a.prefix),
        suffix: str(a.suffix),
        ...partField(a.part),
      },
      comments,
    });
  }
  return out;
}

/** A diagram part read from a side file, kept only when it names a diagram and a part. */
function partField(part: unknown): { part?: { diagram: string; name: string; text?: string } } {
  if (!part || typeof part !== 'object') return {};
  const p = part as Record<string, unknown>;
  if (typeof p.diagram !== 'string' || typeof p.name !== 'string') return {};
  return {
    part: {
      diagram: p.diagram,
      name: p.name,
      ...(typeof p.text === 'string' ? { text: p.text } : {}),
    },
  };
}

function initials(name: string): string {
  // By code point: half of an emoji's surrogate pair is not a character XML can hold.
  const letters = name
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => [...w][0]!.toUpperCase());
  return [...letters.join('')].slice(0, 3).join('');
}

/** Appends in a loop: spreading a very long array into `push` overflows the call stack. */
function pushAll<T>(target: T[], items: readonly T[]): void {
  for (const item of items) target.push(item);
}

/**
 * Text with the characters XML 1.0 cannot hold replaced: C0 controls other than tab, newline and
 * carriage return become a space, lone surrogates and U+FFFE/U+FFFF become U+FFFD. Each
 * replacement has the length of what it replaces.
 */
export function xmlSafe(text: string): string {
  return text.replace(XML_UNSAFE, (c) => (c.charCodeAt(0) < 0x20 ? ' ' : '\uFFFD'));
}

const XML_UNSAFE = new RegExp(
  '[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\uFFFE\\uFFFF]' +
    '|[\\uD800-\\uDBFF](?![\\uDC00-\\uDFFF])|(?<![\\uD800-\\uDBFF])[\\uDC00-\\uDFFF]',
  'g',
);

/** Every string in a value made XML-safe, keys included; other values as they are. */
function xmlSafeDeep<T>(value: T): T {
  if (typeof value === 'string') return xmlSafe(value) as T;
  if (Array.isArray(value)) return value.map((v) => xmlSafeDeep(v)) as T;
  if (value && typeof value === 'object' && !(value instanceof Uint8Array)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[xmlSafe(k)] = xmlSafeDeep(v);
    return out as T;
  }
  return value;
}

function authorName(mark: PMMark): string {
  const a = mark.attrs?.author;
  if (a && typeof a === 'object' && 'name' in a)
    return (a as Author).kind === 'claude' ? AI : String((a as { name: unknown }).name);
  return a === 'claude' || !a ? AI : String(a);
}

/** The size and type of an image, or null when its bytes cannot be read. */
function safeInfo(data: Uint8Array): ImageInfo | null {
  try {
    return imageInfo(data);
  } catch {
    return null;
  }
}
