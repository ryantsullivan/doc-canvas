#!/usr/bin/env node
// @ts-check
/**
 * Runs the real Claude Code with this plugin and a scripted model, and checks that a comment posted in
 * the canvas wakes a session that waits for its next message, as one in a desktop app or an editor
 * does, that such a session ends when its program closes it, and a print-mode run by itself, and that two
 * subagents that write in one doc are told apart. Needs `pnpm build` and `claude` on the PATH.
 *
 * Usage: node packages/engine-tests/wake/check.mjs [folder of the plugin]
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { WebsocketProvider } from 'y-websocket';
import * as Y from 'yjs';
import { startModel } from './model.mjs';

const plugin = resolve(
  process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '../../..'),
);
const windows = process.platform === 'win32';
const work = mkdtempSync(join(tmpdir(), 'doc-canvas-wake-'));
const root = join(work, 'repo');
const model = await startModel();
/** @type {import('node:child_process').ChildProcess[]} */
const started = [];
/** What Claude Code printed, shown when the check fails. */
let said = '';

try {
  execFileSync('git', ['init', '-q', root]);
  writeFileSync(join(root, 'plan.md'), '# Plan\n\nApprovals take four days.\n');
  await commentWakesAnOpenSession();
  await printModeEnds();
  await subagentsShareADoc();
} catch (error) {
  console.error(error);
  showState();
  console.error(
    said
      .split('\n')
      .map((line) => line.slice(0, 600))
      .slice(-20)
      .join('\n'),
  );
  process.exitCode = 1;
} finally {
  for (const child of started) stop(child);
  model.close();
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
process.exit();

async function commentWakesAnOpenSession() {
  const claude = start([
    '-p',
    '--verbose',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
  ]);
  const message = { role: 'user', content: 'open plan' };
  claude.child.stdin?.write(JSON.stringify({ type: 'user', message }) + '\n');
  const info = await until('the canvas to open plan.md', () => {
    const file = JSON.parse(readFileSync(join(root, '.doc-canvas', 'studio.json'), 'utf8'));
    return file.open?.includes('plan.md') && file;
  });
  const page = await openPage(info);
  await until('Claude to listen', () => page.meta.get('claudeListening') === true);
  console.log('Claude is listening.');
  for (const id of ['c_first', 'c_second']) {
    page.comment(id);
    const at = Date.now();
    await until('an answer', () => page.threads.get(id)?.comments.length === 2);
    console.log(`Claude answered ${id} after ${Date.now() - at} ms.`);
    await until('Claude to listen again', () => page.meta.get('claudeListening') === true);
  }
  page.close();
  // Claude Code gives a hook that still waits half a minute, then ends.
  claude.child.stdin?.end();
  await endOf('A session whose program has closed it', claude.ended);
}

async function printModeEnds() {
  const claude = start(['-p', 'open plan']);
  claude.child.stdin?.end();
  await endOf('A print-mode run', claude.ended);
}

/** Two subagents write at once. The page shows each under a name of its own, and takes it away when it ends. */
async function subagentsShareADoc() {
  writeFileSync(join(root, 'plan.md'), '# Plan\n\n## Costs\n\n## Risks\n');
  const claude = start([
    ...['-p', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json'],
  ]);
  const message = { role: 'user', content: 'open plan with two writers' };
  claude.child.stdin?.write(JSON.stringify({ type: 'user', message }) + '\n');
  const info = await until('the canvas to open plan.md again', () => {
    const file = JSON.parse(readFileSync(join(root, '.doc-canvas', 'studio.json'), 'utf8'));
    return file.open?.includes('plan.md') && file;
  });
  const page = await openPage(info);
  await until('two writers on the page', () => page.claudes().join() === 'AI 2,AI 3');
  console.log('The page shows both writers.');
  await until('both sections', () => {
    const text = readFileSync(join(root, 'plan.md'), 'utf8');
    return text.includes('Costs 6.') && text.includes('Risks 6.');
  });
  model.endWriters();
  await until('the writers to leave', () => page.claudes().length === 0);
  console.log('Both sections are written, and the writers have left.');
  page.close();
  claude.child.stdin?.end();
  await endOf('A session with subagents', claude.ended);
}

/** @param {string} what @param {Promise<number | null>} ended */
async function endOf(what, ended) {
  const at = Date.now();
  const code = await Promise.race([ended, pause(60_000).then(() => 'still running')]);
  if (code !== 0) throw new Error(`${what} should end by itself, but got: ${code}.`);
  console.log(`${what} ended after ${Date.now() - at} ms.`);
}

/** @param {string[]} args */
function start(args) {
  /** @type {NodeJS.ProcessEnv} */
  const env = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ANTHROPIC)/.test(k)),
    ),
    HOME: work,
    USERPROFILE: work,
    ANTHROPIC_BASE_URL: model.url,
    ANTHROPIC_API_KEY: 'scripted-model',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  };
  const all = [...args, '--plugin-dir', plugin, '--allowedTools', 'mcp__plugin_doc-canvas_studio'];
  // On Windows npm installs `claude` as a .cmd file, which only a shell can run.
  const quoted = windows ? all.map((arg) => (/\s/.test(arg) ? `"${arg}"` : arg)) : all;
  const child = spawn('claude', quoted, { cwd: root, env, shell: windows });
  started.push(child);
  child.stderr.pipe(process.stderr);
  child.stdout.on('data', (chunk) => (said += chunk));
  /** @type {Promise<number | null>} */
  const ended = new Promise((resolve, reject) => {
    child.on('exit', resolve);
    child.on('error', reject);
  });
  ended.catch(() => {});
  return { child, ended };
}

/** @param {import('node:child_process').ChildProcess} child */
function stop(child) {
  if (child.exitCode !== null || !child.pid) return;
  if (!windows) child.kill();
  else {
    try {
      // The shell and the Claude Code it runs.
      execFileSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
    } catch {
      // It has just ended.
    }
  }
}

/** Joins the doc as a page of the canvas does. @param {{ port: number, url: string }} info */
async function openPage({ port, url }) {
  const token = new URL(url).searchParams.get('token');
  class Socket extends WebSocket {
    /** @param {string} address */
    constructor(address) {
      super(address, {
        headers: {
          Origin: `http://127.0.0.1:${port}`,
          Cookie: `dc_token_${port}=${token}`,
          // The same for the version on the shared engine.
          'X-Canvas-Token': token ?? '',
        },
      });
    }
  }
  const ydoc = new Y.Doc();
  const provider = new WebsocketProvider(`ws://127.0.0.1:${port}`, 'ws', ydoc, {
    params: { doc: 'doc:plan.md' },
    WebSocketPolyfill: /** @type {any} */ (Socket),
    disableBc: true,
  });
  await until('the page to load', () => provider.synced);
  /** @type {Y.Map<{ comments: object[] }>} */
  const threads = ydoc.getMap('threads');
  const anchor = { quote: 'four days', prefix: 'Approvals take ', suffix: '.' };
  return {
    meta: ydoc.getMap('meta'),
    threads,
    close: () => provider.destroy(),
    /** The names of the Claudes that share the work. */
    claudes: () =>
      [...provider.awareness.getStates().values()]
        .flatMap(({ user }) => (user?.kind === 'claude' && user.name !== 'AI' ? user.name : []))
        .sort(),
    /** @param {string} id */
    comment: (id) => {
      const author = { name: 'Sam', kind: 'person' };
      const at = { createdAt: new Date().toISOString(), anchor, status: 'open', toClaude: true };
      const first = { id, threadId: id, author, body: '@Claude can this be one day?', ...at };
      threads.set(id, /** @type {any} */ ({ id, anchor, status: 'open', comments: [first] }));
    },
  };
}

/** @param {number} ms */
function pause(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * @template T
 * @param {string} what
 * @param {() => T} look
 * @returns {Promise<Exclude<T, false | undefined>>}
 */
async function until(what, look) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      const found = look();
      if (found) return /** @type {any} */ (found);
    } catch {
      // Not there yet.
    }
    await pause(50);
  }
  throw new Error(`Waited a minute for ${what}.`);
}

/** Prints the files the studio and the hooks share, which say who was listening. */
function showState() {
  for (const folder of ['studios', 'listeners', 'claims']) {
    const dir = join(root, '.doc-canvas', folder);
    try {
      for (const name of readdirSync(dir))
        console.error(folder, name, readFileSync(join(dir, name), 'utf8').trim());
    } catch {
      console.error(folder, 'none');
    }
  }
}
