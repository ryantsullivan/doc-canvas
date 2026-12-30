#!/usr/bin/env node
// @ts-check
/**
 * Assembles the installable plugin tree: the plugin files from the repo root plus the built `dist/`,
 * and nothing a developer needs (sources, tests, CLAUDE.md, node_modules). CI validates this tree with
 * `claude plugin validate --strict`, and the release workflow pushes it to the `release` branch.
 *
 *   node scripts/assemble-plugin.mjs [--out out/plugin] [--require-dist] [--build <n>]
 *
 * `--build` sets the patch number of the manifest version to the release build number (`0.1.0`
 * becomes `0.1.57`), so each release compares as newer and installs from the release branch update.
 * `--require-dist` also checks that all that the plugin runs is built, with a program for each system in
 * `dist/engine/`: `doc-canvas` for Linux and `doc-canvas.exe` for Windows.
 */
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** What ships, relative to the repo root. Directories are copied whole, minus {@link EXCLUDE}. */
export const SHIPPED = [
  '.claude-plugin',
  '.mcp.json',
  'skills',
  'agents',
  'hooks',
  'templates',
  'evals',
  'assets',
  'dist',
  'README.md',
  'LICENSE',
  'THIRD-PARTY-NOTICES.txt',
];

/** Paths inside shipped folders that stay behind. */
export const EXCLUDE = [/^hooks\/test(\/|$)/, /^evals\/results(\/|$)/, /(^|\/)\.DS_Store$/];

/** The programs for Linux and for Windows, where the name of the first one starts the second. */
const PROGRAMS = ['dist/engine/doc-canvas', 'dist/engine/doc-canvas.exe'];

/** A single shipped file larger than this is a mistake, except the programs (about 25 MB). */
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_PROGRAM_BYTES = 40 * 1024 * 1024;

/**
 * Copies the plugin into `out` and returns the problems found in the result (empty when it is fine).
 * @param {string} repo
 * @param {string} out
 * @param {{ requireDist?: boolean, build?: string }} [options]
 * @returns {string[]}
 */
export function assemble(repo, out, options = {}) {
  // The output folder is emptied first, so it must be outside the repo or under its out/ folder.
  const fromOut = relative(out, repo);
  const fromRepo = relative(repo, out);
  const holdsRepo = fromOut === '' || (!fromOut.startsWith('..') && !isAbsolute(fromOut));
  const inRepo = !fromRepo.startsWith('..') && !isAbsolute(fromRepo);
  if (holdsRepo || (inRepo && !/^out([\\/]|$)/.test(fromRepo))) {
    throw new Error(
      `Refusing to assemble into ${out}: use a folder under out/ or outside the repo.`,
    );
  }
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  for (const entry of SHIPPED) {
    const from = join(repo, entry);
    if (!existsSync(from)) continue;
    cpSync(from, join(out, entry), {
      recursive: true,
      filter: (source) => {
        const rel = relative(repo, source).split('\\').join('/');
        return !EXCLUDE.some((pattern) => pattern.test(rel));
      },
    });
  }
  const readme = join(out, 'README.md');
  if (existsSync(readme)) writeFileSync(readme, withoutSourceOnly(readFileSync(readme, 'utf8')));
  if (options.build) stampVersion(out, options.build);
  return checkTree(out, options);
}

/**
 * The README as people who install the plugin get it: without the parts between
 * `<!-- source-only -->` and `<!-- /source-only -->`, which are for developers.
 * @param {string} text
 */
export function withoutSourceOnly(text) {
  const kept = text.replace(/<!-- source-only -->[^]*?<!-- \/source-only -->\s*/g, '');
  if (/<!-- \/?source-only -->/.test(kept))
    throw new Error('README.md: a source-only part is not opened and closed in order');
  return kept;
}

/**
 * @param {string} out
 * @param {string} build
 */
function stampVersion(out, build) {
  if (!/^\d+$/.test(build)) throw new Error(`Bad build number "${build}"`);
  const path = join(out, '.claude-plugin/plugin.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  const [major = '0', minor = '0'] = String(manifest.version ?? '0.0.0').split(/[.+-]/);
  manifest.version = `${major}.${minor}.${build}`;
  writeFileSync(path, JSON.stringify(manifest, null, 2) + '\n');
}

/**
 * Checks an assembled tree: no node_modules, links or oversized files, no top-level bin/, no network
 * hosts, and the icon and every file the MCP config and hooks run are present.
 * @param {string} root
 * @param {{ requireDist?: boolean }} [options]
 * @returns {string[]}
 */
export function checkTree(root, options = {}) {
  const problems = [];
  for (const file of walk(root)) {
    const rel = relative(root, file).split('\\').join('/');
    const stat = lstatSync(file);
    if (rel.split('/').includes('node_modules'))
      problems.push(`${rel}: node_modules must not ship`);
    else if (stat.isSymbolicLink()) problems.push(`${rel}: symbolic links do not survive install`);
    else if (stat.size > (PROGRAMS.includes(rel) ? MAX_PROGRAM_BYTES : MAX_FILE_BYTES))
      problems.push(`${rel}: ${stat.size} bytes is too large`);
  }
  if (!existsSync(join(root, 'THIRD-PARTY-NOTICES.txt')))
    problems.push('THIRD-PARTY-NOTICES.txt: missing');
  if (existsSync(join(root, 'bin'))) problems.push('bin/: a top-level bin/ folder is not allowed');

  const manifest = readJson(join(root, '.claude-plugin/plugin.json'));
  if (!manifest) problems.push('.claude-plugin/plugin.json: missing or not valid JSON');
  else if (!Array.isArray(manifest.network?.hosts) || manifest.network.hosts.length > 0) {
    problems.push('.claude-plugin/plugin.json: network.hosts must be an empty list');
  }
  if (manifest?.icon && !existsSync(join(root, manifest.icon)))
    problems.push(`${manifest.icon}: named as the plugin's icon but not shipped`);

  /** @type {string[]} */
  const runs = [];
  const mcp = readJson(join(root, '.mcp.json'));
  for (const server of Object.values(mcp?.mcpServers ?? {}))
    runs.push(server.command, ...(server.args ?? []));
  const hooks = readJson(join(root, 'hooks/hooks.json'));
  for (const groups of Object.values(hooks?.hooks ?? {})) {
    for (const group of /** @type {any[]} */ (groups)) {
      for (const hook of group.hooks ?? []) runs.push(hook.command, ...(hook.args ?? []));
    }
  }
  if (options.requireDist) runs.push(...PROGRAMS.map((path) => '${CLAUDE_PLUGIN_ROOT}/' + path));
  for (const arg of new Set(runs)) {
    if (typeof arg !== 'string' || !arg.includes('${CLAUDE_PLUGIN_ROOT}')) continue;
    const rel = arg.replace(/^.*\$\{CLAUDE_PLUGIN_ROOT\}\/?/, '');
    if (rel.startsWith('dist/') && !options.requireDist) continue;
    if (!existsSync(join(root, rel))) problems.push(`${rel}: run by the plugin but not shipped`);
  }
  return problems;
}

/**
 * @param {string} dir
 * @returns {Generator<string>}
 */
function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    yield path;
    if (entry.isDirectory()) yield* walk(path);
  }
}

/**
 * @param {string} path
 * @returns {any}
 */
function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const outIndex = args.indexOf('--out');
  const outArg = outIndex >= 0 ? args[outIndex + 1] : 'out/plugin';
  if (!outArg || outArg.startsWith('--')) {
    console.error('--out needs a folder, such as --out out/plugin');
    process.exit(1);
  }
  const out = resolve(outArg);
  const buildIndex = args.indexOf('--build');
  const build = buildIndex >= 0 ? args[buildIndex + 1] : undefined;
  const requireDist = args.includes('--require-dist');
  const problems = assemble(repo, out, { requireDist, build });
  if (problems.length > 0) {
    console.error(`The plugin tree in ${out} has ${problems.length} problem(s):`);
    for (const problem of problems) console.error(`- ${problem}`);
    process.exit(1);
  }
  console.log(`Assembled the plugin in ${out}`);
}
