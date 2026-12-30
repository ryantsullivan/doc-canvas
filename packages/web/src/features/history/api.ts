import { ROUTES } from '@doc-canvas/core';

export interface VersionEntry {
  id: string;
  kind: 'git' | 'snapshot';
  /** ISO date. */
  date: string;
  author: string;
  message: string;
}

/** An HTTP failure with the studio's own sentence, when it sent one. */
export class StudioError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: 'no-store', ...init });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok)
    throw new StudioError(
      res.status,
      body.error ?? 'The canvas did not answer. Try again in a moment.',
    );
  return body;
}

const post = <T>(url: string, body: unknown) =>
  call<T>(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

export const historyApi = {
  versions: (doc: string) =>
    call<{ versions: VersionEntry[] }>(`${ROUTES.history}?doc=${encodeURIComponent(doc)}`).then(
      (b) => b.versions,
    ),
  version: (doc: string, id: string) =>
    call<{ markdown: string }>(
      `${ROUTES.version}?doc=${encodeURIComponent(doc)}&id=${encodeURIComponent(id)}`,
    ).then((b) => b.markdown),
  restore: (path: string, id: string, mark?: string) =>
    post<{ restored: boolean; snapshot: string | null }>(ROUTES.restore, { path, id, mark }),
  /** With `redo`, brings back what was taken last. `stays`: someone changed what Claude did last. */
  undoClaude: (path: string, redo = false) =>
    post<{ undone: boolean; stays?: boolean; remaining: number }>(ROUTES.claudeUndo, {
      path,
      redo,
    }),
};
