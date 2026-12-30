# @doc-canvas/diagram

Diagrams and charts Claude draws in a doc. A diagram is a small module (ES module + JSX) that returns
SVG at a fixed frame width, using colour tokens only, with every label under a fixed id.

```jsx
import { Flow } from '@doc-canvas/diagram/kit';

export const width = 720;

export default function Diagram() {
  return (
    <Flow
      title="How a change reaches the page"
      nodes={[
        { id: 'tools', label: 'MCP tools', tone: 'accent' },
        { id: 'ydoc', label: 'Live document', note: 'Yjs' },
        { id: 'file', label: 'Markdown file', shape: 'cylinder' },
      ]}
      edges={[
        { from: 'tools', to: 'ydoc' },
        { from: 'ydoc', to: 'file', id: 'save', label: 'writes' },
      ]}
    />
  );
}
```

## Entries

- `@doc-canvas/diagram` (Node, for tests and the canvas's dev server): everything below, plus `buildIsolated`
  (a throwaway worker per build) and `build` in-process.
  The first in-process `build` fixes gates on the host for good: every function constructor's
  `prototype.constructor` and `Error.prepareStackTrace` / `captureStackTrace` become non-configurable
  accessors (reads and assignments behave as before; `defineProperty` and `delete` on them do not).
  A host that cannot accept that uses `buildIsolated` only.
- `@doc-canvas/diagram/drawing` and `/shared`: what the program runs, packed by `packages/engine-scripts`.
- `@doc-canvas/diagram/browser`: validation, labels, tokens and charts with no Node built-ins. Its
  `build` runs module code, so call it only on the sandboxed frame origin, never on the canvas
  origin; the canvas shows the SVG that the program drew.
- `@doc-canvas/diagram/kit`: what modules import. `Frame`, `Box`, `Label`, `Group`, `Arrow`, `Dot`,
  the parts of a picture of the real thing (`Heading`, `Pin`, `Span`, `Marks`), layout helpers (`Strips`, `Flow`, `Architecture`, `Tree`, `Quadrant`, `Pillars`, `Roadmap`, `Timeline`,
  `Funnel`) and charts (`BarChart`, `StackedBarChart`, `LineChart`, `AreaChart`, `ScatterChart`,
  `PieChart`).

## Pipeline

| Function                                  | Does                                                                                |
| ----------------------------------------- | ----------------------------------------------------------------------------------- |
| `validate(source)`                        | Static checks: imports, network, eval, globals, colours, label ids, width           |
| `compile(source)`                         | sucrase, pure JS                                                                    |
| `renderToSvg(module, {rows, tokens, …})`  | React server rendering, then `checkSvg` on the output                               |
| `build(source, opts)`                     | All of the above; issues come back for Claude, the page keeps the last good version |
| `listLabels(source)`, `setLabel(…)`       | The person's edits, written back by id                                              |
| `chartFromBlock(attrs, csv)`              | A `:::chart` block to SVG; `chartToSvg(rows, opts)` for rows                        |
| `mermaidToModule(text)`                   | A Mermaid flowchart to an editable module                                           |
| `tokenCss()`, `resolveTokens(svg, theme)` | Token defaults for the page; concrete colours for the `.svg` beside the doc         |

Rendered SVG marks each named part with `data-anchor` (comments attach there) and each label with
`data-label` (click to edit). Chart marks also carry `data-row`, `data-series` and `data-value`, and a
`<title>` for hover.

Regenerate text metrics with `pnpm --filter @doc-canvas/diagram metrics`.
