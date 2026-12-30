/**
 * The exported page's stylesheet: a calm reading page with the comments beside it, light and dark
 * following the system, and a print stylesheet that gives a clean PDF. System fonts only, so the
 * file loads nothing.
 */
export const EXPORT_CSS = String.raw`
:root {
  color-scheme: light dark;
  --bg: #fbfaf8; --surface: #ffffff; --text: #1f1e1c; --muted: #6b6862; --line: #e4e1db;
  --accent: #2b5a87; --accent-text: #ffffff; --link: #1f5fa8; --edge: #858078;
  --mark: #fbe7a6; --comment: #fbeab0; --comment-active: #f5d66b;
  --ins: #dcefdc; --ins-text: #1d5b26; --del: #f7dcdc; --del-text: #8a2323;
  --note: #2f6fb0; --tip: #2f7d4a; --important: #7a4bb3; --warning: #855300; --caution: #b3372f;
  --code-bg: #f3f1ed; --focus: #1f5fa8;
  --sans: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  --serif: Charter, "Bitstream Charter", "Iowan Old Style", "Sitka Text", Cambria, Georgia, serif;
  --mono: ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace;
}
/* Dark colours are for the screen only: on paper every colour keeps its light value. */
@media screen and (prefers-color-scheme: dark) {
  :root {
    --bg: #1b1a18; --surface: #232220; --text: #ecebe7; --muted: #a29f98; --line: #3a3835;
    --accent: #8db8e6; --accent-text: #14202c; --link: #8cb8ec; --edge: #8f8a81;
    --mark: #5b4a12; --comment: #4a3f17; --comment-active: #6b5a1a;
    --ins: #1f3b22; --ins-text: #a6dcae; --del: #45201f; --del-text: #f0aaaa;
    --note: #7fb1e6; --tip: #7fcb97; --important: #b99be6; --warning: #e0b25c; --caution: #ec8f86;
    --code-bg: #2a2926; --focus: #8cb8ec;
  }
}
* { box-sizing: border-box; }
html { background: var(--bg); color: var(--text); }
body { margin: 0; font: 17px/1.65 var(--serif); -webkit-font-smoothing: antialiased; }
:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; border-radius: 3px; }
.dc-skip { position: absolute; left: -999px; top: 0; }
.dc-skip:focus { left: 1rem; top: .5rem; z-index: 10; background: var(--surface); padding: .4rem .8rem; }
.dc-bar { position: sticky; top: 0; z-index: 5; display: flex; flex-wrap: wrap; gap: .75rem 1.5rem;
  align-items: center; justify-content: space-between; padding: .6rem 1.5rem;
  font: 14px/1.4 var(--sans); background: color-mix(in srgb, var(--bg) 92%, transparent);
  backdrop-filter: blur(6px); border-bottom: 1px solid var(--line); }
.dc-bar-title { display: flex; flex-direction: column; min-width: 0; }
.dc-bar-name { font-weight: 600; }
.dc-bar-meta { color: var(--muted); font-size: 13px; overflow-wrap: anywhere; }
[hidden] { display: none !important; }
.dc-bar-actions { display: flex; flex-wrap: wrap; gap: .5rem 1rem; align-items: center; }
.dc-name { display: inline-flex; gap: .5rem; align-items: center; color: var(--muted); }
input[type="text"], textarea { font: 14px/1.45 var(--sans); color: var(--text); background: var(--surface);
  border: 1px solid var(--line); border-radius: 6px; padding: .35rem .5rem; }
/* A field grows with its words, so it needs no grip. */
textarea { width: 100%; resize: none; overflow-y: auto; field-sizing: content; min-height: 2.2rem; max-height: 14rem; }
.dc-composer textarea { min-height: 4.6rem; }
input[type="checkbox"] { appearance: none; display: inline-grid; place-content: center; flex: none; width: 16px;
  height: 16px; margin: 0; border: 1px solid var(--edge); border-radius: 4px; background: var(--surface); }
input[type="checkbox"]:checked { border-color: var(--accent); background: var(--accent); print-color-adjust: exact;
  -webkit-print-color-adjust: exact; }
input[type="checkbox"]:checked::before { content: ""; width: 4px; height: 8px; margin-top: -2px;
  border: solid var(--accent-text); border-width: 0 2px 2px 0; transform: rotate(45deg); }
@media (forced-colors: active) { input[type="checkbox"] { appearance: auto; }
  input[type="checkbox"]::before { display: none; } }
button { font: 600 13px/1 var(--sans); color: var(--accent-text); background: var(--accent); border: 0;
  border-radius: 6px; padding: .55rem .8rem; cursor: pointer; }
button:disabled { opacity: .45; cursor: default; }
button.dc-secondary, .dc-toggle { color: var(--text); background: transparent; border: 1px solid var(--line); }
.dc-check { display: inline-flex; gap: .35rem; align-items: center; color: var(--muted); }
.dc-layout { display: grid; grid-template-columns: minmax(0, 1fr); gap: 2rem; max-width: 76rem;
  margin: 0 auto; padding: 2.5rem 1.5rem 6rem; }
@media (min-width: 1100px) { .dc-layout { grid-template-columns: minmax(0, 1fr) 21rem; } }
.dc-page { min-width: 0; }
.dc-page:focus { outline: none; }
.dc-doc { max-width: 70ch; margin: 0 auto; }
.dc-doc h1, .dc-doc h2, .dc-doc h3, .dc-doc h4, .dc-doc h5, .dc-doc h6 { font-family: var(--sans);
  line-height: 1.25; letter-spacing: -.01em; margin: 2em 0 .6em; scroll-margin-top: 5rem; }
.dc-doc h1 { font-family: var(--serif); font-weight: 600; font-size: 2.1rem; margin-top: 0; letter-spacing: -.02em; }
.dc-doc h2 { font-size: 1.5rem; }
.dc-doc h3 { font-size: 1.22rem; }
.dc-doc h4, .dc-doc h5, .dc-doc h6 { font-size: 1.05rem; }
.dc-doc h6 { color: var(--muted); }
.dc-doc p, .dc-doc ul, .dc-doc ol, .dc-doc blockquote, .dc-doc pre, .dc-doc figure, .dc-doc details,
.dc-doc .dc-table { margin: 0 0 1.1em; }
/* Words in a script that runs from right to left start at the right. */
.dc-doc p, .dc-doc h1, .dc-doc h2, .dc-doc h3, .dc-doc h4, .dc-doc h5, .dc-doc h6 { unicode-bidi: plaintext; }
.dc-doc a { color: var(--link); text-underline-offset: .15em; }
.dc-doc ul, .dc-doc ol { padding-inline-start: 1.5em; }
.dc-doc li > p { margin: 0 0 .35em; }
.dc-doc li > ul, .dc-doc li > ol { margin: .2em 0 .4em; }
.dc-doc .dc-tight > li > p { margin: 0; }
.dc-doc .dc-tight > li > ul, .dc-doc .dc-tight > li > ol { margin: 0; }
.dc-tasks { list-style: none; padding-left: 0; }
.dc-task-plain { list-style: disc; margin-inline-start: 1.3em; }
ol > .dc-task-plain { list-style: decimal; }
.dc-task { position: relative; padding-inline-start: 1.5em; }
.dc-task > input { position: absolute; inset-inline-start: 0; top: .5em; width: 13px; height: 13px; margin: 0; }
.dc-done > p { color: var(--muted); }
.dc-doc blockquote { border-inline-start: 3px solid var(--line); padding-inline-start: 1em; color: var(--muted); }
.dc-callout { border-left: 3px solid var(--note); background: color-mix(in srgb, var(--note) 8%, transparent);
  padding: .75em 1em; border-radius: 0 8px 8px 0; margin: 0 0 1.1em; }
.dc-callout > :last-child { margin-bottom: 0; }
.dc-callout-label { font: 600 .85rem/1.2 var(--sans);
  color: var(--note); margin: 0 0 .4em !important; }
.dc-callout-tip { border-color: var(--tip); background: color-mix(in srgb, var(--tip) 8%, transparent); }
.dc-callout-tip .dc-callout-label { color: var(--tip); }
.dc-callout-important { border-color: var(--important); background: color-mix(in srgb, var(--important) 8%, transparent); }
.dc-callout-important .dc-callout-label { color: var(--important); }
.dc-callout-warning { border-color: var(--warning); background: color-mix(in srgb, var(--warning) 9%, transparent); }
.dc-callout-warning .dc-callout-label { color: var(--warning); }
.dc-callout-caution { border-color: var(--caution); background: color-mix(in srgb, var(--caution) 8%, transparent); }
.dc-callout-caution .dc-callout-label { color: var(--caution); }
.dc-doc code { font: .88em/1.5 var(--mono); background: var(--code-bg); padding: .1em .3em; border-radius: 4px; }
.dc-code { background: var(--code-bg); border-radius: 8px; padding: .9em 1.1em; overflow-x: auto;
  font: 14px/1.55 var(--mono); }
.dc-code code { background: none; padding: 0; font: inherit; }
.dc-code[data-lang]::before { content: attr(data-lang); display: block; font: 600 11px/1 var(--sans);
  color: var(--muted); text-transform: uppercase; letter-spacing: .06em; margin-bottom: .6em; }
.dc-raw { color: var(--muted); white-space: pre-wrap; font: 14px/1.55 var(--mono); }
.dc-doc hr { border: 0; border-top: 1px solid var(--line); margin: 2.2em 0; }
.dc-table { overflow-x: auto; }
.dc-doc table { border-collapse: collapse; width: 100%; font: 15px/1.45 var(--sans); }
.dc-doc th, .dc-doc td { border: 1px solid var(--line); padding: .45em .7em; vertical-align: top; }
.dc-doc th { background: var(--code-bg); font-weight: 600; text-align: start; }
.dc-doc td > p, .dc-doc th > p { margin: 0; }
.dc-figure { margin-left: 0; margin-right: 0; }
.dc-figure img { max-width: 100%; height: auto; display: block; margin: 0 auto; border-radius: 4px; }
.dc-diagram img { width: 100%; }
/* Charts and diagrams are drawn in the colours of the light theme, so in the dark they keep its page. */
@media screen and (prefers-color-scheme: dark) {
  .dc-chart img, .dc-diagram img, .dc-mermaid img { box-sizing: border-box; padding: 12px; background: #fff; }
}
.dc-part img { border: 1px solid var(--line); box-sizing: border-box; }
.dc-figure figcaption { font: 14px/1.4 var(--sans); color: var(--muted); text-align: center; margin-top: .5em; }
.dc-chart figcaption { text-align: left; margin: 0 0 .5em; font-weight: 600; color: var(--text); }
.dc-source { margin-top: .5em; }
.dc-source > summary { font: 14px/1.4 var(--sans); color: var(--muted); cursor: pointer; }
.dc-source > .dc-code { margin: .5em 0 0; }
.dc-inline-img { max-height: 1.6em; vertical-align: middle; }
.dc-missing { display: block; padding: 1.2em; border: 1px dashed var(--line); border-radius: 8px;
  color: var(--muted); font: 14px/1.4 var(--sans); text-align: center; }
.dc-embed p { padding: 1.2em; border: 1px dashed var(--line); border-radius: 8px; color: var(--muted);
  font: 14px/1.4 var(--sans); margin: 0; }
.dc-math-block { overflow-x: auto; margin: 0 0 1.1em; text-align: center; }
.dc-math-block math { font-size: 1.15em; }
.dc-details { border: 1px solid var(--line); border-radius: 8px; padding: .5em 1em; }
.dc-details > summary { cursor: pointer; font-weight: 600; }
.dc-details[open] > summary { margin-bottom: .6em; }
.dc-details-body > :last-child { margin-bottom: 0; }
.dc-hl { background: var(--mark); color: inherit; padding: 0 .1em; border-radius: 2px; }
.dc-ins { background: var(--ins); color: var(--ins-text); text-decoration: underline; text-decoration-thickness: 1px; }
.dc-del { background: var(--del); color: var(--del-text); text-decoration: line-through; }
.dc-sugg-block.dc-ins, .dc-sugg-block.dc-del { border-radius: 6px; padding: .2em .5em; margin: 0 0 1.1em; }
/* A suggested row or cell keeps the table's own spacing; its whole box takes the colour. */
.dc-doc tr.dc-sugg-block, .dc-doc td.dc-sugg-block, .dc-doc th.dc-sugg-block { border-radius: 0; margin: 0; }
.dc-doc td.dc-sugg-block, .dc-doc th.dc-sugg-block { padding: .45em .7em; }
.dc-doc tr.dc-sugg-block > td, .dc-doc tr.dc-sugg-block > th { background: inherit; }
.dc-comment { background: var(--comment); color: inherit; border-radius: 2px; cursor: pointer; }
.dc-comment.dc-resolved { background: transparent; text-decoration: underline dotted var(--muted); }
::highlight(dc-pending) { background-color: var(--comment-active); }
.dc-comment.dc-active, .dc-comment-block.dc-active { background: var(--comment-active); }
.dc-comment-block { outline: 2px solid var(--comment); outline-offset: 4px; border-radius: 4px; }
.dc-comment-block.dc-resolved { outline: 1px dotted var(--muted); }
.dc-fn-dup { color: var(--muted); border-left: 2px solid var(--line); padding-left: .75rem; }
.dc-fnref a { text-decoration: none; font: 600 .75em/1 var(--sans); padding: 0 .1em; }
.dc-footnotes { border-top: 1px solid var(--line); margin-top: 3em; padding-top: 1em; font-size: .92em; }
.dc-footnotes h2 { font-size: 1rem; margin-top: 0; }
.dc-footnotes li > p { display: inline; }
.dc-fn-back { text-underline-offset: .15em; }
.dc-rail { font: 14px/1.5 var(--sans); min-width: 0; }
@media (min-width: 1100px) { .dc-rail { position: sticky; top: 5rem; align-self: start;
  max-height: calc(100vh - 6rem); overflow-y: auto; padding-right: .25rem; } }
.dc-rail-title { font-size: .9rem; color: var(--muted); margin: 0 0 1rem; }
.dc-rail-empty { color: var(--muted); }
.dc-thread { background: var(--surface); border: 1px solid var(--line); border-radius: 10px;
  padding: .8rem .9rem; margin: 0 0 .8rem; }
.dc-thread:focus { outline: 2px solid var(--focus); }
.dc-thread-resolved { opacity: .8; }
.dc-quote { margin: 0 0 .6rem; padding-left: .6rem; border-left: 3px solid var(--comment-active);
  color: var(--muted); display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.dc-gone, .dc-point, .dc-part { font-style: italic; }
.dc-gone p { margin: 0; }
.dc-old-quote { display: block; font-style: normal; color: var(--muted); }
.dc-comment-list { list-style: none; margin: 0; padding: 0; }
.dc-comment-item { margin: 0 0 .6rem; }
.dc-who { margin: 0; }
.dc-who time { color: var(--muted); font-size: 12px; }
.dc-body { white-space: pre-wrap; overflow-wrap: anywhere; }
.dc-reply { margin-top: .4rem; }
.dc-thread-actions { display: flex; gap: .5rem; margin-top: .5rem; }
.dc-composer textarea { margin-bottom: .2rem; }
.dc-resolved-list > summary { cursor: pointer; color: var(--muted); margin: 1rem 0 .6rem; }
.dc-float { position: absolute; z-index: 6; box-shadow: 0 4px 14px rgb(0 0 0 / .18); }
.dc-status { position: fixed; left: 50%; bottom: 1.25rem; transform: translateX(-50%); margin: 0;
  font: 14px/1.4 var(--sans); background: var(--text); color: var(--bg); border-radius: 8px;
  padding: .5rem .9rem; max-width: calc(100vw - 2rem); }
.dc-status:empty { display: none; }
@media (prefers-reduced-motion: no-preference) { .dc-comment, .dc-thread { transition: background-color .15s ease; } }

@page { margin: 18mm 16mm; }
@media print {
  :root { color-scheme: light; --bg: #fff; --surface: #fff; --text: #000; --muted: #444; --line: #bbb;
    --link: #000; --code-bg: #f2f2f2; --comment: transparent; --comment-active: transparent; }
  html, body { background: #fff; }
  .dc-callout, .dc-code, .dc-doc code, .dc-ins, .dc-del, .dc-hl, .dc-doc th { print-color-adjust: exact;
    -webkit-print-color-adjust: exact; }
  body { font-size: 11pt; }
  .dc-bar, .dc-float, .dc-status, .dc-skip, .dc-rail, .dc-reply, .dc-thread-actions, .dc-fn-back {
    display: none !important; }
  .dc-layout { display: block; max-width: none; padding: 0; }
  .dc-doc { max-width: none; }
  .dc-doc h1, .dc-doc h2, .dc-doc h3, .dc-doc h4 { break-after: avoid; page-break-after: avoid; }
  .dc-doc p { orphans: 3; widows: 3; }
  .dc-code, .dc-doc table, .dc-figure, .dc-callout, .dc-math-block, .dc-doc blockquote, .dc-doc tr {
    break-inside: avoid; page-break-inside: avoid; }
  .dc-code { white-space: pre-wrap; overflow-wrap: anywhere; }
  /* Nothing scrolls on paper: wide tables and formulas fit the page instead of being cut off, with a table's right edge. */
  .dc-table, .dc-math-block { overflow: visible; }
  .dc-doc table { table-layout: fixed; width: calc(100% - 2px); }
  .dc-doc th, .dc-doc td { overflow-wrap: anywhere; }
  .dc-math-block math { font-size: 1em; max-width: 100%; overflow-wrap: anywhere; white-space: normal; }
  .dc-doc a.dc-ext[href^="http"]::after { content: " (" attr(href) ")"; font-size: .85em; color: var(--muted);
    overflow-wrap: anywhere; }
  .dc-comment { background: none; text-decoration: none; }
  .dc-comment-block { outline: none; }
  body.dc-print-comments .dc-rail { display: block !important; break-before: page; }
  body.dc-print-comments .dc-comment { text-decoration: underline dotted; }
  body.dc-print-comments .dc-thread { border: 0; border-top: 1px solid var(--line); border-radius: 0; padding: .6rem 0; break-inside: avoid; }
  body.dc-print-comments .dc-quote { -webkit-line-clamp: unset; display: block; }
  body.dc-print-comments .dc-resolved-list { display: none; }
}
`;
