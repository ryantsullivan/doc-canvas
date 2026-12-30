export interface LocalUser {
  name: string;
  color: string;
}

const KEY = 'doc-canvas:user';
/** The person's name in git, as the studio last gave it. */
const GIT_NAME = 'doc-canvas:git-name';
/** Goes on what a person writes while their name is not known. It is read by others, too. */
const NO_NAME = 'Someone';
/** What this canvas wrote for the person before it took their name from git. */
const FORMERLY = 'You';

/**
 * The default caret colour. Awareness only carries hex colours, so the canvas shows this one as the
 * theme's accent, which keeps the caret and its label readable in light and dark.
 */
export const DEFAULT_COLOR = '#2b5a87';

/**
 * Colours arrive from other clients through awareness, so only a plain hex colour or a design token
 * is accepted; anything else could inject CSS.
 */
export function safeColor(color: unknown): string {
  if (typeof color !== 'string') return DEFAULT_COLOR;
  return /^#[0-9a-f]{3,8}$/i.test(color) || /^var\(--color-[a-z0-9-]+\)$/.test(color)
    ? color
    : DEFAULT_COLOR;
}

/** Keeps the name that git has for the person, so that the next page has it from the start. */
export function rememberPerson(name: string | null): void {
  try {
    if (name) localStorage.setItem(GIT_NAME, name);
    else localStorage.removeItem(GIT_NAME);
  } catch {
    // Without storage the name is only on what is written from now on.
  }
  person = name;
}

let person: string | null | undefined;

/**
 * The person at this browser. The name goes on their caret and on what they write, for others to
 * read. On this page it is shown as "You": see `shownName`.
 */
export function localUser(): LocalUser {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<LocalUser> | null;
    if (saved?.name) return { name: saved.name, color: safeColor(saved.color) };
  } catch {
    // Storage may be unavailable; fall back to the default.
  }
  return { name: gitName() || NO_NAME, color: DEFAULT_COLOR };
}

function gitName(): string | null {
  if (person !== undefined) return person;
  try {
    return localStorage.getItem(GIT_NAME);
  } catch {
    return null;
  }
}

/** Whether a person's name on a comment or a suggestion is that of the person at this browser. */
export function isMyName(name: string): boolean {
  return name === localUser().name || name === FORMERLY;
}

/** A person's name as this page shows it. */
export function shownName(name: string): string {
  return isMyName(name) ? 'You' : name;
}
