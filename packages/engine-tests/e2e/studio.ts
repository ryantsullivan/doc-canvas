import { existsSync, readdirSync, statSync } from 'node:fs';
import { mkdtemp, mkdir, writeFile, readFile, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test as base, expect } from '@playwright/test';
import { Engine } from '../../../vendor/canvas-design/plugin/engine-client.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const suffix = process.platform === 'win32' ? '.exe' : '';
const program =
  process.env.DOC_CANVAS_ENGINE ?? join(repoRoot, 'dist', 'engine', `doc-canvas${suffix}`);

/** The program of the plugin on a fresh repo, and Claude's side of it: an MCP client. */
export interface Studio {
  root: string;
  /** Call a tool; returns the JSON summary and the text. */
  call(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ summary: Record<string, unknown>; text: string }>;
  /** Ends the session that every test has. */
  end(): Promise<void>;
  /** Starts another session in the same folder. */
  another(): Promise<Pick<Studio, 'call' | 'end'>>;
  /** The Markdown file as it is on disk. */
  file(path: string): Promise<string>;
  write(path: string, text: string): Promise<void>;
}

/** The newest modification time of any source file under `dir`. */
function newest(dir: string): number {
  let t = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist') continue;
    const p = join(dir, e.name);
    t = Math.max(t, e.isDirectory() ? newest(p) : statSync(p).mtimeMs);
  }
  return t;
}

/** The build must exist and be newer than the code it is built from, or the tests test old code. */
function assertFreshBuild() {
  const web = join(repoRoot, 'dist', 'web', 'index.html');
  if (!existsSync(program) || !existsSync(web))
    throw new Error('Run `pnpm build` first: these tests use what ships.');
  const isOld = (built: string, sources: string[]) =>
    sources.some((dir) => newest(join(repoRoot, dir)) > statSync(built).mtimeMs);
  const crates = ['doc-canvas', 'doc-live', 'doc-markdown', 'doc-model', 'doc-scripts'];
  if (
    isOld(web, ['packages/core/src', 'packages/web/src']) ||
    (!process.env.DOC_CANVAS_ENGINE &&
      isOld(
        program,
        crates.map((name) => `engine/crates/${name}/src`),
      ))
  )
    throw new Error('The build is older than the source. Run `pnpm build` again.');
}

/** Starts Claude's side of a session in `root`, with a program of its own. */
async function start(root: string) {
  const engine = new Engine(program, root, {
    env: {
      ...process.env,
      // Where the program keeps the address of the page that a project had last.
      HOME: join(root, '.home'),
      LOCALAPPDATA: join(root, '.home'),
      DOC_CANVAS_PLUGIN_ROOT: repoRoot,
    },
  });
  await engine.start();
  const call: Studio['call'] = async (name, args) => {
    const r = (await engine.ask('tools/call', { name, arguments: args })) as {
      isError?: boolean;
      content: { text: string }[];
    };
    if (r.isError) throw new Error(r.content[0]?.text);
    return { summary: JSON.parse(r.content[0]!.text), text: r.content[1]?.text ?? '' };
  };
  return { call, log: () => engine.said, end: () => engine.stop() };
}

export const test = base.extend<{ studio: Studio }>({
  // eslint-disable-next-line no-empty-pattern
  studio: async ({}, use, testInfo) => {
    assertFreshBuild();
    const root = await mkdtemp(join(tmpdir(), 'doc-canvas-e2e-'));
    await mkdir(join(root, 'docs'));
    const sessions = [await start(root)];
    const studio: Studio = {
      root,
      call: (name, args) => sessions[0]!.call(name, args),
      end: () => sessions[0]!.end(),
      async another() {
        const session = await start(root);
        sessions.push(session);
        return session;
      },
      file: (p) => readFile(join(root, p), 'utf8'),
      // Write and rename, as editors and git do, so the watcher never sees a half-written file.
      async write(p, t) {
        const tmp = join(root, `${p}.${process.pid}.tmp`);
        await mkdir(dirname(tmp), { recursive: true });
        await writeFile(tmp, t);
        await rename(tmp, join(root, p));
      },
    };
    await use(studio);
    for (const session of sessions) await session.end();
    const log = sessions.map((session) => session.log()).join('\n');
    if (testInfo.status !== testInfo.expectedStatus && log)
      await testInfo.attach('studio.log', { body: log, contentType: 'text/plain' });
  },
});

export { expect };
