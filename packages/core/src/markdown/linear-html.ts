import { htmlText } from 'micromark-core-commonmark';
import type { Code, Construct, Extension, State, TokenizeContext } from 'micromark-util-types';
import type { Processor } from 'unified';

/*
 * Inline HTML that never closes makes micromark's parse quadratic: every `<!--` (or `<?`, `<!X`,
 * `<![CDATA[`) without its closer scans to the end of the paragraph, and the next one scans the same
 * text again. A pasted 44 KB paragraph took seconds, and the studio serves the editor and Claude from
 * one process.
 *
 * This wraps micromark's own `htmlText` and remembers, per parse, where a scan for each kind of
 * opener reached the end of its text without finding the closer. A later opener of the same kind
 * inside that stretch cannot close either (its search covers a part of the same text), so it fails at
 * once, which is what the full scan would have found. Everything else is micromark's own code.
 */

type Kind = 'comment' | 'cdata' | 'instruction' | 'declaration';

/** Each kind's latest scan that ran out of text: from the opener to where its text ended. */
type Misses = Map<Kind, { from: number; to: number }>;

const missesByParser = new WeakMap<object, Misses>();

const LT = 60;
const BANG = 33;
const DASH = 45;
const QUESTION = 63;
const BRACKET = 91;
const CDATA = '[CDATA[';

/** What the opener read so far is, once it is certain; undefined while it could still be several. */
function classify(codes: Code[]): Kind | 'tag' | undefined {
  if (codes.length < 2) return undefined;
  const second = codes[1];
  if (second === QUESTION) return 'instruction';
  if (second !== BANG) return 'tag';
  if (codes.length < 3) return undefined;
  const third = codes[2];
  if (third === DASH) return codes.length < 4 ? undefined : codes[3] === DASH ? 'comment' : 'tag';
  if (third === BRACKET) {
    for (let i = 0; i < CDATA.length && i + 2 < codes.length; i++) {
      if (codes[i + 2] !== CDATA.charCodeAt(i)) return 'tag';
    }
    return codes.length < CDATA.length + 2 ? undefined : 'cdata';
  }
  const isAlpha =
    typeof third === 'number' && ((third >= 65 && third <= 90) || (third >= 97 && third <= 122));
  return isAlpha ? 'declaration' : 'tag';
}

function tokenizeLinearHtmlText(
  this: TokenizeContext,
  effects: Parameters<NonNullable<Construct['tokenize']>>[0],
  ok: State,
  nok: State,
): State {
  let misses = missesByParser.get(this.parser);
  if (!misses) {
    misses = new Map();
    missesByParser.set(this.parser, misses);
  }
  const memo = misses;
  const from = this.now().offset;
  const codes: Code[] = [];
  let kind: Kind | 'tag' | undefined;
  let done = false;

  const okWrapped: State = (code) => {
    done = true;
    return ok(code);
  };
  const nokWrapped: State = (code) => {
    done = true;
    // Ran out of text before the closer: remember the stretch for later openers of this kind.
    if (code === null && kind && kind !== 'tag') memo.set(kind, { from, to: this.now().offset });
    return nok(code);
  };

  const wrap =
    (state: State): State =>
    (code) => {
      if (kind === undefined) codes.push(code);
      const next = state(code);
      if (done || !next) return next;
      if (kind === undefined) {
        kind = classify(codes);
        if (kind && kind !== 'tag') {
          const miss = memo.get(kind);
          if (miss && from > miss.from && from < miss.to) {
            done = true;
            return nok;
          }
        }
      }
      return wrap(next);
    };

  const inner = htmlText.tokenize.call(this, effects, okWrapped, nokWrapped);
  return wrap(inner);
}

const linearHtmlText: Construct = {
  name: 'htmlTextLinear',
  tokenize: tokenizeLinearHtmlText,
  add: 'after',
};

/** The micromark extension: micromark's `htmlText`, without the quadratic rescans. */
export const linearHtmlTextExtension: Extension = {
  text: { [LT]: linearHtmlText },
  disable: { null: ['htmlText'] },
};

/** The remark plugin that installs {@link linearHtmlTextExtension}. */
export function remarkLinearHtml(this: Processor): void {
  const data = this.data() as { micromarkExtensions?: Extension[] };
  (data.micromarkExtensions ??= []).push(linearHtmlTextExtension);
}
