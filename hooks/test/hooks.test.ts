import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { needsClaude as coreNeedsClaude } from '../../packages/core/src/sidecar.js';
import {
  findSidecars,
  isInside,
  needsClaude,
  oneLine,
  pendingRequests,
  readStudio,
  studiosFor,
} from '../lib.mjs';
import {
  STALE_MS,
  claim,
  claimHolder,
  declinedWhy,
  confirmOwner,
  markSeen,
  requestKey,
} from '../claims.mjs';
import { listen, listenerPath } from '../listen.mjs';
import { argsOf, sessionKind, splitArgs } from '../session-kind.mjs';
import { editContext, quickCheck } from '../post-edit.mjs';
import { promptContext } from '../prompt-submit.mjs';
import { buildProblems, sessionContext } from '../session-start.mjs';

const hooksDir = dirname(dirname(fileURLToPath(import.meta.url)));
const pluginRoot = dirname(hooksDir);

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'doc-canvas-hooks-'));
  // The tests may themselves run inside Claude Code.
  vi.stubEnv('CLAUDE_PID', '');
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function write(path: string, content: string | object) {
  const full = join(root, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, typeof content === 'string' ? content : JSON.stringify(content));
}

let clock = 0;
function comment(
  doc: string,
  id: string,
  fields: Partial<{
    threadId: string;
    body: string;
    toClaude: boolean;
    status: 'open' | 'resolved';
    quote: string;
    part: { diagram: string; name: string; text?: string };
    author: 'person' | 'claude';
  }> = {},
) {
  const threadId = fields.threadId ?? id;
  const first = threadId === id;
  clock += 1000;
  write(`${doc.replace(/\.md$/, '.canvas')}/comments/${id}.json`, {
    id,
    threadId,
    author: {
      kind: fields.author ?? 'person',
      name: fields.author === 'claude' ? 'Claude' : 'Ana',
    },
    body: fields.body ?? 'A comment',
    createdAt: new Date(Date.UTC(2026, 11, 20) + clock).toISOString(),
    ...(first
      ? {
          anchor: {
            quote: fields.quote ?? (fields.part ? '' : 'the quoted text'),
            prefix: '',
            suffix: '',
            ...(fields.part ? { part: fields.part } : {}),
          },
          status: fields.status ?? 'open',
        }
      : {}),
    ...(fields.toClaude ? { toClaude: true } : {}),
  });
}

function studio(open: string[], pid = process.pid) {
  write('.doc-canvas/studio.json', {
    pid,
    port: 4417,
    url: 'http://127.0.0.1:4417/k/doc/?token=secret',
    startedAt: '2026-12-20T00:00:00Z',
    protocol: 1,
    open,
  });
}

function runHook(script: string, input: object, env: Record<string, string> = {}) {
  const out = execFileSync(process.execPath, [join(hooksDir, script)], {
    input: JSON.stringify(input),
    env: { ...process.env, CLAUDE_PROJECT_DIR: root, CLAUDE_PLUGIN_ROOT: pluginRoot, ...env },
    encoding: 'utf8',
  });
  return out ? JSON.parse(out) : null;
}

const state = (path: string) =>
  JSON.parse(readFileSync(join(root, '.doc-canvas', path), 'utf8')) as Record<string, unknown>;

/** Whether a hook waits to wake the session of a studio. */
const isHeard = (instance: string) =>
  readdirSync(join(root, '.doc-canvas/listeners')).some((name) => {
    const { pid, serves } = state(`listeners/${name}`);
    return pid === process.pid && (serves as string[]).includes(instance);
  });

describe('pending requests', () => {
  it('lists open threads whose newest comment asks Claude', () => {
    write('docs/prd.md', '# PRD\n');
    comment('docs/prd.md', 'c_1', { toClaude: true, body: '@Claude make this a table' });
    comment('docs/prd.md', 'c_2', { body: 'Just a note' });
    comment('docs/prd.md', 'c_3', { toClaude: true, status: 'resolved' });
    comment('docs/prd.md', 'c_4', { toClaude: true });
    comment('docs/prd.md', 'c_5', { threadId: 'c_4', author: 'claude', body: 'Done' });
    comment('docs/prd.md', 'c_6', { body: 'Can you add sources?' });
    comment('docs/prd.md', 'c_7', { threadId: 'c_6', toClaude: true, body: '@Claude please' });

    const pending = pendingRequests(root);
    expect(pending.map((p) => [p.threadId, p.commentId])).toEqual([
      ['c_1', 'c_1'],
      ['c_6', 'c_7'],
    ]);
    expect(pending[0]).toMatchObject({ doc: 'docs/prd.md', quote: 'the quoted text' });
    expect(pending[1]?.body).toBe('@Claude please');
  });

  it('names the diagram part a request is on', () => {
    write('docs/prd.md', '# PRD\n');
    comment('docs/prd.md', 'c_1', {
      toClaude: true,
      body: 'Is this step needed?',
      part: { diagram: 'd_flow', name: 'review', text: 'Legal review' },
    });
    expect(pendingRequests(root)[0]).toMatchObject({
      quote: '',
      part: { diagram: 'd_flow', name: 'review', text: 'Legal review' },
    });
    expect(promptContext(root)).toContain(
      'docs/prd.md on part "review" ("Legal review") of diagram "d_flow" (thread c_1, from Ana)',
    );
  });

  it('waits until an Ask Claude comment is posted, not while it is still empty', () => {
    write('docs/prd.md', '# PRD\n');
    comment('docs/prd.md', 'c_1', { toClaude: true, body: '' });
    comment('docs/prd.md', 'c_2', { toClaude: true, body: '   ' });
    expect(pendingRequests(root)).toEqual([]);
  });

  it('skips node_modules, .git and the state folder, and ignores broken files', () => {
    comment('node_modules/pkg/readme.md', 'c_1', { toClaude: true });
    comment('.git/x.md', 'c_2', { toClaude: true });
    write('docs/a.canvas/comments/bad.json', '{not json');
    write('docs/a.canvas/comments/partial.json', { id: 'x' });
    expect(findSidecars(root)).toEqual([join(root, 'docs/a.canvas')]);
    expect(pendingRequests(root)).toEqual([]);
  });
});

describe('the waiting rule', () => {
  const c = (kind: 'person' | 'claude', body: string, toClaude = false) => ({
    kind,
    body,
    toClaude,
  });
  it.each([
    ['a plain comment', [c('person', 'Looks off')], false],
    ['a comment to Claude', [c('person', 'Shorten', true)], true],
    ['an address that holds the word', [c('person', 'mail me@claude.test')], false],
    ['a mention by the new name', [c('person', 'So, @AI? Ask @ai.')], true],
    [
      'what only looks like it',
      [c('person', 'me@ai.test, @ai.test, @ai/kit, @ai-kit, @claude/x, é@ai')],
      false,
    ],
    ['a mention without the flag', [c('person', '@claude shorten')], true],
    ['Claude had the last word', [c('person', 'Shorten', true), c('claude', 'Done')], false],
    [
      'a plain reply after Claude',
      [c('person', 'Shorten', true), c('claude', 'Done'), c('person', 'Are you watching now')],
      true,
    ],
    ['a plain reply to a request', [c('person', 'Shorten', true), c('person', 'Please')], true],
    [
      'a plain reply where Claude joined in',
      [c('person', 'Hm'), c('claude', 'A note'), c('person', 'Thanks')],
      true,
    ],
    ['a reply between people', [c('person', 'Hm'), c('person', 'Agreed')], false],
    ['an empty reply', [c('person', 'Shorten', true), c('person', ' ')], false],
  ] as const)('%s: the hooks agree with the studio', (_name, list, expected) => {
    const comments = list.map((x, i) => ({
      id: `c_${i}`,
      threadId: 'c_0',
      author: { kind: x.kind, name: x.kind },
      body: x.body,
      createdAt: `2026-12-20T00:00:0${i}Z`,
      ...(x.toClaude ? { toClaude: true } : {}),
      ...(i === 0 ? { status: 'open' as const } : {}),
    }));
    const anchor = { quote: '', prefix: '', suffix: '' };
    expect(needsClaude(comments)).toBe(expected);
    expect(coreNeedsClaude({ id: 'c_0', anchor, status: 'open', comments })).toBe(expected);
  });
});

/** A running studio's file, serving the Claude process `owner`. */
function canvas(open: string[], posted: string[] = [], fields: object = {}) {
  write('.doc-canvas/studios/1.json', {
    pid: process.pid,
    owner: process.pid,
    instance: 'here',
    open,
    posted: posted.map((id) => ({
      doc: open[0],
      threadId: id,
      commentId: id,
      author: 'Ana',
      quote: 'the quoted text',
      body: `Body of ${id}`,
      createdAt: '2026-12-20T00:00:00Z',
    })),
    ...fields,
  });
}

/** Another session's studio, with the same process alive behind it. */
const otherCanvas = (open: string[]) =>
  write('.doc-canvas/studios/2.json', { pid: process.pid, owner: 1, instance: 'there', open });

describe('listening', () => {
  const wait = (session = 's', extra = {}) =>
    listen(root, session, { owner: process.pid, pollMs: 5, ...extra });
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('wakes for a request posted in the canvas while it waits, and only once', async () => {
    canvas(['docs/a.md']);
    const first = wait();
    await pause(20);
    expect(isHeard('here')).toBe(true);
    expect(isHeard('there')).toBe(false);
    canvas(['docs/a.md'], ['c_1']);
    expect(await first).toMatch(
      /docs\/a.md on "the quoted text" \(thread c_1, from Ana\): Body of c_1/,
    );
    expect(isHeard('here')).toBe(false);

    const second = wait();
    await pause(30);
    canvas(['docs/a.md'], ['c_1', 'c_3']);
    const text = await second;
    expect(text).toMatch(/c_3/);
    expect(text).not.toMatch(/c_1/);
  });

  it('leaves comments that came from disk to the next prompt', async () => {
    vi.stubEnv('CLAUDE_PID', String(process.pid));
    canvas(['docs/a.md'], [], { session: 's' });
    comment('docs/a.md', 'c_pulled', { toClaude: true, body: '@Claude from a git pull' });
    const waiting = wait();
    await pause(40);
    expect(isHeard('here')).toBe(true);
    write('.doc-canvas/listeners/s.json', { pid: 1, serves: [] });
    expect(await waiting).toBe('');
    expect(promptContext(root, 's')).toMatch(/from a git pull/);
  });

  it('gives up, and writes nothing, where no studio runs', async () => {
    expect(await wait('s', { studioWaitMs: 20 })).toBe('');
    expect(existsSync(join(root, '.doc-canvas'))).toBe(false);
  });

  it('stops when a newer listener takes over, and when Claude is gone', async () => {
    canvas(['docs/a.md']);
    const older = wait();
    await pause(15);
    write('.doc-canvas/listeners/s.json', { pid: 1, serves: ['here'] });
    expect(await older).toBe('');
    // The newer one's file is left alone.
    expect(existsSync(listenerPath(root, 's'))).toBe(true);
    expect(await wait('u', { owner: 2 ** 30 })).toBe('');
  });

  it('stops with the session, which gives its requests back', async () => {
    canvas(['docs/a.md'], ['c_1']);
    expect(await wait('before')).toMatch(/c_1/);
    const idle = wait('before');
    await pause(20);
    runHook(
      'session-end.mjs',
      { session_id: 'before', hook_event_name: 'SessionEnd' },
      { CLAUDE_PID: String(process.pid) },
    );
    expect(await idle).toBe('');
    // After /clear the same process goes on as a new session, which hears about c_1.
    expect(await wait('after')).toMatch(/c_1/);
  });

  it('never wakes for a request it cannot record as handed over', async () => {
    canvas(['docs/a.md'], ['c_1']);
    write('.doc-canvas/claims', 'a file where the folder should be');
    const waiting = wait();
    await pause(40);
    write('.doc-canvas/listeners/s.json', { pid: 1, serves: [] });
    expect(await waiting).toBe('');
  });

  it('does not hear another session’s canvas', async () => {
    canvas(['docs/b.md']);
    write('.doc-canvas/studios/2.json', {
      pid: process.pid,
      owner: 1,
      instance: 'there',
      open: ['docs/a.md'],
      posted: [{ doc: 'docs/a.md', threadId: 'c_1', commentId: 'c_1', quote: '', body: 'x' }],
    });
    const waiting = wait();
    await pause(40);
    write('.doc-canvas/listeners/s.json', { pid: 1, serves: [] });
    expect(await waiting).toBe('');
    // Nor while its own studio is still starting.
    rmSync(join(root, '.doc-canvas/studios/1.json'));
    expect(await wait('s', { studioWaitMs: 30 })).toBe('');
    expect(existsSync(join(root, '.doc-canvas/claims'))).toBe(false);
  });

  it('goes by the session id only where Claude Code does not give its process id', async () => {
    canvas(['docs/a.md'], ['c_1'], { owner: 1, above: 2, session: 'mine' });
    // Another terminal that resumed the same session shares its id, and its canvas is not this one's.
    vi.stubEnv('CLAUDE_PID', String(process.pid));
    expect(await wait('mine', { studioWaitMs: 30 })).toBe('');
    vi.stubEnv('CLAUDE_PID', '');
    expect(await wait('mine')).toMatch(/c_1/);
  });

  it('never moves to another terminal’s canvas when its own studio restarts', async () => {
    vi.stubEnv('CLAUDE_PID', String(process.pid));
    canvas(['docs/a.md'], [], { session: 'mine' });
    const waiting = wait('mine');
    await pause(20);
    canvas(['docs/a.md'], ['c_1'], { owner: 1, above: 2, session: 'mine', instance: 'there' });
    await pause(40);
    expect(claimHolder(root, requestKey({ commentId: 'c_1', body: 'Body of c_1' }))).toBeNull();
    canvas(['docs/a.md'], ['c_1'], { session: 'mine', instance: 'restarted' });
    expect(await waiting).toMatch(/c_1/);
  });

  it('prefers the studio its own process started to one with the same session id', () => {
    canvas(['docs/a.md'], [], { owner: 1, session: 's' });
    write('.doc-canvas/studios/2.json', { pid: process.pid, owner: 7, instance: 'mine', open: [] });
    expect(studiosFor(root, 's', 7).own?.instance).toBe('mine');
    expect(studiosFor(root, 's', 8).own?.instance).toBe('here');
    // This studio could not say which process is above its parent, so the session id may decide.
    expect(studiosFor(root, 's', 8, false).own?.instance).toBe('here');
    canvas(['docs/a.md'], [], { owner: 1, above: 2, session: 's' });
    expect(studiosFor(root, 's', 8, false).own).toBeUndefined();
    // Started through a version manager's `node`.
    expect(studiosFor(root, 's', 2, false).own?.instance).toBe('here');
    // A new one is left a moment for its own Claude's hooks to find.
    canvas(['docs/a.md'], [], { owner: 1, above: 2, session: 's', began: Date.now() });
    expect(studiosFor(root, 's', 2, false).own).toBeUndefined();
    // An hour's clock correction does not make an old studio new.
    canvas(['docs/a.md'], [], { owner: 1, above: 2, session: 's', began: Date.now() + 3_600_000 });
    expect(studiosFor(root, 's', 2, false).own?.instance).toBe('here');
    canvas(['docs/a.md'], [], { owner: 1, above: 2, session: 's' });
    // Not a version manager but another Claude, started from this one's shell: it has its own hooks.
    confirmOwner(root, studiosFor(root, 's', 1, false).own!);
    expect(studiosFor(root, 's', 2, false).own).toBeUndefined();
    expect(studiosFor(root, 's', 1, false).own?.instance).toBe('here');
  });

  it('lets go of a studio that turns out to be another Claude’s', async () => {
    // Any other process that is running; id 1 is not one on Windows.
    const other = process.ppid;
    canvas(['docs/a.md'], [], { owner: other, above: process.pid });
    const mine = wait('outer');
    await pause(20);
    expect(isHeard('here')).toBe(true);
    // Its own Claude's hook starts, and ends again as it wakes that Claude.
    const theirs = listen(root, 'inner', { owner: other, pollMs: 5 });
    await pause(20);
    canvas(['docs/a.md'], ['c_1'], { owner: other, above: process.pid });
    expect(await theirs).toMatch(/c_1/);
    await pause(20);
    expect(isHeard('here')).toBe(false);
    canvas(['docs/a.md'], ['c_1', 'c_2'], { owner: other, above: process.pid });
    await pause(30);
    expect(claimHolder(root, requestKey({ commentId: 'c_2', body: 'Body of c_2' }))).toBeNull();
    write('.doc-canvas/listeners/outer.json', { pid: 1, serves: [] });
    expect(await mine).toBe('');
  });

  it('counts a request as seen once Claude has read it, not when it is woken', async () => {
    canvas(['docs/a.md'], ['c_1']);
    const key = requestKey({ commentId: 'c_1', body: 'Body of c_1' });
    await wait();
    expect(claimHolder(root, key)).toBe('here');
    expect(state(`claims/${key}.json`)).toEqual({ instance: 'here', wake: true });
    markSeen(root, key, 'here');
    expect(state(`claims/${key}.json`)).toEqual({ instance: 'here' });
    expect(readdirSync(join(root, '.doc-canvas/claims'))).toHaveLength(1);
  });

  it('runs from a plugin folder reached through a symlink', () => {
    comment('docs/a.md', 'c_1', { toClaude: true });
    symlinkSync(hooksDir, join(root, 'linked'), 'junction');
    const out = execFileSync(process.execPath, [join(root, 'linked', 'prompt-submit.mjs')], {
      input: JSON.stringify({ prompt: 'hi', session_id: 's' }),
      env: { ...process.env, CLAUDE_PROJECT_DIR: root },
      encoding: 'utf8',
    });
    expect(out).toMatch(/1 new request/);
  });

  it('stands down while Claude waits in await_requests', async () => {
    canvas(['docs/a.md'], ['c_1'], { awaiting: ['docs/a.md'] });
    const waiting = wait();
    await pause(40);
    canvas(['docs/a.md'], ['c_1']);
    expect(await waiting).toMatch(/c_1/);
  });

  it('wakes again when a comment is edited after Claude was given it', async () => {
    canvas(['docs/a.md'], ['c_1']);
    expect(await wait()).toMatch(/Body of c_1/);
    const edited = {
      doc: 'docs/a.md',
      threadId: 'c_1',
      commentId: 'c_1',
      quote: '',
      body: 'A list',
    };
    canvas(['docs/a.md'], [], { posted: [edited] });
    expect(await wait()).toMatch(/A list/);
  });

  it('mentions a request once more with a prompt when the woken turn did not answer it', async () => {
    vi.stubEnv('CLAUDE_PID', String(process.pid));
    comment('docs/a.md', 'c_1', { toClaude: true, body: 'Body of c_1' });
    canvas(['docs/a.md'], ['c_1'], { session: 's' });
    expect(await wait()).toMatch(/c_1/);
    expect(promptContext(root, 's')).toMatch(/c_1/);
    expect(promptContext(root, 's')).toBe('');
  });

  it('listens in a session a program feeds, but only once a doc is open', async () => {
    canvas([], []);
    expect(await wait('s', { streams: true, openWaitMs: 20 })).toBe('');
    expect(existsSync(listenerPath(root, 's'))).toBe(false);
    const waiting = wait('s', { streams: true, openWaitMs: 2000 });
    await pause(20);
    canvas(['docs/a.md'], ['c_1']);
    expect(await waiting).toMatch(/c_1/);
  });

  it('leaves a listener alone when Claude uses another tool', async () => {
    canvas(['docs/a.md']);
    const waiting = wait('s');
    await pause(20);
    const before = readFileSync(listenerPath(root, 's'), 'utf8');
    runHook(
      'listen.mjs',
      { session_id: 's', hook_event_name: 'PostToolUse' },
      { CLAUDE_PID: String(process.pid) },
    );
    expect(readFileSync(listenerPath(root, 's'), 'utf8')).toBe(before);
    canvas(['docs/a.md'], ['c_1']);
    expect(await waiting).toMatch(/c_1/);
  });

  // PowerShell can take a while to start on Windows.
  it('notes why it stands down in a run that ends with its answer', () => {
    canvas(['docs/a.md'], ['c_1']);
    runHook(
      'listen.mjs',
      { session_id: 's' },
      {
        CLAUDE_PID: String(process.pid),
        CLAUDE_CODE_ENTRYPOINT: 'sdk-cli',
        CLAUDE_CODE_SESSION_ATTENDED: '0',
      },
    );
    expect(declinedWhy(root, 'here')).toBe('once');
    expect(existsSync(listenerPath(root, 's'))).toBe(false);
  }, 40_000);
});

describe('the kind of session', () => {
  const STREAM = ['claude', '--output-format', 'stream-json', '--input-format', 'stream-json'];
  const kind = (entry: string, attended: string, args: string[] | null) =>
    sessionKind({ CLAUDE_CODE_ENTRYPOINT: entry, CLAUDE_CODE_SESSION_ATTENDED: attended }, () =>
      Promise.resolve(args),
    );

  it('is open in a terminal, and in the background, where nobody is watching', async () => {
    expect(await kind('cli', '1', null)).toBe('open');
    expect(await kind('cli', '0', ['claude', 'bg-spare'])).toBe('open');
    expect(await kind('sdk-ts', '1', ['claude'])).toBe('open');
    expect(await sessionKind({}, () => Promise.resolve(null))).toBe('open');
  });

  it('is open in an app or editor that keeps feeding it', async () => {
    expect(await kind('claude-desktop', '1', STREAM)).toBe('open');
    expect(await kind('claude-vscode', '1', null)).toBe('open');
    expect(await kind('sdk-cli', '0', ['claude', '-p', '--input-format=stream-json'])).toBe(
      'streams',
    );
    expect(await kind('sdk-ts', '0', STREAM)).toBe('streams');
    expect(await kind('sdk-py', '0', null)).toBe('streams');
    expect(await kind('sdk-cli', '0', ['claude', '--print', '--sdk-url', 'wss://a.example'])).toBe(
      'streams',
    );
  });

  it('ends with its answer in print mode, whatever started it', async () => {
    expect(await kind('sdk-cli', '0', ['claude', '-p', 'hi'])).toBe('once');
    expect(await kind('sdk-cli', '0', ['claude'])).toBe('once');
    // Started from the shell of a session in an app, whose entry point it inherits.
    expect(await kind('claude-desktop', '1', ['claude', '-p', 'hi'])).toBe('once');
    expect(await kind('sdk-cli', '0', null)).toBe('unknown');
  });

  it('is read from the arguments of the running process', async () => {
    const child = spawn(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 60000)', '--', '--input-format', 'stream-json'],
      { stdio: 'ignore' },
    );
    try {
      const args = await argsOf(child.pid!);
      expect(args?.slice(-2)).toEqual(['--input-format', 'stream-json']);
      expect(await argsOf(2 ** 30)).toBeNull();
    } finally {
      child.kill();
    }
  }, 40_000);

  it('splits a Windows command line', () => {
    expect(
      splitArgs('"C:\\Program Files\\claude.exe" --input-format "stream-json" "two words"\r\n'),
    ).toEqual(['C:\\Program Files\\claude.exe', '--input-format', 'stream-json', 'two words']);
    expect(splitArgs('\r\n')).toBeNull();
  });
});

describe('claims', () => {
  it('go to one session only, and lapse with its studio', () => {
    canvas(['docs/a.md']);
    otherCanvas(['docs/b.md']);
    expect(claim(root, 'c_1', 'here')).toBe('taken');
    expect(claim(root, 'c_1', 'there')).toBe('held');
    expect(claim(root, 'c_1', 'here')).toBe('held');
    rmSync(join(root, '.doc-canvas/studios/1.json'));
    expect(claimHolder(root, 'c_1')).toBeNull();
    expect(claim(root, 'c_1', 'there')).toBe('taken');
    expect(readdirSync(join(root, '.doc-canvas/claims'))).toEqual(['c_1.json']);
  });

  it('do not trust a process id that another process has taken over', () => {
    canvas(['docs/a.md']);
    otherCanvas(['docs/a.md']);
    claim(root, 'c_1', 'here');
    // The studio has gone and its file is stale, though its process id is in use.
    const old = new Date(Date.now() - STALE_MS - 1000);
    utimesSync(join(root, '.doc-canvas/studios/1.json'), old, old);
    expect(claimHolder(root, 'c_1')).toBeNull();
    expect(claim(root, 'c_1', 'there')).toBe('taken');
  });
});

describe('studio lock file', () => {
  it('reads a live studio and treats a dead pid as stopped', () => {
    studio(['docs/prd.md']);
    expect(readStudio(root)?.open).toEqual(['docs/prd.md']);
    studio(['docs/prd.md'], 2 ** 22 + 12345);
    expect(readStudio(root)).toBeNull();
  });

  it('is null without a lock file', () => {
    expect(readStudio(root)).toBeNull();
  });
});

describe('SessionStart', () => {
  it('says when the plugin is not built, with the fix for a checkout', () => {
    mkdirSync(join(root, 'plugin/packages'), { recursive: true });
    expect(buildProblems(join(root, 'plugin'))[0]).toMatch(/pnpm install && pnpm build/);
    expect(buildProblems(join(root, 'other'))[0]).toMatch(/release branch/);
  });

  it('says what an installed plugin runs on', () => {
    const problems = (system: string) => buildProblems(join(root, 'plugin'), system);
    write('plugin/dist/engine/doc-canvas', '');
    for (const system of ['linux x64', 'win32 x64', 'win32 arm64'])
      expect(problems(system)).toEqual([]);
    for (const system of ['darwin arm64', 'linux arm64'])
      expect(problems(system)).toEqual([expect.stringMatching(/needs Windows, or Linux/)]);
    // One that is built here is made for this system.
    mkdirSync(join(root, 'plugin/packages'));
    expect(problems('darwin arm64')).toEqual([]);
  });

  it('counts waiting requests and leaves the details to the first prompt', () => {
    write('plugin/dist/engine/doc-canvas', '');
    comment('docs/prd.md', 'c_1', { toClaude: true });
    const text = sessionContext(root, join(root, 'plugin'));
    expect(text).toMatch(/1 request from the canvas is waiting for Claude in `docs\/prd.md`/);
    expect(promptContext(root)).toMatch(/1 new request/);
  });

  it('prints valid hook JSON, and nothing when all is well', () => {
    const out = runHook('session-start.mjs', {
      hook_event_name: 'SessionStart',
      source: 'startup',
    });
    if (out) expect(out.hookSpecificOutput.hookEventName).toBe('SessionStart');
    write('dist/engine/doc-canvas', '');
    expect(runHook('session-start.mjs', {}, { CLAUDE_PLUGIN_ROOT: root })).toBeNull();
  });
});

describe('UserPromptSubmit', () => {
  it('announces each request once, and again after a new comment in the thread', () => {
    comment('docs/prd.md', 'c_1', { toClaude: true, body: '@Claude shorten this' });
    const first = runHook('prompt-submit.mjs', { prompt: 'hi', cwd: root });
    expect(first.hookSpecificOutput.hookEventName).toBe('UserPromptSubmit');
    expect(first.hookSpecificOutput.additionalContext).toMatch(
      /1 new request for Claude[\s\S]*docs\/prd.md on "the quoted text" \(thread c_1, from Ana\): @Claude shorten this/,
    );
    expect(runHook('prompt-submit.mjs', { prompt: 'again' })).toBeNull();

    comment('docs/prd.md', 'c_2', { threadId: 'c_1', author: 'claude', body: 'Which part?' });
    comment('docs/prd.md', 'c_3', { threadId: 'c_1', toClaude: true, body: 'The second half' });
    expect(promptContext(root)).toMatch(/\(thread c_1, from Ana\): The second half/);
  });

  it('lists five and counts the rest', () => {
    for (let i = 1; i <= 7; i++) comment('docs/a.md', `c_${i}`, { toClaude: true });
    const text = promptContext(root);
    expect(text).toMatch(/7 new requests/);
    expect(text.match(/^- docs\/a.md/gm)).toHaveLength(5);
    expect(text).toMatch(/and 2 more/);
  });

  it('writes nothing in a repo with no requests', () => {
    write('README.md', '# Hi\n');
    expect(promptContext(root, 's1')).toBe('');
    expect(existsSync(join(root, '.doc-canvas'))).toBe(false);
  });

  it('leaves a doc open in another session’s canvas to that session, until it ends', () => {
    comment('docs/a.md', 'c_1', { toClaude: true });
    canvas(['docs/b.md'], [], { session: 'here' });
    otherCanvas(['docs/a.md']);
    expect(promptContext(root, 'here')).toBe('');
    rmSync(join(root, '.doc-canvas/studios/2.json'));
    expect(promptContext(root, 'here')).toMatch(/1 new request/);
    expect(promptContext(root, 'here')).toBe('');
  });

  it('brings an unanswered request again after the session has ended and is resumed', () => {
    comment('docs/a.md', 'c_1', { toClaude: true });
    expect(promptContext(root, 's')).toMatch(/1 new request/);
    // Its studio coming up in the meantime does not repeat it.
    canvas(['docs/a.md'], [], { session: 's' });
    expect(promptContext(root, 's')).toBe('');
    expect(promptContext(root, 's')).toBe('');
    runHook('session-end.mjs', { session_id: 's', hook_event_name: 'SessionEnd' });
    canvas(['docs/a.md'], [], { session: 's', instance: 'second' });
    expect(promptContext(root, 's')).toMatch(/1 new request/);
    expect(promptContext(root, 's')).toBe('');
    // A studio that ended without its session saying so, as when a terminal is killed.
    canvas(['docs/a.md'], [], { session: 's', instance: 'third' });
    expect(promptContext(root, 's')).toMatch(/1 new request/);
  });

  it('brings a request again when a session is resumed after its terminal was killed', () => {
    comment('docs/a.md', 'c_1', { toClaude: true });
    // Told before the studio had started; then the terminal went, without a SessionEnd.
    vi.stubEnv('CLAUDE_PID', '101');
    expect(promptContext(root, 's')).toMatch(/1 new request/);
    vi.stubEnv('CLAUDE_PID', '102');
    canvas(['docs/a.md'], [], { owner: 102, session: 's' });
    expect(promptContext(root, 's')).toMatch(/1 new request/);
    expect(promptContext(root, 's')).toBe('');
  });

  it('keeps quiet in a turn nobody typed, such as the one the listener starts', () => {
    comment('docs/a.md', 'c_1', { toClaude: true });
    const woken =
      '<task-notification>\n<summary>Stop hook feedback</summary>\n</task-notification>';
    expect(runHook('prompt-submit.mjs', { prompt: woken, session_id: 's' })).toBeNull();
    expect(runHook('prompt-submit.mjs', { prompt: 'hi', session_id: 's' })).not.toBeNull();
  });

  it('without studios, tells each session once', () => {
    comment('docs/a.md', 'c_1', { toClaude: true });
    expect(promptContext(root, 'a')).toMatch(/1 new request/);
    expect(promptContext(root, 'b')).toMatch(/1 new request/);
    expect(promptContext(root, 'a')).toBe('');
    expect(promptContext(root, 'b')).toBe('');
    // Nor again later in a long session.
    const claims = join(root, '.doc-canvas/claims');
    const hoursAgo = new Date(Date.now() - 5 * 3600 * 1000);
    for (const name of readdirSync(claims)) utimesSync(join(claims, name), hoursAgo, hoursAgo);
    expect(promptContext(root, 'a')).toBe('');
  });

  it('still announces when its memory cannot be saved', () => {
    comment('docs/a.md', 'c_1', { toClaude: true });
    write('.doc-canvas/claims', 'a file where the folder should be');
    expect(promptContext(root)).toMatch(/1 new request/);
  });
});

describe('PostToolUse', () => {
  it('steers Claude back to the tools for a doc open in the canvas', () => {
    write('docs/prd.md', '# PRD\n\nSee [the brief](brief.md).\n');
    write('docs/brief.md', '# Brief\n');
    studio(['docs/prd.md']);
    const out = runHook('post-edit.mjs', {
      tool_name: 'Edit',
      tool_input: { file_path: join(root, 'docs/prd.md') },
    });
    const text: string = out.hookSpecificOutput.additionalContext;
    expect(out.hookSpecificOutput.hookEventName).toBe('PostToolUse');
    expect(text).toMatch(/`docs\/prd.md` is open in the canvas/);
    expect(text).toMatch(/propose_edit/);
    expect(text).not.toMatch(/Quick check/);
  });

  it('mentions the sidecar for a doc with comments that is not open', () => {
    write('docs/prd.md', '# PRD\n');
    comment('docs/prd.md', 'c_1');
    expect(editContext(root, 'docs/prd.md')).toMatch(/has comments or suggestions/);
  });

  it('says nothing for other files', () => {
    write('README.md', '# Hi\n');
    write('src/a.ts', '');
    studio(['docs/prd.md']);
    expect(editContext(root, join(root, 'README.md'))).toBe('');
    expect(editContext(root, join(root, 'src/a.ts'))).toBe('');
    expect(editContext(root, '/elsewhere/doc.md')).toBe('');
    expect(runHook('post-edit.mjs', { tool_name: 'Edit', tool_input: {} })).toBeNull();
  });

  it('reports quick-check findings', () => {
    write(
      'docs/prd.md',
      [
        '# PRD',
        '![](img/missing.png)',
        '[ok](https://example.com) [anchor](#top) [abs](/docs/brief.md) [gone](./nope.md#x)',
        '`[code](nowhere.md)`',
        '```',
        '[in code](nowhere.md)',
        '```',
        '<<<<<<< HEAD',
        'mine',
        '=======',
        'theirs',
        '>>>>>>> main',
      ].join('\n'),
    );
    write('docs/brief.md', '');
    studio(['docs/prd.md']);
    const text = editContext(root, join(root, 'docs/prd.md'));
    expect(text).toMatch(/conflict markers/);
    expect(text).toMatch(/line 2: image img\/missing.png has no alt text/);
    expect(text).toMatch(/line 2: image img\/missing.png points at nothing/);
    expect(text).toMatch(/line 3: link \.\/nope.md#x points at nothing/);
    expect(text).not.toMatch(/nowhere|example|#top|\/docs\/brief/);
  });
});

describe('helpers', () => {
  it('quickCheck passes a clean doc', () => {
    expect(quickCheck('# Title\n\n![A chart](chart.png)\n', () => true)).toEqual([]);
  });

  it('oneLine flattens and shortens', () => {
    expect(oneLine('a\n  b', 10)).toBe('a b');
    expect(oneLine('abcdefghijk', 5)).toBe('abcd…');
  });

  it('isInside rejects paths outside the root', () => {
    expect(isInside('/a/b', '/a/b/c.md')).toBe(true);
    expect(isInside('/a/b', '/a/bc/d.md')).toBe(false);
    expect(isInside('/a/b', '/a/x.md')).toBe(false);
  });
});
