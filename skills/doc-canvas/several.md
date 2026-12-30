# Several writers on one doc

Subagents can each write a section at the same time, and the person sees them all on the page. It is faster, and
each writer reads only its own sources. It also costs more tokens than writing alone, because each one starts
with nothing. So use it when both hold:

- The doc has four or more sections that stand on their own, and each needs its own reading, such as a report
  on five vendors or a plan with a part for each team. Or the person asked for several writers or for speed.
- You can say now, in one line, what each section claims. If not, the thinking comes first, and it is yours.

Write alone when the sections build on each other, when the doc is short, or for changes to a text that is
there: one `reshape` says it better.

## How

1. **Give the doc its frame.** `open_doc`, then write the opening yourself with `write_section`: it carries the
   argument. Then add the heading of each other section in order, with `write_section` and an empty `markdown`.
   Headings tell the story, so decide them now.
2. **Brief one `doc-canvas:section-writer` for each section**, three to five of them, all in one message so
   that they run at once. A brief has:
   - the path, and the heading word for word;
   - the claim that the section makes, and how it follows from the opening, in one or two lines;
   - its sources, as paths with lines, links, or the facts themselves;
   - the terms, names and figures that all sections share, the length, and a picture if it needs one.
3. **While they write, do not write in their sections.** The page keeps them to their own and shows each as AI 2,
   AI 3 and so on. The person can type, comment and undo as always.
4. **Make it one text.** When all have reported, read the doc once. Look for a figure or a term that differs, a
   point made twice, a gap between sections, and a voice that changes. Fix those with small `propose_edit`
   calls. Then `look` once, as for any draft.
