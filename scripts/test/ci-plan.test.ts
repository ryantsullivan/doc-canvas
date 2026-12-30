import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { hashesOf, LABEL, missing, plan, WITHOUT } from '../ci-plan.mjs';

const FILES = [
  'README.md',
  'docs/PLAN.md',
  'engine/src/main.rs',
  'packages/web/src/App.tsx',
  'packages/core/src/index.ts',
  'packages/engine-tests/test/app.ts',
  '.github/workflows/ci.yml',
];
const tree = (changed = '') =>
  FILES.map((path) => `100644 blob ${path === changed ? 'new' : 'old'}\t${path}`).join('\n');
/** The checks that run again when this file changes. */
const touched = (path: string) => {
  const [before, after] = [hashesOf(tree()), hashesOf(tree(path))];
  return Object.keys(WITHOUT).filter((name) => before[name] !== after[name]);
};
const checks = Object.keys(WITHOUT);
const all = <T>(value: T) => Object.fromEntries(checks.map((name) => [name, value]));
const old = { run: 7, number: 70, hasPlugin: true };

describe('which checks a run on GitHub needs', () => {
  it('runs a check again only when a file changed that it depends on', () => {
    expect(touched('docs/PLAN.md')).toEqual(['check', 'parity']);
    expect(touched('README.md')).toEqual(['check', 'parity', 'plugin', 'windows']);
    expect(touched('packages/web/src/App.tsx')).toEqual(['check', 'page', 'plugin', 'windows']);
    expect(touched('engine/src/main.rs')).toEqual([
      'check',
      'engine',
      'parity',
      'plugin',
      'windows',
    ]);
    expect(touched('packages/engine-tests/test/app.ts')).toEqual([
      'check',
      'parity',
      'plugin',
      'windows',
    ]);
    expect(touched('packages/core/src/index.ts')).toEqual(checks);
    expect(touched('.github/workflows/ci.yml')).toEqual(checks);
  });

  it('keeps the slow checks until a pull request is ready', () => {
    const run = { isMain: false, passed: {}, released: 0 };
    expect(plan({ ...run, isReady: false }).steps).toEqual({ ...all('waits'), check: 'run' });
    expect(plan({ ...run, isReady: true }).steps).toEqual(all('run'));
  });

  it('takes over on main what passed in the pull request, with its plugin', () => {
    const run = { isMain: true, isReady: false, released: 69 };
    expect(plan({ ...run, passed: all(old) })).toEqual({ steps: all('passed'), pluginRun: 7 });
    expect(plan({ ...run, passed: {} }).steps).toEqual(all('run'));
    // It is made and tried again when it is gone, or older than what people have.
    const again = { ...all('passed'), plugin: 'run', windows: 'run' };
    const gone = { ...all(old), plugin: { ...old, hasPlugin: false } };
    expect(plan({ ...run, passed: gone })).toEqual({ steps: again, pluginRun: null });
    expect(plan({ ...run, passed: all(old), released: 71 }).steps).toEqual(again);
  });

  it('tries an earlier plugin on Windows when only that did not pass', () => {
    const run = { isMain: false, isReady: true, released: 0 };
    const passed = { ...all(old), windows: undefined };
    expect(plan({ ...run, passed })).toEqual({
      steps: { ...all('passed'), windows: 'run' },
      pluginRun: 7,
    });
    const gone = { ...passed, plugin: { ...old, hasPlugin: false } };
    expect(plan({ ...run, passed: gone }).steps).toMatchObject({ plugin: 'run', windows: 'run' });
    // While it waits, nothing is made for it.
    expect(plan({ ...run, isReady: false, passed: gone }).steps).toMatchObject({
      plugin: 'passed',
      windows: 'waits',
    });
  });

  it('is done only when every check has passed, now or before', () => {
    const needs = (steps: Record<string, string>, results: Record<string, string> = {}) => ({
      plan: { result: 'success', outputs: steps },
      ...Object.fromEntries(
        checks.map((name) => [
          name,
          { result: results[name] ?? (steps[name] === 'run' ? 'success' : 'skipped') },
        ]),
      ),
    });
    expect(missing(needs(all('run')))).toEqual([]);
    expect(missing(needs(all('passed')))).toEqual([]);
    expect(missing(needs({ ...all('waits'), check: 'run' }))).toHaveLength(5);
    expect(missing(needs(all('run'), { plugin: 'failure', windows: 'skipped' }))).toEqual([
      'plugin: failure.',
      'windows: did not run.',
    ]);
    expect(missing(needs(all('run'), { page: 'cancelled' }))).toEqual(['page: cancelled.']);
    expect(missing({ ...needs(all('passed')), plan: { result: 'failure' } })).toHaveLength(1);
    expect(missing({})).toHaveLength(1);
  });

  it('knows every check of the workflow, and its label', () => {
    const path = fileURLToPath(new URL('../../.github/workflows/ci.yml', import.meta.url));
    const text = readFileSync(path, 'utf8');
    const jobs = [...text.slice(text.indexOf('\njobs:')).matchAll(/^ {2}([a-z]+):$/gm)];
    expect(jobs.map((job) => job[1])).toEqual(['plan', ...checks, 'done']);
    expect(text).toContain(`needs: [plan, ${checks.join(', ')}]`);
    expect(text).toContain(`labels.*.name, '${LABEL}')`);
    for (const name of checks)
      expect(text).toContain(`name: \${{ needs.plan.outputs.${name}-mark }}`);
  });
});
