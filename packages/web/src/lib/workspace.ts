import { useEffect, useState } from 'react';
import { ROUTES, type WorkspaceInfo } from '@doc-canvas/core';
import { rememberPerson } from './user';

let workspace: Promise<Partial<WorkspaceInfo>> | null = null;

/**
 * What the studio says about the repo and the person (`/api/doc/workspace`), read once per page.
 * Without the docs: the studio reads every file to list them, and the open document would wait for it.
 */
export function loadWorkspace(): Promise<Partial<WorkspaceInfo>> {
  workspace ??= fetch(`${ROUTES.workspace}?docs=none`)
    .then((r) =>
      r.ok ? (r.json() as Promise<Partial<WorkspaceInfo>>) : ({} as Partial<WorkspaceInfo>),
    )
    .then((w) => {
      if (w.person !== undefined) rememberPerson(w.person);
      return w;
    })
    .catch(() => {
      workspace = null; // Ask again next time: the studio may be back.
      return {};
    });
  return workspace;
}

/** The frame origin's base URL. */
async function loadFrameBase(): Promise<string | null> {
  const { frame } = await loadWorkspace();
  return typeof frame === 'string' && frame ? frame.replace(/\/+$/, '') : null;
}

/**
 * Where sandboxed frames load from: a base URL, null when the studio runs without a frame origin,
 * or undefined while it is being read.
 */
export function useFrameBase(): string | null | undefined {
  const [base, setBase] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void loadFrameBase().then((b) => live && setBase(b));
    return () => {
      live = false;
    };
  }, []);
  return base;
}
