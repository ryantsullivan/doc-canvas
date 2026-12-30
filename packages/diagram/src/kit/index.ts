/**
 * The drawing kit a diagram module imports from `@doc-canvas/diagram/kit`: the frame, boxes,
 * labels, connectors, layout helpers and charts. Everything here is browser-safe and pure.
 */
export { token, TOKEN_NAMES, type TokenName } from '../tokens.js';
export { DiagramContext, useDiagram, type DiagramEnv, type Row } from './context.js';
export * from './geometry.js';
export { measureText, wrapText, textBlock, lineHeight, type Weight } from './text.js';
export {
  Frame,
  InFrame,
  Label,
  Box,
  Group,
  Arrow,
  Dot,
  tonePaint,
  seriesColour,
  childText,
  round,
  type Tone,
  type TonePaint,
  type FrameProps,
  type LabelProps,
  type BoxProps,
  type GroupProps,
  type ArrowProps,
  type DotProps,
  type Align,
  type VAlign,
  type Hue,
  type Ink,
} from './shapes.js';
export * from './marks.js';
export * from './layouts/index.js';
export * from './charts.js';
