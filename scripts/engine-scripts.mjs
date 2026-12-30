#!/usr/bin/env node
// @ts-check
/**
 * Builds the scripts that the engine runs for diagrams, checks and exports (packages/engine-scripts),
 * and copies the fonts for its pictures, into `dist/engine/`. Each script starts in a process of its
 * own, so only what it needs goes into it.
 *
 *   node scripts/engine-scripts.mjs [folder]
 */
import { build } from 'esbuild';
import { cpSync, mkdirSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const diagram = join(repo, 'packages/diagram/node_modules');

/** Only what the scripts use of a package. */
/** @type {import('esbuild').Plugin} */
const small = {
  name: 'small',
  setup(build) {
    // The real folder, where the packages that these need are.
    const at = (/** @type {string} */ name, /** @type {string} */ file) => ({
      path: join(realpathSync(join(diagram, name)), file),
    });
    build.onResolve({ filter: /^react-dom\/server$/ }, () =>
      at('react-dom', 'cjs/react-dom-server-legacy.browser.production.js'),
    );
    // One copy of it, for acorn-jsx too.
    build.onResolve({ filter: /^acorn$/ }, () => at('acorn', 'dist/acorn.js'));
    build.onResolve({ filter: /^@doc-canvas\/core$/ }, () => ({
      path: 'core',
      namespace: 'small',
    }));
    build.onLoad({ filter: /.*/, namespace: 'small' }, () => ({
      contents: `export * from './anchor.js'; export * from './ai.js'; export * from './protocol.js'; export * from './sidecar.js'; export * from './words.js'; export * from './block-comment.js';`,
      resolveDir: join(repo, 'packages/core/src'),
    }));
  },
};

/** @param {string} folder */
export async function engineScripts(folder) {
  const source = join(repo, 'packages/engine-scripts/src');
  await build({
    entryPoints: ['diagram', 'draw', 'export'].map((name) => join(source, `${name}.ts`)),
    outdir: folder,
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'es2023',
    minify: true,
    legalComments: 'eof',
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'warning',
    plugins: [small],
  });
  // The fonts of the pictures, the same as those that the diagram package measures with.
  mkdirSync(join(folder, 'fonts'), { recursive: true });
  for (const font of ['400Regular/Inter_400Regular.ttf', '600SemiBold/Inter_600SemiBold.ttf'])
    cpSync(join(diagram, '@expo-google-fonts/inter', font), join(folder, 'fonts', basename(font)));
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))
  await engineScripts(resolve(process.argv[2] ?? join(repo, 'dist/engine')));
