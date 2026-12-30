// Brand kits for the dev server and e2e, shaped like the studio's GET/POST /api/doc/kits and
// GET /api/doc/kits/<id>/<file>. Each folder in dev/kits is a kit plugin; one named local-* stands in for
// the local kit folder setting.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { validateKit } from '@canvas/design/kit';

interface Found {
  id: string;
  label: string;
  version: string;
  source: 'plugin' | 'local';
  root: string;
}

export function devKits(dir: string) {
  // The chosen kit, per test: e2e workers share this server, so each keeps its own choice under the
  // `dc-dev-kits` cookie (no cookie: the shared default).
  const actives = new Map<string, string | null>();
  const scan = () => {
    const kits: Found[] = [];
    const problems: { source: 'plugin' | 'local'; name: string; errors: string[] }[] = [];
    for (const name of readdirSync(dir).sort()) {
      const root = path.join(dir, name, 'kit');
      const file = path.join(root, 'kit.json');
      if (!existsSync(file)) continue;
      const source = name.startsWith('local-') ? 'local' : 'plugin';
      const result = validateKit(JSON.parse(readFileSync(file, 'utf8')));
      if (!result.ok) problems.push({ source, name, errors: result.errors });
      else kits.push({ ...result.kit, source, root });
    }
    return { kits, problems };
  };
  const state = (who = '') => {
    const { kits, problems } = scan();
    let active = actives.get(who) ?? null;
    if (active && !kits.some((k) => k.id === active)) active = null;
    return {
      kits: kits.map(({ id, label, version, source }) => ({ id, label, version, source })),
      active,
      problems,
    };
  };
  return {
    state,
    setActive(id: string | null, who = ''): boolean {
      if (id !== null && !scan().kits.some((k) => k.id === id)) return false;
      actives.set(who, id);
      return true;
    },
    /** A kit's file, or null when it is not there or leaves the kit folder. */
    file(id: string, rel: string): Buffer | null {
      const kit = scan().kits.find((k) => k.id === id);
      if (!kit) return null;
      const full = path.resolve(kit.root, rel);
      if (!full.startsWith(kit.root + path.sep) || !existsSync(full)) return null;
      return readFileSync(full);
    },
  };
}
