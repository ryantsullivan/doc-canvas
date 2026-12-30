import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as KitsModule from '../src/features/kits/kits';

// A page with no DOM: just what the kit loader touches.
function fakeDocument() {
  const styles = new Map<string, { id: string; textContent: string; remove: () => void }>();
  const root = { dataset: {} as Record<string, string> };
  return {
    styles,
    root,
    doc: {
      documentElement: root,
      getElementById: (id: string) => styles.get(id) ?? null,
      createElement: () => {
        const el = { id: '', textContent: '', remove: () => styles.delete(el.id) };
        return el;
      },
      head: { append: (el: { id: string }) => styles.set(el.id, el as never) },
    },
  };
}

const kitJson = (id: string) => ({
  canvasKit: 1,
  id,
  label: id[0]!.toUpperCase() + id.slice(1),
  version: '1.0.0',
  tokens: { light: 'light.json' },
});
const summary = (id: string) => ({
  id,
  label: kitJson(id).label,
  version: '1.0.0',
  source: 'plugin',
});

/** A studio whose answers can be held back, to play out races. */
function fakeStudio() {
  let saved: string | null = null;
  const held = new Map<string, () => void>();
  const posts: (string | null)[] = [];
  const broken = new Set<string>();
  const refuse = new Set<string>();
  const reply = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const gate = [...held.keys()].find((k) => url.includes(k));
    if (gate) await new Promise<void>((r) => held.set(gate, r));
    if (url === '/api/doc/kits' && init?.method === 'POST') {
      const { active } = JSON.parse(String(init.body)) as { active: string | null };
      posts.push(active);
      if (active && refuse.has(active)) return reply({ error: 'No such kit' }, 404);
      saved = active;
    }
    if (url === '/api/doc/kits')
      return reply({ kits: ['harbor', 'dusk'].map(summary), active: saved });
    const m = /^\/api\/doc\/kits\/([^/]+)\/(.+)$/.exec(url);
    if (!m || broken.has(m[1]!)) return reply({}, 404);
    if (m[2] === 'kit.json') return reply(kitJson(m[1]!));
    return reply({ color: { $type: 'color', accent: { $value: '#0b5d4b' } } });
  });
  return {
    fetch,
    posts,
    broken,
    refuse,
    save: (id: string | null) => (saved = id),
    /** Holds every request whose URL contains `part` until `release(part)`. */
    hold: (part: string) => held.set(part, () => {}),
    release: (part: string) => {
      const r = held.get(part);
      held.delete(part);
      r?.();
    },
  };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  for (let i = 0; i < 10; i++) await tick();
};

let page: ReturnType<typeof fakeDocument>;
let studio: ReturnType<typeof fakeStudio>;
let kits: typeof KitsModule;

beforeEach(async () => {
  vi.resetModules();
  page = fakeDocument();
  studio = fakeStudio();
  kits = await import('../src/features/kits/kits');
  // After the import: other modules look at the real globals as they load.
  vi.stubGlobal('document', page.doc);
  vi.stubGlobal('fetch', studio.fetch);
});
afterEach(() => vi.unstubAllGlobals());

describe('brand kits in the canvas', () => {
  it('applies the saved kit at start-up', async () => {
    studio.save('harbor');
    await kits.loadKits();
    expect(page.root.dataset.kit).toBe('harbor');
    expect(page.styles.get('dc-kit-style')?.textContent).toContain('[data-kit="harbor"]');
  });

  it('ends on the last of two quick choices', async () => {
    await kits.loadKits();
    studio.hold('/api/doc/kits/harbor/');
    const first = kits.chooseKit('harbor');
    await tick();
    const second = kits.chooseKit('dusk');
    studio.release('/api/doc/kits/harbor/');
    await Promise.all([first, second]);
    await settle();
    expect(page.root.dataset.kit).toBe('dusk');
    expect(kits.kitsStore.get()).toMatchObject({ active: 'dusk', loading: null });
    expect(studio.posts).toEqual(['dusk']);
  });

  it('a menu refresh during a choice does not undo it', async () => {
    await kits.loadKits();
    studio.hold('/api/doc/kits/harbor/');
    const choice = kits.chooseKit('harbor');
    await tick();
    const refresh = kits.loadKits();
    studio.release('/api/doc/kits/harbor/');
    await Promise.all([choice, refresh]);
    await settle();
    expect(page.root.dataset.kit).toBe('harbor');
    expect(kits.kitsStore.get().active).toBe('harbor');
  });

  it('choosing Neutral while a kit loads clears the loading tag', async () => {
    await kits.loadKits();
    studio.hold('/api/doc/kits/harbor/');
    const first = kits.chooseKit('harbor');
    await tick();
    expect(kits.kitsStore.get().loading).toBe('harbor');
    await kits.chooseKit(null);
    studio.release('/api/doc/kits/harbor/');
    await first;
    await settle();
    expect(kits.kitsStore.get()).toMatchObject({ active: null, loading: null });
    expect(page.root.dataset.kit).toBeUndefined();
  });

  it('a saved kit that cannot load shows as Neutral in the menu', async () => {
    studio.save('harbor');
    studio.broken.add('harbor');
    await kits.loadKits();
    expect(page.root.dataset.kit).toBeUndefined();
    expect(kits.kitsStore.get().active).toBeNull();
  });

  it('a kit that fails to load keeps the current one', async () => {
    studio.save('dusk');
    await kits.loadKits();
    studio.broken.add('harbor');
    await kits.chooseKit('harbor');
    expect(page.root.dataset.kit).toBe('dusk');
    expect(kits.kitsStore.get().active).toBe('dusk');
    expect(studio.posts).toEqual([]);
  });

  it('a choice the studio refuses goes back to the saved kit', async () => {
    studio.save('dusk');
    await kits.loadKits();
    studio.refuse.add('harbor');
    await kits.chooseKit('harbor');
    await settle();
    expect(page.root.dataset.kit).toBe('dusk');
    expect(kits.kitsStore.get().active).toBe('dusk');
  });
});
