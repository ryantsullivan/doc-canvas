import {
  authorName,
  findAnchor,
  indexText,
  type CommentThread,
  type FactView,
  type PMNode,
  type SuggestionMeta,
} from '@doc-canvas/core';
import { findLocalPaths, findSecrets, redactText, type SecretHit } from './secrets.js';
import { commentEnd, tagEnd, tagName, tokenizeHtml } from './sanitize.js';
import {
  decodeEscapes,
  docAnchors,
  isExternal,
  isTextBlock,
  markOf,
  plainText,
  resolveRepoPath,
  splitHref,
  walk,
  type NodePath,
} from './walk.js';

export type CheckRule =
  | 'broken-link'
  | 'missing-alt'
  | 'open-suggestion'
  | 'open-comment'
  | 'changed-source'
  | 'no-source'
  | 'secret'
  | 'local-path';

export type Severity = 'error' | 'warning' | 'info';

export interface Finding {
  rule: CheckRule;
  severity: Severity;
  /** One plain sentence for the person or for Claude. */
  message: string;
  /** Child indices from the doc root to the node it is about; `[]` for the frontmatter or the doc. */
  at: NodePath;
  /** A short piece of the text it is about, so it can be found again. Secrets are redacted. */
  quote: string;
  /** The link, image source or path involved, when there is one. */
  target?: string;
  /** The suggestion or comment thread id, for `open-suggestion` and `open-comment`. */
  ref?: string;
}

export interface CheckInput {
  doc: PMNode;
  frontmatter?: string | null;
  /** The doc's POSIX path relative to the repo root, such as `docs/prd.md`. */
  path: string;
  /** Open suggestions in the live doc; any suggestion mark in `doc` counts too. */
  suggestions?: SuggestionMeta[];
  threads?: CommentThread[];
  /** What is known of the sources of its facts. */
  facts?: FactView[];
  /**
   * Whether a repo-relative path exists, as a file or a folder (`[docs](./)` links to a folder).
   * Without it, relative links are not checked.
   */
  exists?: (repoPath: string) => boolean;
  /**
   * The anchors of another doc in the repo (its {@link docAnchors}), for links such as `other.md#risks`. Return
   * `undefined` when the file is not a doc or cannot be read; its anchors are then not checked.
   */
  anchorsOf?: (repoPath: string) => string[] | undefined;
}

export interface CheckResult {
  /** True when nothing would block an export: no findings of severity `error`. */
  ok: boolean;
  findings: Finding[];
  /** One line, such as "2 problems and 1 warning" or "No problems found". */
  summary: string;
}

const SEVERITY_ORDER: Record<Severity, number> = { error: 0, warning: 1, info: 2 };

/**
 * Checks a doc before it is exported or shared: broken relative links and anchors, images and diagrams
 * without alt text, open suggestions and comments, and secrets or local paths anywhere in it.
 */
export function check(input: CheckInput): CheckResult {
  const { doc, path } = input;
  const findings: Finding[] = [];
  const seen = new Set<string>();
  /** The parts of each message that came from the doc; only those are masked, not the wording. */
  const vars = new WeakMap<Finding, string[]>();
  /** Adds a finding once. Secrets are masked in all of them at the end: findings are printed. */
  const add = (f: Finding, key = '', parts: string[] = []) => {
    const id = [f.rule, f.at.join('.'), f.quote, f.target ?? '', f.ref ?? '', key].join('\u0000');
    if (seen.has(id)) return;
    seen.add(id);
    findings.push(f);
    vars.set(f, parts);
  };
  const ownSlugs = new Set(docAnchors(doc));
  /** Other docs' anchors, read once per doc. */
  const otherAnchors = new Map<string, Set<string> | undefined>();
  const anchorsOf = (target: string) => {
    if (!otherAnchors.has(target)) {
      const list = input.anchorsOf?.(target);
      otherAnchors.set(target, list && new Set(list));
    }
    return otherAnchors.get(target);
  };
  const suggestionIds = new Set<string>();
  /** Reports a suggestion once, however many places it is seen. */
  const openSuggestion = (id: string, reason: string, at: NodePath, quote: string) => {
    if (suggestionIds.has(id)) return;
    suggestionIds.add(id);
    add(
      {
        rule: 'open-suggestion',
        severity: 'warning',
        message: suggestionMessage(reason),
        at,
        quote,
        ref: id,
      },
      '',
      [reason],
    );
  };
  const secret = (hit: SecretHit, message: string, at: NodePath, key: string, ref?: string) =>
    add(
      {
        rule: 'secret',
        severity: hit.severity,
        message,
        at,
        quote: hit.redacted,
        ...(ref === undefined ? {} : { ref }),
      },
      key,
    );

  const checkLink = (href: string, at: NodePath, quote: string, kind: 'link' | 'image') => {
    if (!href) return;
    // `ghp%5F…` in a link is a token once decoded, wherever the link was written.
    const decoded = decodeEscapes(href);
    if (decoded !== href) scan(decoded, at, false);
    // `/home/x.md` may be a folder at the repo root: it is a local path only when the repo lacks it.
    const local =
      /^[A-Za-z]:[\\/]|^\\\\/.test(href) ||
      (findLocalPaths(href).some((p) => p.index === 0) &&
        !(
          href.startsWith('/') && input.exists?.(resolveRepoPath(path, splitHref(href).path) ?? '')
        ));
    if (local) {
      add({
        rule: 'local-path',
        severity: 'error',
        message: `The ${kind} points at a file on this computer, which nobody else can open.`,
        at,
        quote,
        target: href,
      });
      return;
    }
    if (isExternal(href)) return;
    const { path: rel, hash } = splitHref(href);
    // A bare `#part` is a link into this doc.
    const target = rel ? resolveRepoPath(path, rel) : path;
    if (target === null) {
      add({
        rule: 'broken-link',
        severity: 'error',
        message: `The ${kind} points outside the repository.`,
        at,
        quote,
        target: href,
      });
      return;
    }
    if (target === path) {
      // The doc being checked is read live, not from the file, which may not be saved yet.
      if (hash && !hasAnchor(ownSlugs, hash)) {
        add(
          {
            rule: 'broken-link',
            severity: 'error',
            message: `No heading in this document matches #${hash}.`,
            at,
            quote,
            target: href,
          },
          '',
          [hash],
        );
      }
      return;
    }
    // `../` from a top-level folder, or `/`: the repo root, which exists.
    if (target === '' || !input.exists) return;
    if (!input.exists(target)) {
      add(
        {
          rule: 'broken-link',
          severity: 'error',
          message: `The ${kind} points at ${target}, which does not exist.`,
          at,
          quote,
          target: href,
        },
        '',
        [target],
      );
      return;
    }
    const anchors = hash ? anchorsOf(target) : undefined;
    if (hash && anchors && !hasAnchor(anchors, hash)) {
      add(
        {
          rule: 'broken-link',
          severity: 'error',
          message: `${target} has no heading that matches #${hash}.`,
          at,
          quote,
          target: href,
        },
        '',
        [target, hash],
      );
    }
  };

  /** `hits` is `findSecrets(text)`, when the caller has it already. */
  const scan = (text: string, at: NodePath, paths = true, hits = findSecrets(text)) => {
    for (const hit of hits) {
      secret(
        hit,
        hit.severity === 'error'
          ? `This looks like ${article(hit.name)} ${hit.name}. Remove it before sharing the document.`
          : `This may be ${article(hit.name)} ${hit.name}. Check it before sharing the document.`,
        at,
        // Two tokens that redact alike are still two findings; one token seen twice is one.
        text.slice(hit.index, hit.end),
      );
    }
    for (const hit of paths ? findLocalPaths(text) : []) {
      add({
        rule: 'local-path',
        severity: 'warning',
        message:
          'This is a path on this computer; it may reveal a user name and means nothing to readers.',
        at,
        quote: hit.path,
      });
    }
  };

  const missingAlt = (at: NodePath, src: string, label = 'image') =>
    add({
      rule: 'missing-alt',
      severity: 'warning',
      message: `This ${label} has no alt text, so screen readers and the plain file cannot describe it.`,
      at,
      quote: src,
      ...(src ? { target: src } : {}),
    });

  /** Images and links written as raw Markdown or HTML, which the editor keeps as source. */
  const checkRaw = (raw: string, at: NodePath, format: 'markdown' | 'html' | 'embed') => {
    // Code, comments and script bodies are not links: `handlers[name](event)` must not read as
    // one, and commented-out markup is never seen. They are blanked first, in one pass.
    const source = blankHidden(raw, format === 'markdown');
    if (format === 'markdown') checkMarkdownLinks(source, at);
    checkTags(source, at, format === 'embed', format === 'markdown');
  };

  const checkMarkdownLinks = (source: string, at: NodePath) => {
    // A destination is `<anything but >>` or a run without spaces, as CommonMark reads it.
    // Reference images, `![alt][label]` and `![alt][]`: the definition's target is checked where
    // it is written; here only the alt text.
    for (const m of source.matchAll(/!\[([^[\]]*)\]\[([^[\]]*)\]/g)) {
      if (!m[1]?.trim()) missingAlt(at, m[2] || m[1] || '');
    }
    for (const m of source.matchAll(
      /!\[([^[\]]*)\]\(\s*(?:<([^<>]*)>|((?:[^()\s]|\([^()\s]*\))+))/g,
    )) {
      const dest = m[2] ?? m[3] ?? '';
      if (!m[1]?.trim()) missingAlt(at, dest);
      checkLink(dest, at, m[1] || dest, 'image');
    }
    // A linked image (a badge) is a link around an image: read the link with the image taken out.
    const links = source.replace(/!\[([^[\]]*)\]\([^()]*\)/g, (_m, alt: string) => alt || 'image');
    for (const m of links.matchAll(
      /(?<!!)\[([^[\]]*)\]\(\s*(?:<([^<>]*)>|((?:[^()\s]|\([^()\s]*\))+))/g,
    )) {
      const dest = m[2] ?? m[3] ?? '';
      checkLink(dest, at, m[1] || dest, 'link');
    }
    // Reference definitions, `[label]: target`.
    for (const m of source.matchAll(/^ {0,3}\[([^[\]]+)\]:\s*(?:<([^<>]*)>|(\S+))/gm)) {
      const dest = m[2] ?? m[3] ?? '';
      if (!m[1]!.startsWith('^')) checkLink(dest, at, m[1] ?? '', 'link');
    }
  };

  /**
   * `<img>` and `<a>` tags. An embedded page runs on its own origin, so its relative and `#part`
   * links point into that page, not the repo: there only links to this computer are reported.
   */
  const checkTags = (source: string, at: NodePath, embedded: boolean, markdown = false) => {
    const link = (href: string, quote: string, kind: 'link' | 'image') => {
      if (!embedded || findLocalPaths(href).some((p) => p.index === 0))
        checkLink(href, at, quote, kind);
    };
    // Tags are read as the copy reads them: a `>` inside a quoted value does not end one.
    // A tag that never ends spoils only itself: the tags after it are still read. In Markdown a tag
    // ends with its paragraph.
    for (const t of tokenizeHtml(source, { resume: true, paragraphs: markdown })) {
      if (!t.tag) continue;
      const { name: tag, close } = tagName(t.text);
      if (close || (tag !== 'img' && tag !== 'a')) continue;
      const inner = t.text.slice(tag.length + 1, -1);
      const attr = (name: keyof typeof ATTR) => inner.match(ATTR[name]);
      const value = (x: RegExpMatchArray | null) => (x ? (x[1] ?? x[2] ?? x[3] ?? '') : '');
      if (tag === 'img') {
        const src = value(attr('src'));
        const alt = attr('alt');
        // `alt=""` marks a decorative image on purpose; only a missing attribute is a problem.
        if (!alt) missingAlt(at, src);
        link(src, value(alt) || src, 'image');
      } else {
        const href = value(attr('href'));
        link(href, href, 'link');
      }
    }
  };

  if (input.frontmatter) scan(input.frontmatter, []);

  walk(doc, (node, at) => {
    const attrs = node.attrs ?? {};
    // Every attribute can carry a secret: alt text, titles, chart rows, embedded HTML, LaTeX. Sources
    // and link targets are checked for local paths as links instead.
    for (const [key, value] of Object.entries(attrs)) {
      if (typeof value !== 'string' || !value) continue;
      // Inline source and LaTeX are part of the text block's text, which is scanned whole.
      if (node.type === 'rawInline' && key === 'source') continue;
      if (node.type === 'inlineMath' && key === 'latex') continue;
      scan(value, at, key !== 'src' && key !== 'href');
    }
    // Block suggestions (a proposed image, code block, diagram…) live on the node, not in marks.
    const block = attrs.suggestion as { id?: unknown; reason?: unknown } | null | undefined;
    if (typeof block?.reason === 'string') scan(block.reason, at);
    if (block && typeof block.id === 'string') openSuggestion(block.id, '', at, '');
    switch (node.type) {
      case 'image':
      case 'diagram': {
        const src = String(attrs.src ?? '');
        const alt = String(attrs.alt ?? '').trim();
        if (!alt) missingAlt(at, src || String(attrs.id ?? ''), node.type);
        checkLink(src, at, alt || src, 'image');
        break;
      }
      case 'chart':
      case 'embed':
        if (attrs.src) checkLink(String(attrs.src), at, String(attrs.title || attrs.src), 'link');
        if (node.type === 'embed') checkRaw(String(attrs.html ?? ''), at, 'embed');
        break;
      case 'rawBlock':
      case 'rawInline':
        checkRaw(String(attrs.source ?? ''), at, attrs.format === 'html' ? 'html' : 'markdown');
        break;
      default:
        if (isTextBlock(node.type)) {
          const blockText = plainText(node);
          // Quotes cut from this block are masked by position: a piece of a secret in its own text
          // node is still a piece of that secret.
          const spans = findSecrets(blockText);
          scan(blockText, at, true, spans);
          const offsets: number[] = [];
          (node.content ?? []).reduce((o, c, i) => ((offsets[i] = o), o + plainText(c).length), 0);
          const safe = (from: number, to: number) => maskSpan(blockText, spans, from, to);
          // A link split by other marks is several text nodes with one href: check it once.
          const children = node.content ?? [];
          for (let i = 0; i < children.length; i++) {
            const link = markOf(children[i]!, 'link');
            const href = link?.attrs?.href;
            if (typeof href !== 'string') continue;
            let text = '';
            const start = offsets[i]!;
            let j = i;
            while (j < children.length && markOf(children[j]!, 'link')?.attrs?.href === href) {
              text += plainText(children[j]!);
              j++;
            }
            checkLink(href, at, safe(start, start + text.length), 'link');
            scan(href, at, false);
            if (typeof link?.attrs?.title === 'string') scan(link.attrs.title, at);
            i = j - 1;
          }
          children.forEach((child, i) => {
            for (const m of child.marks ?? []) {
              if (m.type !== 'suggestionInsert' && m.type !== 'suggestionDelete') continue;
              // A reason is saved with the suggestion in the repo, so it is scanned too.
              if (typeof m.attrs?.reason === 'string') scan(m.attrs.reason, [...at, i]);
              const id = String(m.attrs?.id ?? '');
              if (suggestionIds.has(id)) continue;
              openSuggestion(
                id,
                String(m.attrs?.reason ?? ''),
                [...at, i],
                clip(safe(offsets[i]!, offsets[i]! + plainText(child).length)),
              );
            }
          });
        }
    }
  });

  for (const s of input.suggestions ?? []) {
    scan(s.reason, []);
    openSuggestion(s.id, s.reason, [], '');
  }

  // A thread's quote is masked by where it sits in the doc's text, like quotes cut from a block.
  let index: { text: string; spans: SecretHit[] } | undefined;
  const anchorQuote = (anchor: CommentThread['anchor']) => {
    index ??= (() => {
      const text = indexText(doc).text;
      return { text, spans: findSecrets(text) };
    })();
    const at = findAnchor(index.text, anchor);
    if (at) return maskSpan(index.text, index.spans, at.from, at.to);
    // The text has moved or gone: mask by position within the context the thread saved.
    const saved = anchor.prefix + anchor.quote + anchor.suffix;
    const from = anchor.prefix.length;
    const quote = maskSpan(saved, findSecrets(saved), from, from + anchor.quote.length);
    // A slice from the middle of a key or token has no recognisable start: hide any long run of
    // mixed letters and digits, which prose never is.
    return quote.replace(/[A-Za-z0-9+/=_-]{20,}/g, (run) =>
      /\d/.test(run) && /[A-Za-z]/.test(run) ? '…' : run,
    );
  };

  // Comment bodies are saved in the repo beside the doc, resolved ones too.
  for (const t of input.threads ?? []) {
    // The quoted text and its context are saved in the thread's file, even after the doc loses them.
    const quoted = t.anchor.prefix + t.anchor.quote + t.anchor.suffix;
    for (const hit of findSecrets(quoted)) {
      secret(
        hit,
        `A comment is anchored on what looks like ${article(hit.name)} ${hit.name}; its file keeps that text. Delete the comment before sharing.`,
        [],
        `anchor:${t.id}:${hit.index}`,
        t.id,
      );
    }
    for (const c of t.comments) {
      for (const hit of findSecrets(c.body)) {
        secret(
          hit,
          `A comment holds what looks like ${article(hit.name)} ${hit.name}. Delete or edit the comment before sharing.`,
          [],
          `${c.id}:${hit.index}`,
          t.id,
        );
      }
    }
  }

  for (const t of input.threads ?? []) {
    if (t.status !== 'open') continue;
    // One on a whole drawing or picture has no words of the text.
    const { part, quote } = t.anchor;
    const on = part && !quote.replace('\uFFFC', '') && redactText(part.text || part.name);
    add({
      rule: 'open-comment',
      severity: 'info',
      message: `An open comment thread${t.comments[0] ? ` from ${authorName(t.comments[0].author)}` : ''} has not been resolved.`,
      at: [],
      quote: clip(on || anchorQuote(t.anchor)),
      ref: t.id,
    });
  }

  for (const f of input.facts ?? []) {
    const name = redactText(f.source?.at ?? '');
    const kept = [f.source?.at ?? '', f.source?.words ?? '', f.prefix + f.quote + f.suffix];
    for (const [part, text] of kept.entries())
      for (const hit of findSecrets(text))
        secret(
          hit,
          `A fact or its source holds what looks like ${article(hit.name)} ${hit.name}; its file keeps that text. Remove the fact before sharing.`,
          [],
          `fact:${f.id}:${part}:${hit.index}`,
          f.id,
        );
    if (f.state === 'changed')
      add({
        rule: 'changed-source',
        severity: 'warning',
        message: `The source of a fact (${name}) changed or is gone since it was cited.`,
        at: [],
        quote: clip(anchorQuote(f)),
        ref: f.id,
      });
    else if (f.state === 'none')
      add({
        rule: 'no-source',
        severity: 'info',
        message: 'A fact has no source yet.',
        at: [],
        quote: clip(anchorQuote(f)),
        ref: f.id,
      });
  }

  // A local path in a link is an error; the same path found by the text scan adds nothing.
  const linkPaths = new Map<string, NodePath[]>();
  for (const f of findings) {
    if (f.rule !== 'local-path' || !f.target) continue;
    const list = linkPaths.get(f.target) ?? [];
    list.push(f.at);
    linkPaths.set(f.target, list);
  }
  for (let i = findings.length - 1; i >= 0; i--) {
    const f = findings[i]!;
    if (f.rule !== 'local-path' || f.target || f.at.length === 0) continue;
    const repeated = linkPaths.get(f.quote)?.some((l) => isPrefix(l, f.at) || isPrefix(f.at, l));
    if (repeated) findings.splice(i, 1);
  }
  for (const f of findings) {
    for (const part of vars.get(f) ?? []) {
      if (part) f.message = f.message.split(part).join(maskDecoded(part));
    }
    f.quote = maskDecoded(f.quote);
    if (f.target !== undefined) f.target = maskDecoded(f.target);
  }
  findings.sort(
    (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || comparePaths(a.at, b.at),
  );
  const errors = findings.filter((f) => f.severity === 'error').length;
  const warnings = findings.filter((f) => f.severity === 'warning').length;
  const infos = findings.length - errors - warnings;
  return { ok: errors === 0, findings, summary: summarize(errors, warnings, infos) };
}

/**
 * The start of a line that ends a paragraph: a blank line, a fence, an ATX heading, a quote, a
 * list item, a container fence or an HTML block that may interrupt a paragraph.
 */
const BLOCK_START =
  /^(?:[ \t]*$| {0,3}(?:`{3,}(?=[^`\n]*$)|~{3,}|#{1,6}(?:[ \t]|$)|>|:{3,}|[-+*](?:[ \t]|$)|\d{1,9}[.)](?:[ \t]|$)|<(?:!--|\?|![A-Za-z]|!\[CDATA\[|\/?(?:address|article|aside|blockquote|body|details|dialog|div|dl|dt|dd|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|html|li|main|nav|ol|p|pre|script|section|style|summary|table|tbody|td|textarea|tfoot|th|thead|tr|ul)(?=[\s/>]|$))))/gim;

/**
 * What a reader never sees as markup, blanked with lengths kept: HTML comments, script and style
 * bodies and, in Markdown, fenced code, indented code and code spans. One pass, left to right, so
 * whichever starts first wins, as a Markdown reader sees it: a fence or backtick inside a comment
 * opens nothing, and `<!--` inside code hides nothing. A run of backticks opens a span and the next
 * run of the same length closes it; a run with no partner is plain text. Every search moves
 * forward and each backtick list is read once, so no text can make it slow.
 */
function blankHidden(md: string, markdown: boolean): string {
  const blank = (t: string) => t.replace(/[^\n]/g, ' ');
  // Blocks are found in `src`: the text with every quote's `>` markers (and the space after each)
  // turned into a mark of the same length, so a fence or indented code inside a quote or callout is
  // read as it is inside the quote. What is blanked is still cut from `md`.
  const src = markdown ? markQuotes(md) : md;
  const runs = markdown
    ? [...md.matchAll(/`+/g)].map((m) => ({ at: m.index, len: m[0].length }))
    : [];
  const byLen = new Map<number, typeof runs>();
  for (const r of runs) {
    const list = byLen.get(r.len) ?? [];
    list.push(r);
    byLen.set(r.len, list);
  }
  // A code span is inline: it never runs past its paragraph. A paragraph ends at a blank line or
  // at a line that starts another block (a fence, heading, quote, list item, container or HTML
  // block), so a backtick is never paired with one in later code or markup.
  // A quote carries on over its following `>` lines: their markers are read as indentation, so
  // only what comes after them (a blank, a list item, a fence) can end the paragraph.
  const bounds = markdown
    ? [...unquoteContinued(md).matchAll(BLOCK_START)].map((m) => m.index)
    : [];
  const nextBound = forwardCursor(bounds, (x) => x);
  /** Where the paragraph holding `at` ends: the start of the next line that ends it. */
  const paragraphEnd = (at: number): number => nextBound(at + 1) ?? md.length;
  const runCursors = new Map<number, (from: number) => { at: number } | undefined>();
  /** The first run of `len` backticks at or after `from`. */
  const nextRun = (len: number, from: number) => {
    let next = runCursors.get(len);
    if (!next) runCursors.set(len, (next = forwardCursor(byLen.get(len)!, (r) => r.at)));
    return next(from);
  };
  // At one place the earlier alternative wins: a fence over a code span, indented code over all.
  // A fence takes its whole run of marks, `(?!`)`, so a long run is not tried at every length.
  // A backtick fence's info string holds no backtick: ```` ```npm i``` ```` is a code span.
  const opener = markdown
    ? /^\uE000*(?: {4}|\t)|^\uE000* {0,3}(?<fence>`{3,}(?![`])(?=[^`\n]*$)|~{3,}(?!~))|`+|<!--|<(?<raw>script|style)(?=[\s/>]|$)|<\/?[a-zA-Z]/gim
    : /<!--|<(?<raw>script|style)(?=[\s/>]|$)|<\/?[a-zA-Z]/gi;
  const lineEnd = (from: number) => {
    const n = md.indexOf('\n', from);
    return n < 0 ? md.length : n;
  };
  // Every `</script>` and `</style>`, found once; each name's list is read forward only.
  const closers = { script: [] as [number, number][], style: [] as [number, number][] };
  for (const c of md.matchAll(/<\/(script|style)\s*>/gi)) {
    closers[c[1]!.toLowerCase() as 'script' | 'style'].push([c.index, c.index + c[0].length]);
  }
  /** The first closing tag for each name at or after a point: its start and end. */
  const nextCloser = {
    script: forwardCursor(closers.script, (c) => c[0]),
    style: forwardCursor(closers.style, (c) => c[0]),
  };
  /** Where indented code last ended, so the next indented line can carry it on. */
  let indentEnd = -1;
  /** Where a fence last closed: indented code may start on the next line, as after a blank one. */
  let fenceEnd = -1;
  /** Before this point a tag that never ended was seen, so no tag is looked for again there. */
  let noTagsUntil = -1;
  let out = '';
  let last = 0;
  for (;;) {
    opener.lastIndex = last;
    const m = opener.exec(src);
    if (!m) break;
    const at = m.index;
    const { fence, raw } = m.groups!;
    let end: number;
    if (m[0][0] === '<' && m[0] !== '<!--' && raw === undefined) {
      // Any other tag is read whole, quotes and all, and left as it is: a `<!--` or `<script`
      // inside an attribute value opens nothing. In Markdown a tag stays in its paragraph.
      const limit = markdown ? paragraphEnd(at) : md.length;
      const tag = at < noTagsUntil ? -1 : tagEnd(md, at + m[0].length, limit);
      if (tag < 0) noTagsUntil = limit;
      const to = tag < 0 ? at + 1 : tag;
      out += md.slice(last, to);
      last = to;
      continue;
    }
    const lead = m[0].replace(/^\uE000+/, '')[0];
    if (markdown && fence === undefined && (lead === ' ' || lead === '\t')) {
      // Indented code starts after a blank line (or at the top) and runs while lines stay
      // indented, blank lines included; it cannot break into a paragraph.
      const prevStart = src.lastIndexOf('\n', at - 2) + 1;
      const prev = src.slice(prevStart, at - 1).replace(/^\uE000+/, '');
      // Indented code cannot break into a paragraph, but may follow anything that is not one: a
      // blank line, a closed fence, a heading or a rule.
      const prevBlank =
        at === 0 ||
        prev.trim() === '' ||
        fenceEnd === at - 1 ||
        /^ {0,3}(?:#{1,6}(?:[ \t]|$)|(?:[-*_][ \t]*){3,}$)/.test(prev);
      const line = lineEnd(at);
      const blankLine =
        src
          .slice(at, line)
          .replace(/\uE000/g, '')
          .trim() === '';
      if (blankLine || !(prevBlank || indentEnd === at - 1)) {
        // Not code: read the rest of the line as usual.
        const indent = m[0].length;
        out += md.slice(last, at + indent);
        last = at + indent;
        continue;
      }
      end = line;
      indentEnd = line;
    } else if (fence !== undefined) {
      // A fence: code until a line of at least as many of the same marks, or the end.
      // A fence opened inside a quote also ends where the quote does: at the first line with
      // fewer quote markers. Each line is read once, and what is read is blanked, so it stays linear.
      const lineStart = src.lastIndexOf('\n', at - 1) + 1;
      const depth = /^\uE000*/.exec(src.slice(lineStart, lineEnd(at)))![0].length;
      const closeLine = new RegExp(`^\uE000* {0,3}${fence[0]}{${fence.length},}[ \\t]*$`);
      end = md.length;
      for (let ls = lineEnd(at) + 1; ls <= src.length;) {
        const le = lineEnd(ls);
        const line = src.slice(ls, le);
        if (depth > 0 && /^\uE000*/.exec(line)![0].length < depth) {
          end = ls - 1;
          break;
        }
        if (closeLine.test(line)) {
          end = le;
          break;
        }
        if (le >= src.length) break;
        ls = le + 1;
      }
      fenceEnd = end;
    } else if (m[0].startsWith('`')) {
      const len = m[0].length;
      const close = nextRun(len, at + len);
      if (close === undefined || close.at >= paragraphEnd(at)) {
        out += md.slice(last, at + len);
        last = at + len;
        continue;
      }
      end = close.at + len;
    } else if (m[0] === '<!--') {
      end = commentEnd(md, at);
    } else {
      // A script or style body runs to its closing tag, or with none to the end, as CommonMark's
      // first kind of HTML block does (a blank line does not end it). In Markdown only a tag at
      // the start of a line opens an HTML block: one in prose is inline HTML, so it hides its body
      // only up to a closing tag in the same paragraph, and otherwise just itself.
      const c = nextCloser[raw!.toLowerCase() as 'script' | 'style'](at + m[0].length);
      const lineStart = md.lastIndexOf('\n', at - 1) + 1;
      const inline = markdown && !/^\uE000* {0,3}$/.test(src.slice(lineStart, at));
      if (inline) {
        if (c && c[0] < paragraphEnd(at)) end = c[1];
        else {
          const gt = md.indexOf('>', at);
          end = gt >= 0 && gt < lineEnd(at) ? gt + 1 : at + m[0].length;
        }
      } else end = c ? c[1] : md.length;
    }
    out += md.slice(last, at) + blank(md.slice(at, end));
    last = end;
  }
  return out + md.slice(last);
}

/**
 * A reader of `list`, sorted by `key`, that gives the first entry whose key is at or after `from`.
 * Each call must ask for a point no earlier than the last, so the list is read once in all.
 */
function forwardCursor<T>(list: T[], key: (t: T) => number): (from: number) => T | undefined {
  let k = 0;
  return (from) => {
    while (k < list.length && key(list[k]!) < from) k++;
    return list[k];
  };
}

/** `md` with each line's quote markers, and the space after each, turned into U+E000 (a private-use character), lengths kept. */
function markQuotes(md: string): string {
  return md.replace(/^(?: {0,3}>[ \t]?)+/gm, (q) => '\uE000'.repeat(q.length));
}

/**
 * `md` with the `>` markers of every quote line that follows another quote line turned into
 * spaces, lengths kept: such a line carries on the quote's paragraph unless what follows its
 * markers starts a block.
 */
function unquoteContinued(md: string): string {
  const lines = md.split('\n');
  let prevQuoted = false;
  for (let i = 0; i < lines.length; i++) {
    const m = /^(?: {0,3}>[ \t]?)+/.exec(lines[i]!);
    if (m && prevQuoted) lines[i] = ' '.repeat(m[0].length) + lines[i]!.slice(m[0].length);
    prevQuoted = !!m;
  }
  return lines.join('\n');
}

function maskSpan(text: string, spans: SecretHit[], from: number, to: number): string {
  let out = '';
  let i = from;
  for (const h of spans) {
    if (h.end <= i || h.index >= to) continue;
    out += text.slice(i, Math.max(i, h.index));
    out += h.index >= from ? h.redacted : '…';
    i = Math.min(to, h.end);
  }
  return out + text.slice(i, to);
}

/** `gone%2Fghp_…` hides a token from the scan until it is decoded: redact the decoded form then. */
function maskDecoded(s: string): string {
  // Each valid escape on its own, so one stray `%` does not hide a token encoded beside it.
  const decoded = decodeEscapes(s);
  const masked = redactText(decoded);
  return masked !== decoded ? masked : redactText(s);
}

function hasAnchor(anchors: Set<string>, hash: string): boolean {
  const h = hash.replace(/^user-content-/, '');
  return anchors.has(h) || anchors.has(h.toLowerCase());
}

/** The attributes `checkTags` reads, each quoted either way or bare. */
const ATTR = {
  src: attrPattern('src'),
  alt: attrPattern('alt'),
  href: attrPattern('href'),
};
function attrPattern(name: string): RegExp {
  return new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
}

function suggestionMessage(reason: string): string {
  return `An open suggestion${reason ? ` (${reason})` : ''} is still waiting to be accepted or rejected.`;
}

function summarize(errors: number, warnings: number, infos: number): string {
  const parts = [count(errors, 'problem'), count(warnings, 'warning'), count(infos, 'note')].filter(
    Boolean,
  );
  if (parts.length === 0) return 'No problems found';
  return parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)!}`;
}

function article(name: string): string {
  return /^(?:[AEIOU]|npm)/.test(name) ? 'an' : 'a';
}

function count(n: number, word: string): string {
  return n === 0 ? '' : `${n} ${word}${n === 1 ? '' : 's'}`;
}

function clip(s: string, max = 60): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function comparePaths(a: NodePath, b: NodePath): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i]! - b[i]!;
  }
  return a.length - b.length;
}

function isPrefix(a: NodePath, b: NodePath): boolean {
  return a.length <= b.length && a.every((x, i) => x === b[i]);
}
