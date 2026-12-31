#!/usr/bin/env node
// @ts-check
/**
 * The shared scripts of the canvas plugins (`vendor/canvas-design/plugin`) that doc-canvas uses:
 *
 *   node scripts/plugin.mjs notices [--check]   the licences of what is built in, in THIRD-PARTY-NOTICES.txt
 *   node scripts/plugin.mjs advisories          security notices for what is built in; needs a network
 *   node scripts/plugin.mjs names [--stdin]     names that must stay out of the repository (FORBIDDEN_TERMS)
 *   node scripts/plugin.mjs readme              whether the README was looked at since the last change (docs/readme-review.json)
 *
 * canvas-suite installs doc-canvas from its release branch, and its programs are in `dist/engine/`. So it keeps
 * its own scripts for putting the plugin together, trying it and publishing it.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkAdvisories } from '../vendor/canvas-design/plugin/advisories.mjs';
import { checkNames } from '../vendor/canvas-design/plugin/names.mjs';
import { notices } from '../vendor/canvas-design/plugin/notices.mjs';
import { reviewReadme } from '../vendor/canvas-design/plugin/readme.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const file = join(repo, 'THIRD-PARTY-NOTICES.txt');

/** @type {import('../vendor/canvas-design/plugin/canvas.mjs').Canvas} */
export const canvas = {
  // Where Cargo's workspace is.
  repo: join(repo, 'engine'),
  name: 'doc-canvas',
  // It names `@doc-canvas/export` among its dependencies, so that what only the scripts of the program use
  // is here too.
  page: '../packages/web',
  builds: [
    ['doc-canvas', 'x86_64-unknown-linux-musl'],
    ['doc-canvas', 'x86_64-pc-windows-gnu'],
  ],
  check: { use: async () => {} },
};

/**
 * What the shared script cannot find, because no package of its own says it: the fonts inside KaTeX and the
 * code that docx took over (`scripts/notices/`), and the libraries that crates here are ports of, which each
 * such crate names in its NOTICE.md.
 */
export function ownNotices() {
  const kept = join(repo, 'scripts/notices');
  const crates = join(repo, 'engine/crates');
  const files = [
    ...readdirSync(kept).map((name) => join(kept, name)),
    ...readdirSync(crates).map((name) => join(crates, name, 'NOTICE.md')),
  ];
  return files
    .filter((path) => existsSync(path))
    .sort()
    .map((path) => {
      const text = readFileSync(path, 'utf8').replace(/\r\n/g, '\n').trim();
      if (!path.endsWith('NOTICE.md')) return text;
      // Its Markdown, as plain text.
      const plain = text.replace(/^# Notices\n+/, '').replace(/^```.*\n/gm, '');
      return `Ported to Rust in engine/crates/${basename(dirname(path))}\n\n${plain}`;
    });
}

/** The whole file. */
export function allNotices() {
  const rule = `\n\n${'-'.repeat(96)}\n\n`;
  return [notices(canvas).trimEnd(), ...ownNotices()].join(rule) + '\n';
}

/** @param {string[]} args */
async function run([script, ...options]) {
  if (script === 'advisories') return checkAdvisories(canvas);
  if (script === 'names') return checkNames(repo, options);
  if (script === 'readme') return reviewReadme(repo, options);
  if (script !== 'notices') throw new Error('Say which: notices, advisories, names or readme');
  const now = allNotices();
  if (!options.includes('--check')) {
    writeFileSync(file, now);
    console.log(`Wrote THIRD-PARTY-NOTICES.txt (${Math.round(now.length / 1024)} KB)`);
    return true;
  }
  const same = existsSync(file) && readFileSync(file, 'utf8') === now;
  if (!same) {
    console.error('THIRD-PARTY-NOTICES.txt is out of date. Run: node scripts/plugin.mjs notices');
  }
  return same;
}

if (process.argv[1] === fileURLToPath(import.meta.url) && !(await run(process.argv.slice(2)))) {
  process.exitCode = 1;
}
