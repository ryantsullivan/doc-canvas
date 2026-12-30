import { contrastReport, kitCss, validateKit, type PartialThemeTokens } from '@canvas/design/kit';
import { ROUTES, type KitProblem, type KitSummary } from '@doc-canvas/core';

export type { KitProblem };
import { announce } from '../../lib/announce';
import { clearNotice, notify } from '../../lib/notice';

export interface KitsState {
  /** Installed and local kits, as the studio lists them. */
  kits: KitSummary[];
  /** The kit in use for this repo; null is the neutral theme. */
  active: string | null;
  problems: KitProblem[];
  /** Kit ids whose colours fail the AA contrast checks. */
  hardToRead: string[];
  /** The kit whose files are loading after the person chose it. */
  loading: string | null;
}

const STYLE_ID = 'dc-kit-style';
let state: KitsState = { kits: [], active: null, problems: [], hardToRead: [], loading: null };
const listeners = new Set<() => void>();

function set(patch: Partial<KitsState>): void {
  state = { ...state, ...patch };
  for (const fn of listeners) fn();
}

export const kitsStore = {
  get: (): KitsState => state,
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

/** The URL the studio serves a kit's file at. */
export function kitFileUrl(id: string, file: string): string {
  return `${ROUTES.kitFiles}${encodeURIComponent(id)}/${file.split('/').map(encodeURIComponent).join('/')}`;
}

interface LoadedKit {
  css: string;
  hardToRead: boolean;
}

/** Reads a kit's manifest and token files and builds its stylesheet. Throws a plain sentence. */
export async function loadKit(id: string): Promise<LoadedKit> {
  const read = async (file: string): Promise<unknown> => {
    const res = await fetch(kitFileUrl(id, file), { cache: 'no-store' });
    if (!res.ok) throw new Error(`The kit file ${file} could not be read.`);
    return res.json();
  };
  const result = validateKit(await read('kit.json'));
  if (!result.ok) throw new Error(result.errors[0] ?? 'The kit is not valid.');
  const { kit } = result;
  const tokens: PartialThemeTokens = {};
  await Promise.all(
    (['light', 'dark', 'base'] as const).map(async (which) => {
      const file = kit.tokens[which];
      if (file) tokens[which] = (await read(file)) as PartialThemeTokens[typeof which];
    }),
  );
  return {
    css: kitCss({ kit, tokens, fileUrl: (file) => kitFileUrl(id, file) }),
    hardToRead: !contrastReport(tokens).ok,
  };
}

/** Puts a kit's stylesheet on the page, or takes it away for the neutral theme. */
let applied: string | null = null;

function apply(id: string | null, css = ''): void {
  applied = id;
  const root = document.documentElement;
  let style = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!id) {
    style?.remove();
    delete root.dataset.kit;
    return;
  }
  if (!style) {
    style = document.createElement('style');
    style.id = STYLE_ID;
    document.head.append(style);
  }
  style.textContent = css;
  root.dataset.kit = id;
}

function markReadability(id: string, hard: boolean): void {
  const others = state.hardToRead.filter((k) => k !== id);
  set({ hardToRead: hard ? [...others, id] : others });
}

const message = (err: unknown) =>
  err instanceof Error ? err.message : 'The kit could not be loaded.';

// Every load and every choice takes a ticket; a result whose ticket is no longer the latest is
// ignored, so quick choices and a menu refresh never undo the person's last click.
let latest = 0;
const isLatest = (ticket: number) => ticket === latest;

type Shown = 'shown' | 'stale' | { failed: string };

/** Loads and applies a kit (or the neutral theme). On failure nothing on the page changes. */
async function show(id: string | null, ticket: number): Promise<Shown> {
  if (!id) {
    apply(null);
    set({ loading: null });
    return 'shown';
  }
  set({ loading: id });
  try {
    const loaded = await loadKit(id);
    if (!isLatest(ticket)) return 'stale';
    apply(id, loaded.css);
    markReadability(id, loaded.hardToRead);
    return 'shown';
  } catch (err) {
    return isLatest(ticket) ? { failed: message(err) } : 'stale';
  } finally {
    if (isLatest(ticket)) set({ loading: null });
  }
}

interface KitsResponse {
  kits: KitSummary[];
  active: string | null;
  problems?: KitProblem[];
}

function take(body: KitsResponse): void {
  const kits = [...body.kits].sort((a, b) => a.label.localeCompare(b.label));
  set({ kits, active: body.active, problems: body.problems ?? [] });
}

/** The saved kit that last failed to load, so the reason is announced once, not on every refresh. */
let reported: string | null = null;

/** Reads the kits from the studio and applies the active one. Safe to call again to refresh. */
export async function loadKits(): Promise<void> {
  // The person's choice in flight wins; it reads the studio's answer itself.
  if (choosing) return;
  const ticket = ++latest;
  let body: KitsResponse;
  try {
    const res = await fetch(ROUTES.kits, { cache: 'no-store' });
    if (!res.ok) return;
    body = (await res.json()) as KitsResponse;
  } catch {
    return; // No studio, or no kits: the neutral theme stays.
  }
  if (!isLatest(ticket)) return;
  take(body);
  // A local kit is being worked on, so its files are read again each time.
  const local = state.kits.find((k) => k.id === body.active)?.source === 'local';
  if (body.active === applied && !local) return;
  const result = await show(body.active, ticket);
  if (typeof result !== 'object') {
    reported = null;
    return;
  }
  // The saved kit cannot be used: show the neutral theme, and say so in the menu and once aloud.
  apply(null);
  set({ active: null });
  if (reported !== body.active) {
    reported = body.active;
    notify(`${result.failed} Showing the neutral theme.`);
  }
}

/** Checks each listed kit's contrast, for the notes in the menu. */
export async function checkKits(): Promise<void> {
  await Promise.all(
    state.kits.map(async (k) => {
      try {
        markReadability(k.id, (await loadKit(k.id)).hardToRead);
      } catch {
        // A kit that cannot be read shows its problem when chosen.
      }
    }),
  );
}

export const labelOf = (id: string | null) =>
  id ? (state.kits.find((k) => k.id === id)?.label ?? id) : 'Neutral';

/** Chooses the kit for this repo (null for the neutral theme) and applies it. */
let choosing = 0;

export async function chooseKit(id: string | null): Promise<void> {
  choosing++;
  try {
    await choose(id);
  } finally {
    choosing--;
  }
}

async function choose(id: string | null): Promise<void> {
  const ticket = ++latest;
  const previous = applied;
  set({ active: id });
  const result = await show(id, ticket);
  if (result === 'stale') return;
  if (typeof result === 'object') {
    set({ active: previous });
    notify(`${result.failed} Still showing ${labelOf(previous)}.`);
    return;
  }
  let saved = true;
  try {
    const res = await fetch(ROUTES.kits, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ active: id }),
    });
    if (!isLatest(ticket)) return;
    if (res.ok) take((await res.json()) as KitsResponse);
    else saved = false;
  } catch {
    // The studio is away: the choice applies on this page, and the studio keeps its own.
  }
  if (!isLatest(ticket)) return;
  if (saved) {
    clearNotice();
    announce(`${labelOf(id)} theme.`);
    return;
  }
  // The studio refused (the kit was removed, for example): go back to what it has saved.
  notify(`The ${labelOf(id)} kit could not be saved for this project.`);
  choosing--;
  try {
    await loadKits();
  } finally {
    choosing++;
  }
}
