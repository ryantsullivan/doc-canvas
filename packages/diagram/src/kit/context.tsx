import { createContext, useContext } from 'react';

/** Row values read from a CSV or inline rows: strings as written, numbers where they parse. */
export type Row = Record<string, string | number | null>;

export interface DiagramEnv {
  /** The frame width, in pixels. Every diagram is drawn for this width exactly. */
  width: number;
  /** Rows passed to the diagram (from a CSV in the repo or inline), if any. */
  rows: Row[];
  /** True inside a <Frame>, so layout helpers know whether to draw their own. */
  inFrame: boolean;
}

export const DiagramContext = createContext<DiagramEnv>({ width: 720, rows: [], inFrame: false });

/** The frame width and rows of the diagram being drawn. */
export function useDiagram(): DiagramEnv {
  return useContext(DiagramContext);
}
