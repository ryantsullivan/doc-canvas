# Charts and diagrams

Read this before you draw. The kind of picture is yours to choose, and any kind can be drawn here. Below is how to
decide, and what this page and these tools expect.

## Choose the picture

Settle three things first, in a line each:

1. The reader, and the question that they bring to this page.
2. The answer that the picture has to give, with the figure in it. If you cannot write it down, do not draw yet.
3. What people who do that reader's work use to show such an answer. Start from that.

Many questions have a usual form. The steps from an old total to a new one make a bridge, a week by hours is a grid of shades, before and after
for several things is a slope, opinions run left and right from a middle, a choice under a budget is a ranked list
with its bars, hand-overs are lanes along the days. How a thing works is a picture of the thing: a cut through it, a
map, a day, a room, a machine with its parts numbered. A leaflet may be playful, a board paper is not. A table's
columns drawn one by one seldom answer anything, and neither does a column of boxes with arrows.

- Few words, on the thing or right beside it. A thin line to a name is for a part with no room at it. Explain only the
  parts that the reader could get wrong; for the others the name is enough.
- Do the sums in the picture: a share, a difference, how many are missing, years to pay back.
- Say the finding once. When the heading of the section says it, the picture only says what is measured.
- Put in what the finding is checked against: the limit, the target, the year before, the same thing without the change.
- Use only what the document or the person says. No invented numbers, places or steps.
- One picture for each point, at the sentence that makes it, the most important on the first page. The text after it
  does not repeat it.

## Then draw it one of two ways

**A plain bar, stacked bar, line, area, scatter or pie chart**: `add_block {kind: "chart"}`. It is quick, and with `src`
it follows a CSV file in the repo. These attributes make its point:

- `title` is the finding, `subtitle` what is measured, for whom and when, with the unit.
- `highlight="Jun | Jul"` keeps the colour of these categories or columns, and turns the rest grey.
- `zones="bad below 60: Too cold | Jun to Aug: Trial"` shades values or categories. `Harbor to Hill Street: 40% less`
  shades the gap between two lines. `good` in front makes it green, `bad` red.
- `notes="Aug: The oven broke down"` says a few words at a bar or a point. `lines="10: Target"` draws a value to compare with.

To change it, rewrite the block with `propose_edit` and its block id.

**Anything else**: `draw`, a module that returns SVG, by hand, with any shapes. When it shows numbers, write them in the module
as rows, and place and print everything from them. The person changes the rows in a table on the page, and the
picture follows:

```jsx
import { Frame, Heading, Label, token } from '@doc-canvas/diagram/kit';

export const width = 720;

export const data = `
Item,Change
Profit 2025,420
Sales,95
Grant,18
Flour and butter,-88
Wages,-64
Rent,-40
Energy,-31
`;

export default function Bridge({ rows }) {
  const step = 696 / (rows.length + 1);
  let sum = 0;
  const bars = rows.map((r, i) => {
    const from = i ? sum : 0;
    sum += r.Change;
    return {
      name: r.Item,
      from,
      to: sum,
      says: i ? (r.Change > 0 ? '+' : '−') + Math.abs(r.Change) : sum,
    };
  });
  bars.push({ name: 'Profit 2026', from: 0, to: sum, says: sum });
  const top = Math.max(...bars.map((b) => b.to));
  const y = (v) => 286 - (v / top) * 204;
  return (
    <Frame height={320} title="Costs took more than twice what sales added">
      <Heading
        id="heading"
        label="Costs took more than twice what sales added"
        note="Profit in thousands, 2025 to 2026"
      />
      {bars.map((b, i) => {
        const x = 12 + i * step;
        const isTotal = b.from === 0;
        const hue = isTotal ? 'back' : b.to > b.from ? 'green-mid' : 'red-mid';
        const y0 = y(Math.max(b.from, b.to));
        return (
          <g key={i} data-anchor={b.name}>
            <rect
              x={x}
              y={y0}
              width={step - 12}
              height={y(Math.min(b.from, b.to)) - y0}
              fill={token(hue)}
            />
            <Label
              id={`value-${i}`}
              x={x + step / 2 - 6}
              y={y0 - 6}
              size={isTotal ? 16 : 13}
              weight={600}
              align="middle"
            >
              {b.says}
            </Label>
            <Label id={`name-${i}`} x={x + step / 2 - 6} y={304} size={11} align="middle">
              {b.name}
            </Label>
          </g>
        );
      })}
      <path d={`M12 ${y(0)}H708`} stroke={token('line-strong')} />
    </Frame>
  );
}
```

## What the page and the tool need

- `width` is 720, as wide as the text. The page scrolls, so height is free: take what the picture needs, and no empty band.
- Import only from `react` and `@doc-canvas/diagram/kit`. Leave out hooks, dates and random numbers, so that two runs give one picture.
- Rows are CSV in `export const data`, with nothing computed in it. They come in as `rows`, numbers as numbers. Totals and shares are
  computed from them.
- The person can change any number and add or remove rows. So compute the scale from the rows too, and name a part after its
  row (`data-anchor={r.Item}`), not after its place, so that a comment stays with it.
- Every word is in a `Label` or a part of the kit, with an `id` that does not change: the person edits words by it, in
  the page. Give a computed label a computed id. A component of your own with a prop called `label`
  or `note` needs an `id` too, so call that prop something else. Put `data-anchor="name"` on the `<g>` of a part of your own, so that a comment
  can be about it.
- For paper with a set number of pages, plan the height too: a page has room for about 1,050 of these pixels, shared
  with headings and text. Two things that belong together stand side by side in one drawing.
- Bold and plain words are two labels. Words do not wrap by themselves: give `Label` a `width`, or ask `measureText(text, size, weight)` how many pixels wide
  they are. A line is 1.3 times as high as its size, so leave room under a label for each line it wraps to. Nothing under 11.
- Colours are `token('…')`, which has a light and a dark value, never a colour of your own.

| For                       | Tokens                                                                       |
| ------------------------- | ---------------------------------------------------------------------------- |
| Words, thin lines         | `ink`, `ink-muted`, `ink-faint`, `line-strong`, `line`, `grid`               |
| Quiet fills, soft to hard | `page`, `ground`, `back`, `ground-deep`                                      |
| Hues                      | `accent`, `warm`, `cold`, `green`, `red`, each also `-light`, `-mid`, `-ink` |
| More kinds                | `series-1` to `series-8`, with `fill-1` to `fill-8` under words              |

Give each colour one job. Draw in greys, and put `accent` on the part that the heading names. Add a hue only for what it
stands for: heat is `warm`, water and cold are `cold`, plants and what is good are `green`, over the limit or
missing is `red`. A thing in its own colour is fine: a tomato is `red`. What the picture is about stands out from what is
behind it, also from across the room: a boat on blue water is `ink`, not another blue. `red` is only on the one place that is
dangerous or wrong, and stays on it in every picture. The same thing keeps its colour in the whole document. `ink` words go on any `-light` or `-mid`; coloured
words (`-ink`) only on the page or `ground`.

## Look at it as its reader

Fix what `draw` says is cut off or overlaps. Call `look` after every drawing. Then ask: does this kind of picture
answer the reader's question? Is the point clear before a word is read? Does anything touch, overlap or get cut off?
When an answer is wrong, change the drawing, and its kind too if that is the reason. `edit_drawing` makes a small change; draw again for a new layout.

## The kit

Help for what comes back often, not a list to choose from. `Heading` keeps your headings alike; plain SVG is as good
for the rest. Everything stands in one `Frame`.

- `Frame`: `height, title` (for screen readers).
- `Heading`: `id, label, note`, at the top left. Begin the picture at 60 with a note, at 44 without.
- `Label`: `id, x, y, width, size, weight, align` (`start`, `middle`, `end`), `valign` (`top`, `middle`, `bottom`), `ink` (`ink`, `muted` or a hue), `halo`.
- `Pin`: `id, x, y, to, label, note, width`: a name over a place, with a thin line from `y` to `to`.
- `Span`: `id, from, to, y, label, note, over`: a bracket along a stretch, with its name.
- `Arrow`: `points [[x, y], …], id, label, bend, head` (`end`, `start`, `both`, `none`), `dashed, tone` (`line`, `muted` or a hue), `thick` (up to 40 for a flow; make it three times as long as wide).
- `Marks`: `id, x, y, counts [[26, 'light'], [6, 'accent']], w, h, step, perRow, shape` (`rect`, `dot`, `person`), `hue`: one mark for each.
- `Box`: `id, x, y, w, h, label, note, tone, shape` (`rect`, `pill`, `circle`, `diamond`, `cylinder`), `layout` (`center`, `card`), `size`.
- `Group`: `id, x, y, w, h, label, tone`: a border around parts, with its name in the corner.
- `Dot`: `x, y, r, series`.

These place their parts by themselves. In a `Frame` they take `x`, `y` and `width`; alone they draw their own, with a `title`:

- `Strips`: `rows [{id, label, note, end, parts: [{id, label, note, value, tone, hue}]}], heading`: parts of a whole, to one scale. A part's `tone` is `back`, `light`, `mid` or `gap` (missing, saved).
- `Flow`: `nodes [{id, label, note, tone, shape}], edges [{from, to, id, label, dashed}], direction` (`right`, `down`).
- `Architecture`: `tiers [{id, label, tone, items: [{id, label, note, tone, shape}]}], links [{from, to, id, label, dashed}], direction` (`columns`, `rows`).
- `Tree`: `root {id, label, note, tone, children}, direction` (`down`, `right`).
- `Timeline`: `events [{id, label, date, note, series}], scale` (`even`, `time`).
- `Roadmap`: `lanes [{id, label}], periods [{id, label}], items [{id, label, lane, start, end, series}]`.
- `Quadrant`: `xAxis {id, label}, yAxis {id, label}, quadrants [{id, label, note}]` from the top left, `items [{id, label, x, y, series}]` from 0 to 1.
- `Pillars`: `roof {id, label, note}, pillars [{id, label, note, items: [{id, label}]}], base {id, label, note}`.
- `Funnel`: `stages [{id, label, value, note}]`.

Tones of boxes are `neutral`, `accent`, `strong` (dark), `ghost` (a dashed outline) and `1` to `8`.

## A thing, twice

What a change does, drawn side by side with only the change different. The colour carries it.

```jsx
import { Arrow, Frame, Heading, Label, token } from '@doc-canvas/diagram/kit';

export const width = 720;

const FLOOR = 212;
const CEILING = 92;

/** A room cut from the side, with the window in its left wall. */
function Room({ x, air, children }) {
  return (
    <g>
      <rect x={x + 72} y={CEILING} width={252} height={FLOOR - CEILING} fill={token(air)} />
      <path
        d={`M${x + 72} ${CEILING + 16}V${CEILING}h252V${FLOOR}h-252V${CEILING + 76}`}
        fill="none"
        stroke={token('ink')}
        strokeWidth={3}
      />
      {children}
    </g>
  );
}

export default function Awning() {
  return (
    <Frame height={248} title="With the awning, the room stays 6 degrees cooler">
      <Heading
        id="heading"
        label="With the awning, the room stays 6 degrees cooler"
        note="The reading room at 15:00 on July 8 and July 9, cut from the side, a sketch"
      />
      <Room x={12} air="warm-light">
        <path d={`M115 ${FLOOR - 2}h43L84 109v60z`} fill={token('warm-mid')} />
        <Arrow
          points={[
            [36, 56],
            [112, 162],
          ]}
          tone="warm"
          thick={12}
        />
        <Label id="hot" x={322} y={128} size={22} weight={600} align="end">
          31°
        </Label>
        <Label id="hot-note" x={322} y={146} size={12} align="end">
          Sun on the floor
        </Label>
      </Room>
      <Room x={372} air="cold-light">
        <path d="M444 108L384 132" stroke={token('ink')} strokeWidth={5} />
        <Arrow
          points={[
            [396, 56],
            [430, 104],
          ]}
          tone="warm"
          thick={12}
        />
        <Label id="cool" x={682} y={128} size={22} weight={600} align="end">
          25°
        </Label>
        <Label id="cool-note" x={682} y={146} size={12} align="end">
          Shade
        </Label>
      </Room>
      <Label id="without" x={84} y={234} size={13} weight={600}>
        Without
      </Label>
      <Label id="with" x={444} y={234} size={13} weight={600}>
        With the awning
      </Label>
    </Frame>
  );
}
```
