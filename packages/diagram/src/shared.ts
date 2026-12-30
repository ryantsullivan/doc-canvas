// What both entries export: everything that runs the same in Node and the browser.
export {
  validate,
  isAllowedColour,
  ALLOWED_IMPORTS,
  MIN_WIDTH,
  MAX_WIDTH,
  type Issue,
  type IssueCode,
  type Validation,
} from './validate.js';
export { compile, type Compiled } from './compile.js';
export {
  instantiate,
  functionRunner,
  type DiagramModule,
  type DiagramProps,
  type Runner,
} from './runtime.js';
export { renderToSvg, finishSvg, prefixIds, type RenderOptions, type Rendered } from './render.js';
export { firstLabel, idFromWords, standalone } from './files.js';
export { checkSvg, type SvgIssue } from './svg-check.js';
export { DATA_LABEL } from './data.js';
export { listLabels, setLabel, LabelError, type EditableLabel } from './labels.js';
export {
  token,
  tokenCss,
  resolveTokens,
  DEFAULT_TOKENS,
  TOKEN_NAMES,
  TOKEN_PREFIX,
  type Theme,
  type TokenName,
  type TokenValues,
} from './tokens.js';
export type { Built } from './pipeline.js';
export type { Row } from './kit/context.js';
export {
  parseCsv,
  readCsv,
  parseCell,
  formatValue,
  type ColumnFormat,
  type CsvTable,
  type FormatOptions,
} from './csv.js';
export {
  chartToSvg,
  chartFromBlock,
  plainChart,
  resolveColumns,
  CHART_KINDS,
  type ChartKind,
  type ChartOptions,
  type ChartIssue,
  type ChartResult,
  type ChartBlock,
  type ChartBlockOptions,
} from './chart.js';
export {
  parseMermaidFlowchart,
  convertMermaid,
  MAX_MERMAID_NODES,
  MAX_MERMAID_EDGES,
  mermaidToModule,
  emitModule,
  layoutMermaid,
  renderMermaid,
  MermaidError,
  type MermaidConversion,
  type MermaidFlowchart,
  type MermaidNode,
  type MermaidEdge,
  type MermaidSubgraph,
  type MermaidDirection,
  type MermaidShape,
  type MermaidLayout,
  type MermaidModule,
  type MermaidOptions,
  type MermaidRendered,
} from './mermaid.js';
