import type { Node as PMNode } from '@tiptap/pm/model';

/** Whether nothing is written yet but a title: the doc is as it was made. */
export function isUnwritten(doc: PMNode): boolean {
  for (let index = 0; index < doc.childCount; index++) {
    const node = doc.child(index);
    const isTitle = index === 0 && node.type.name === 'heading' && node.attrs.level === 1;
    // What is typed for the `/` menu is not written yet.
    const isEmpty =
      node.type.name === 'paragraph' &&
      node.content.size === node.textContent.length &&
      /^(\/[\p{L} ]*)?$/u.test(node.textContent);
    if (!isTitle && !isEmpty) return false;
  }
  return true;
}

const KEY = 'doc-canvas:started';
/** The docs remembered, the last ones first to stay. */
const MOST = 500;

function started(): string[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(list) ? list.filter((path) => typeof path === 'string') : [];
  } catch {
    return [];
  }
}

/** Whether the person has begun this doc, or closed the ways to begin it, in this browser. */
export const wasStarted = (path: string): boolean => started().includes(path);

/** For a doc made anew where another one was. */
export function forgetStarted(path: string): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(started().filter((other) => other !== path)));
  } catch {
    // Storage may be unavailable, and then nothing was remembered.
  }
}

export function rememberStarted(path: string): void {
  try {
    const others = started().filter((other) => other !== path);
    localStorage.setItem(KEY, JSON.stringify([...others, path].slice(-MOST)));
  } catch {
    // Storage may be unavailable; the ways to begin then stay away for this page only.
  }
}
