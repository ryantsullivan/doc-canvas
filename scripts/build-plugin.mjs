#!/usr/bin/env node
// @ts-check
/**
 * Makes `dist/`, all that the plugin runs besides its hooks: the program and the scripts that it runs
 * (`dist/engine/`), and the canvas (`dist/web/`). `pnpm build` runs this after the canvas is built.
 *
 *   node scripts/build-plugin.mjs [--without-program]
 *
 * The program is for the computer that this runs on, which needs Rust. The CI makes the ones for a release
 * itself, and puts them in `dist/engine/`.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { engineScripts } from './engine-scripts.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(repo, 'dist');

rmSync(dist, { recursive: true, force: true });
cpSync(join(repo, 'packages/web/dist'), join(dist, 'web'), { recursive: true });
await engineScripts(join(dist, 'engine'));

if (!process.argv.includes('--without-program')) {
  const engine = join(repo, 'engine');
  try {
    execFileSync('cargo', ['build', '--locked', '--release', '-p', 'doc-canvas'], {
      cwd: engine,
      stdio: 'inherit',
    });
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT') throw error;
    console.error(
      'The program of the plugin is written in Rust: install it from https://rustup.rs.',
    );
    process.exit(1);
  }
  const name = process.platform === 'win32' ? 'doc-canvas.exe' : 'doc-canvas';
  const target = process.env.CARGO_TARGET_DIR ?? join(engine, 'target');
  copyFileSync(join(resolve(engine, target), 'release', name), join(dist, 'engine', name));
}
