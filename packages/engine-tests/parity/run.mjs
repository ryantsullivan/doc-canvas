/**
 * Checks that the Rust code in `engine/` gives the same results as the TypeScript that the page runs, on
 * fixtures and on generated files and edits:
 *
 *     pnpm engine:parity [--count 3000] [--seed 1]
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = fileURLToPath(new URL('.', import.meta.url));
const root = join(here, '../../..');
const engine = join(root, 'engine');
const target = process.env.CARGO_TARGET_DIR ?? join(engine, 'target');
execFileSync('cargo', ['build', '--release', '--quiet', '-p', 'parity'], {
  cwd: engine,
  stdio: 'inherit',
});

const out = mkdtempSync(join(tmpdir(), 'doc-canvas-parity-'));
try {
  const compare = join(out, 'compare.mjs');
  await build({
    entryPoints: [join(here, 'compare.ts')],
    outfile: compare,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'warning',
    banner: {
      js: "import { createRequire as requireFrom } from 'node:module'; const require = requireFrom(import.meta.url);",
    },
  });
  const result = spawnSync(process.execPath, [compare, ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: {
      ...process.env,
      PARITY_BIN: join(target, 'release', 'parity'),
      PARITY_ROOT: root,
    },
  });
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(out, { recursive: true, force: true });
}
