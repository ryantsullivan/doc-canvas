import { ROUTES, type DiagramState, type DiagramView } from '@doc-canvas/core';

/** A failed call, with the studio's own sentence and, for a label that broke the build, its issues. */
export class DiagramError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly issues: DiagramView['issues'] = [],
  ) {
    super(message);
  }
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: 'no-store', ...init });
  const body = (await res.json().catch(() => ({}))) as T & {
    error?: string;
    issues?: DiagramView['issues'];
  };
  if (!res.ok)
    throw new DiagramError(
      res.status,
      body.error ??
        (res.status === 422
          ? 'That change would stop the diagram from drawing, so it was not saved.'
          : 'The canvas did not answer. Try again in a moment.'),
      Array.isArray(body.issues) ? body.issues : [],
    );
  return body;
}

export const diagramApi = {
  view: (doc: string, file: string) =>
    call<DiagramView>(
      `${ROUTES.diagram}?doc=${encodeURIComponent(doc)}&file=${encodeURIComponent(file)}`,
    ),
  /** `before` is what new rows take the place of: they are refused when others are there by now. */
  setLabel: (path: string, file: string, label: string, text: string, before?: string) =>
    call<DiagramState>(ROUTES.diagramLabel, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path, file, label, text, before }),
    }),
};

/**
 * The diagram file a block's `src` names: `<name>.canvas/diagrams/<file>.svg`, relative to the doc.
 * Null for any other picture (an SVG drawn elsewhere has no module to edit).
 */
export function diagramFile(src: string): string | null {
  let path = src;
  try {
    path = decodeURI(src);
  } catch {
    // A src that is not valid percent-encoding is matched as written.
  }
  const m =
    /^(?:\.\/)?[^/]+\.canvas\/diagrams\/([a-z0-9][a-z0-9-]{0,47}(?:\.[a-f0-9]{8})?)\.svg$/.exec(
      path,
    );
  return m ? m[1]! : null;
}
