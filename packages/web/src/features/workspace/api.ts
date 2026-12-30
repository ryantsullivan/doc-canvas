import { ROUTES, type DocSummary } from '@doc-canvas/core';
import { forgetStarted } from '../firstSteps/blank';

/** Why the studio did not do something, in a sentence for the person. */
export class Refused extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function post<T>(route: string, body: unknown): Promise<T> {
  const res = await fetch(route, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }).catch(() => {
    throw new Refused('The canvas is not answering. Try again in a moment.', 0);
  });
  const answer = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Refused(answer.error ?? 'That did not work. Try again.', res.status);
  return answer;
}

/** The docs that have these words in one of their lines, with that line. */
export async function searchText(words: string): Promise<{ path: string; text: string }[]> {
  const res = await fetch(`${ROUTES.search}?${new URLSearchParams({ q: words })}`);
  if (!res.ok) throw new Refused('The canvas is not answering. Try again in a moment.', res.status);
  return ((await res.json()) as { results: { path: string; text: string }[] }).results;
}

/** Asks Claude to write the first draft of a doc that was just made, and answers with the request's id. */
export async function askForDraft(
  path: string,
  title: string,
  brief: string,
  template?: string,
): Promise<string> {
  const about = brief.trim() || 'Write a first draft.';
  const shape =
    template &&
    `It starts as the template “${template}”: keep its headings and write over its hints.`;
  const res = await fetch('/api/home/ask', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      text: shape ? `${about}\n\n${shape}` : about,
      file: { kind: 'doc', path, title },
      begins: true,
    }),
  }).catch(() => {
    throw new Refused('The canvas is not answering. Try again in a moment.', 0);
  });
  if (res.ok) return ((await res.json()) as { id: string }).id;
  const isPlain = res.headers.get('content-type')?.startsWith('text/plain');
  throw new Refused((isPlain && (await res.text())) || 'Try again in a moment.', res.status);
}

/** Makes a blank doc in the first of `paths` that is free, and answers with its path. */
export async function createDoc(title: string, paths: (n: number) => string): Promise<string> {
  // What is there now is passed over; the studio still refuses a file that came since.
  const taken = await fetch(ROUTES.workspace, { cache: 'no-store' })
    .then(async (res) => (res.ok ? ((await res.json()) as { docs: DocSummary[] }).docs : []))
    .then((docs) => new Set(docs.map((d) => d.path.toLowerCase())))
    .catch(() => new Set<string>());
  for (let n = 1; ; n++) {
    if (n < 100 && taken.has(paths(n).toLowerCase())) continue;
    try {
      const made = await post<{ path: string }>(ROUTES.createDoc, {
        path: paths(n),
        title,
        exclusive: true,
      });
      forgetStarted(made.path);
      return made.path;
    } catch (err) {
      if (!(err instanceof Refused && err.status === 409) || n === 100) throw err;
    }
  }
}

export const copyDoc = (path: string): Promise<string> =>
  post<{ path: string }>(ROUTES.copyDoc, { path }).then((a) => a.path);

/** Answers with the id that brings the doc back. */
export const deleteDoc = (path: string): Promise<string> =>
  post<{ id: string }>(ROUTES.deleteDoc, { path }).then((a) => a.id);

export const undeleteDoc = (id: string): Promise<void> =>
  post<object>(ROUTES.undeleteDoc, { id }).then(() => {});
