#!/usr/bin/env node
// @ts-check
/**
 * Decides which checks a run on GitHub needs, so that nobody waits for one that says nothing new. A check that
 * passed leaves an artifact named after a hash of the files it depends on. While those files stay the same it is not run again,
 * neither in the pull request nor on main after the merge. The slow checks wait until a pull request has the
 * label `ready to merge`, and the last check fails until all of them have passed.
 *
 *   node scripts/ci-plan.mjs          the plan, for the jobs that follow
 *   node scripts/ci-plan.mjs --done   whether everything has passed; reads the results of the jobs from NEEDS
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const LABEL = 'ready to merge';

const NOTES = /^(docs\/|CLAUDE\.md$|\.github\/workflows\/(evals|release)\.yml$)/;
/** What only the plugin as a whole has. */
const SHOWN = /^(README\.md$|assets\/|evals\/|agents\/|hooks\/|\.claude-plugin\/)/;

/**
 * The files that a check does not depend on. What is not named here counts, so a new folder runs every check.
 * @type {Record<string, RegExp[]>}
 */
export const WITHOUT = {
  check: [],
  page: [
    NOTES,
    SHOWN,
    /^(engine|skills)\//,
    /^packages\/engine-(tests|scripts)\//,
    /^\.mcp\.json$/,
  ],
  engine: [NOTES, SHOWN, /^packages\/(web|engine-tests)\//],
  // It compares what both make of the documents here too.
  parity: [/^CLAUDE\.md$/, /^(assets|evals|agents|hooks|packages\/web)\//],
  plugin: [NOTES],
  windows: [NOTES],
};

/**
 * @typedef {'run' | 'passed' | 'waits'} Step
 * @typedef {{ run: number, number: number, hasPlugin: boolean }} Passed A run in which a check passed.
 */

/**
 * A hash for each check of the files that it depends on.
 * @param {string} tree What `git ls-tree -r` prints: a mode, a type and a hash, a tab, and the path.
 * @returns {Record<string, string>}
 */
export function hashesOf(tree) {
  const lines = tree.split('\n').filter(Boolean);
  const hash = (/** @type {RegExp[]} */ without) =>
    createHash('sha256')
      .update(
        lines
          .filter((line) => !without.some((part) => part.test(line.slice(line.indexOf('\t') + 1))))
          .join('\n'),
      )
      .digest('hex')
      .slice(0, 20);
  return Object.fromEntries(
    Object.entries(WITHOUT).map(([name, without]) => [name, hash(without)]),
  );
}

/**
 * What each check does in this run, and the run that has the plugin when it is not made here.
 * @param {{
 *   isMain: boolean,
 *   isReady: boolean,
 *   passed: Record<string, Passed | undefined>,
 *   released: number,
 * }} about `released` is the number of the last release.
 * @returns {{ steps: Record<string, Step>, pluginRun: number | null }}
 */
export function plan({ isMain, isReady, passed, released }) {
  /** @type {Record<string, Step>} */
  const steps = {};
  for (const name of Object.keys(WITHOUT)) {
    if (passed[name]) steps[name] = 'passed';
    else steps[name] = isMain || isReady || name === 'check' ? 'run' : 'waits';
  }
  const made = passed.plugin;
  // Main publishes the plugin, and Windows tries it. It is kept for only a few days, and a release never has
  // a lower number than the one before it.
  const isWanted = isMain || steps.windows === 'run';
  const isThere = made?.hasPlugin && !(isMain && made.number < released);
  if (made && isWanted && !isThere) {
    // What is released was tried on both systems, so a new one is tried again.
    steps.plugin = 'run';
    steps.windows = 'run';
  }
  return { steps, pluginRun: steps.plugin === 'passed' && isThere ? made.run : null };
}

/**
 * What still has to pass, in words. Nothing when all is well.
 * @param {Record<string, { result: string, outputs?: Record<string, string> }>} needs The jobs before this one.
 */
export function missing(needs) {
  const { plan: planned, ...jobs } = needs;
  if (planned?.result !== 'success') return ['The plan of the checks failed.'];
  return Object.entries(jobs).flatMap(([name, { result }]) => {
    const step = planned.outputs?.[name];
    if (step === 'passed' || (step === 'run' && result === 'success')) return [];
    return step === 'waits'
      ? [`${name}: waits for the label "${LABEL}".`]
      : [`${name}: ${result === 'skipped' ? 'did not run' : result}.`];
  });
}

/** @param {string} path */
async function github(path) {
  const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_TOKEN } = process.env;
  const response = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/${path}`, {
    headers: { authorization: `Bearer ${GITHUB_TOKEN}`, accept: 'application/vnd.github+json' },
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GitHub answered ${response.status} for ${path}`);
  return response.json();
}

/** @typedef {{ expired: boolean, workflow_run: { id: number } }} Artifact */

/** The newest run in which this check passed with the same files. @param {string} artifact */
async function passedIn(artifact) {
  const found = await github(`actions/artifacts?name=${artifact}&per_page=100`);
  const runs = /** @type {Artifact[]} */ (found?.artifacts ?? [])
    .filter((one) => !one.expired)
    .map((one) => one.workflow_run.id);
  if (!runs.length) return undefined;
  const run = Math.max(...runs);
  const made = await github(`actions/runs/${run}/artifacts?name=engine-plugin`);
  const hasPlugin = /** @type {Artifact[]} */ (made?.artifacts ?? []).some((one) => !one.expired);
  const about = await github(`actions/runs/${run}`);
  // Only what this workflow found out in this repository counts, not in a fork or by another workflow.
  const isOurs =
    about?.path.split('@')[0] === '.github/workflows/ci.yml' &&
    about.head_repository?.id === about.repository.id;
  return isOurs ? { run, number: Number(about.run_number), hasPlugin } : undefined;
}

/** The number of the last release: the last part of its version. */
async function lastRelease() {
  const file = await github('contents/.claude-plugin/plugin.json?ref=release');
  if (!file) return 0;
  const { version } = JSON.parse(Buffer.from(file.content, 'base64').toString());
  return Number(String(version).split('.')[2]) || 0;
}

async function makePlan() {
  const hashes = hashesOf(
    execFileSync('git', ['ls-tree', '-r', 'HEAD'], { encoding: 'utf8', maxBuffer: 1e8 }),
  );
  /** @type {Record<string, Passed | undefined>} */
  const passed = {};
  await Promise.all(
    Object.entries(hashes).map(async ([name, hash]) => {
      passed[name] = await passedIn(`passed-${name}-${hash}`);
    }),
  );
  const isMain = process.env.GITHUB_EVENT_NAME === 'push';
  const isReady = process.env.IS_READY === 'true';
  const released = isMain ? await lastRelease() : 0;
  const { steps, pluginRun } = plan({ isMain, isReady, passed, released });
  const lines = Object.entries(steps).flatMap(([name, step]) => [
    `${name}=${step}`,
    `${name}-mark=passed-${name}-${hashes[name]}`,
  ]);
  lines.push(`plugin-run=${pluginRun ?? process.env.GITHUB_RUN_ID}`);
  console.log(lines.join('\n'));
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, lines.join('\n') + '\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--done') {
    const left = missing(JSON.parse(process.env.NEEDS ?? '{}'));
    for (const line of left) console.log(`::error::${line}`);
    if (left.length) process.exitCode = 1;
    else console.log('Everything has passed.');
  } else await makePlan();
}
