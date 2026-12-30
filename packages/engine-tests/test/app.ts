/**
 * The program that a release runs, on a folder of its own, as Claude Code and a page of the canvas use it:
 * Claude's tools over MCP, the page's requests over HTTP, and its documents over a WebSocket.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Transform } from '@tiptap/pm/transform';
import {
  absolutePositionToRelativePosition,
  initProseMirrorDoc,
  updateYFragment,
  yXmlFragmentToProseMirrorRootNode,
} from '@tiptap/y-tiptap';
import {
  Y_KEYS,
  assignBlockIds,
  docSchema,
  serializeMarkdown,
  type CommentThread,
  type PMNode,
  type SuggestionMeta,
} from '@doc-canvas/core';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import { afterEach } from 'vitest';
import { WebSocket } from 'ws';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { Engine } from '../../../vendor/canvas-design/plugin/engine-client.mjs';

const plugin = fileURLToPath(new URL('../../../', import.meta.url));
const suffix = process.platform === 'win32' ? '.exe' : '';
export const binary =
  process.env.DOC_CANVAS_ENGINE ?? join(plugin, 'dist', 'engine', `doc-canvas${suffix}`);

export const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

export async function until(
  what: string,
  look: () => boolean | Promise<boolean>,
  ms = 10_000,
): Promise<void> {
  const end = Date.now() + ms;
  while (!(await look())) {
    if (Date.now() > end) throw new Error(`Waited too long for ${what}.`);
    await pause(20);
  }
}

export interface Answer {
  summary: Record<string, unknown>;
  text?: string;
  image?: { data: string; mimeType: string };
}
type Part = { type: string; text?: string; data?: string; mimeType?: string };

/** What a tool says when it refuses. */
export class ToolError extends Error {}

type ToolName =
  | (
      | 'openDoc'
      | 'listDocs'
      | 'searchDocs'
      | 'readDoc'
      | 'writeSection'
      | 'proposeEdit'
      | 'moveBlocks'
      | 'reshape'
      | 'takeBack'
      | 'cite'
      | 'offerRule'
      | 'addBlock'
    )
  | ('comment' | 'reply' | 'resolve' | 'getFeedback' | 'awaitRequests' | 'getSelection' | 'settle')
  | ('draw' | 'editDrawing' | 'look' | 'check' | 'export' | 'importReview')
  | ('setClaudeMode' | 'setReviewState');
/** The tools by the names that code gives them: `tools.readDoc(…)` calls `read_doc`. */
type Tools = Record<ToolName, (args?: Record<string, unknown>) => Promise<Answer>>;

export type Files = Record<string, string | Uint8Array>;

type Done = () => Promise<unknown> | unknown;
const cleanup: Done[] = [];
/** For work that several tests do at once, each with a list of its own. */
const own = new AsyncLocalStorage<Done[]>();

/** Runs `done` after the test, the last one first. */
export const after = (done: Done) => void (own.getStore() ?? cleanup).push(done);
const clean = async (list: Done[]) => {
  for (const done of list.splice(0).reverse()) await done();
};
afterEach(() => clean(cleanup));

/** Does some work and cleans up after it, not at the end of the test. */
export async function cleanly<T>(work: () => Promise<T>): Promise<T> {
  const list: Done[] = [];
  try {
    return await own.run(list, work);
  } finally {
    await clean(list);
  }
}

export async function folder(name = 'app'): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), `doc-canvas-${name}-`));
  after(() => rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  return path;
}

export async function write(root: string, files: Files): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
}

/** Runs git as a person who has a name. */
export const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    'git',
    [
      ...['-c', 'user.name=Nora', '-c', 'user.email=nora@mail.example'],
      ...['-c', 'init.defaultBranch=main', '-c', 'commit.gpgsign=false', ...args],
    ],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );

/** Starts the program on a new folder with `files`. */
export async function make(files: Files = {}, env: NodeJS.ProcessEnv = {}): Promise<App> {
  const root = await folder();
  await write(root, files);
  return App.start(root, env);
}

export class App {
  private readonly docs = new Map<string, Promise<Doc>>();

  private constructor(
    readonly root: string,
    readonly engine: Engine,
    readonly url: URL,
  ) {}

  static async start(root: string, env: NodeJS.ProcessEnv = {}): Promise<App> {
    // Where it keeps the address of the page that a project had last, and looks for kits.
    const home = await folder('home');
    const engine = new Engine(binary, root, {
      timeout: 60_000,
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        LOCALAPPDATA: home,
        XDG_STATE_HOME: home,
        CLAUDE_CONFIG_DIR: join(home, '.claude'),
        DOC_CANVAS_PLUGIN_ROOT: plugin,
        ...env,
      },
    });
    after(() => engine.stop());
    await engine.start();
    const lock = join(root, '.doc-canvas', 'studio.json');
    // The file of a program that ran here before can still be there.
    const own = () =>
      existsSync(lock) && JSON.parse(readFileSync(lock, 'utf8')).pid === engine.child.pid;
    await until('the page server', own);
    const app = new App(root, engine, new URL(JSON.parse(readFileSync(lock, 'utf8')).url));
    after(() => app.leave());
    return app;
  }

  /** Closes every document that is open here as a page. */
  async leave(): Promise<void> {
    for (const doc of this.docs.values()) (await doc.catch(() => null))?.close();
    this.docs.clear();
  }

  async stop(): Promise<void> {
    await this.leave();
    await this.engine.stop();
  }

  read = (path: string) => readFile(join(this.root, path), 'utf8');
  write = (path: string, content: string | Uint8Array) => write(this.root, { [path]: content });
  has = (path: string) => existsSync(join(this.root, path));

  /* ---- Claude ---- */

  /** Calls a tool as Claude does. Every open document has the change after it. */
  async call(name: string, args: Record<string, unknown> = {}): Promise<Answer> {
    await this.sync();
    const result: { isError?: boolean; content: Part[] } = await this.engine.ask('tools/call', {
      name,
      arguments: args,
    });
    await this.sync();
    const [first, ...rest] = result.content;
    if (result.isError) throw new ToolError(first!.text);
    return {
      summary: JSON.parse(first!.text!),
      text: rest.find((part) => part.type === 'text')?.text,
      image: rest.find((part) => part.type === 'image') as Answer['image'],
    };
  }

  readonly tools: Tools = new Proxy({} as Tools, {
    get: (_, name: string) => (args?: Record<string, unknown>) =>
      this.call(
        name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`),
        args,
      ),
  });

  /* ---- the page ---- */

  get port(): number {
    return Number(this.url.port);
  }

  get token(): string {
    return this.url.searchParams.get('token')!;
  }

  /** What a page of this program sends along. */
  get headers(): Record<string, string> {
    return { Origin: this.url.origin, 'X-Canvas-Token': this.token };
  }

  /** Asks the page server for something under `/api/doc/`, or at another address from its root. */
  fetch(address: string, options: RequestInit = {}): Promise<Response> {
    const at = address.startsWith('/') ? address : `/api/doc/${address}`;
    const headers = { ...this.headers, ...(options.headers as Record<string, string>) };
    return fetch(this.url.origin + at, { redirect: 'manual', ...options, headers });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a test says what it expects
  async get<T = any>(address: string): Promise<T> {
    return (await this.fetch(address)).json() as Promise<T>;
  }

  post(address: string, body: unknown): Promise<Response> {
    const headers = { 'Content-Type': 'application/json' };
    return this.fetch(address, { method: 'POST', headers, body: JSON.stringify(body) });
  }

  /** The document as a page has it. It stays open until the test ends. */
  async open(path: string): Promise<Doc> {
    let doc = this.docs.get(path);
    if (!doc) {
      doc = Doc.open(this, path);
      this.docs.set(path, doc);
      doc.catch(() => this.docs.delete(path));
    }
    await (await doc).sync();
    return doc;
  }

  /** What every open page typed has arrived, and every one of them has what is new. */
  async sync(): Promise<void> {
    await Promise.all([...this.docs.values()].map(async (doc) => (await doc).sync()));
  }

  /** The text of a document with every suggestion left out, or with every one accepted. */
  async markdown(path: string, suggestions: 'original' | 'accepted' = 'original') {
    return (await this.open(path)).markdown(suggestions);
  }
}

const SYNC = 0;
const AWARENESS = 1;
/** Says whether everything is in the file. */
const SAVES = 100;

/** A document over the WebSocket, as a page has it. */
export class Doc {
  readonly ydoc = new Y.Doc();
  readonly fragment = this.ydoc.getXmlFragment(Y_KEYS.FRAGMENT);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a test says what it expects
  readonly meta = this.ydoc.getMap<any>(Y_KEYS.META);
  readonly threads = this.ydoc.getMap<CommentThread>(Y_KEYS.THREADS);
  readonly suggestions = this.ydoc.getMap<SuggestionMeta>(Y_KEYS.SUGGESTIONS);
  readonly awareness = new awarenessProtocol.Awareness(this.ydoc);
  private saved = true;
  private readonly waiting: (() => void)[] = [];

  private constructor(
    private readonly app: App,
    readonly path: string,
    private readonly socket: WebSocket,
  ) {
    socket.on('message', (data) => this.hear(new Uint8Array(data as Buffer)));
    this.ydoc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === this) return;
      this.send(SYNC, (encoder) => syncProtocol.writeUpdate(encoder, update));
    });
    this.awareness.on('update', (_: unknown, origin: unknown) => {
      if (origin === this) return;
      const mine = awarenessProtocol.encodeAwarenessUpdate(this.awareness, [this.ydoc.clientID]);
      this.send(AWARENESS, (encoder) => encoding.writeVarUint8Array(encoder, mine));
    });
  }

  static async open(app: App, path: string): Promise<Doc> {
    const socket = connect(app, path);
    // It speaks first, so the listener is there before the socket opens.
    const doc = new Doc(app, path, socket);
    await new Promise<void>((done, fail) => {
      socket.on('open', done);
      socket.on('error', fail);
      socket.on('unexpected-response', (_, answer) =>
        fail(new Error(`${path} cannot be opened: ${answer.statusCode}`)),
      );
    });
    await doc.sync();
    return doc;
  }

  private send(kind: number, write: (encoder: encoding.Encoder) => void) {
    if (this.socket.readyState !== WebSocket.OPEN) return;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, kind);
    write(encoder);
    this.socket.send(encoding.toUint8Array(encoder));
  }

  private hear(data: Uint8Array) {
    const decoder = decoding.createDecoder(data);
    while (decoding.hasContent(decoder)) {
      const kind = decoding.readVarUint(decoder);
      if (kind === SYNC) {
        const reply = encoding.createEncoder();
        encoding.writeVarUint(reply, SYNC);
        const what = syncProtocol.readSyncMessage(decoder, reply, this.ydoc, this);
        if (encoding.length(reply) > 1) this.socket.send(encoding.toUint8Array(reply));
        if (what === syncProtocol.messageYjsSyncStep2) this.waiting.shift()?.();
      } else if (kind === AWARENESS) {
        const update = decoding.readVarUint8Array(decoder);
        awarenessProtocol.applyAwarenessUpdate(this.awareness, update, this);
      } else {
        const said = decoding.readVarUint8Array(decoder);
        if (kind === SAVES) this.saved = said[0] === 1;
      }
    }
  }

  /** The program answers in order: once it has, it has all of this, and this all of its. */
  sync(): Promise<void> {
    if (this.socket.readyState !== WebSocket.OPEN) return Promise.resolve();
    return new Promise((done) => {
      this.waiting.push(done);
      this.send(SYNC, (encoder) => syncProtocol.writeSyncStep1(encoder, this.ydoc));
    });
  }

  /** Waits until the program has saved everything. */
  async flush(): Promise<void> {
    await this.sync();
    // Long enough for it to say that something waits.
    await pause(60);
    await until(`${this.path} to be saved`, () => this.saved);
    await this.sync();
  }

  pm() {
    return yXmlFragmentToProseMirrorRootNode(this.fragment, docSchema());
  }

  markdown(suggestions: 'original' | 'accepted' = 'original'): string {
    const frontmatter = (this.meta.get('frontmatter') as string | null) ?? null;
    return serializeMarkdown(this.pm().toJSON() as PMNode, { frontmatter, suggestions });
  }

  /** Changes the document as the editor of a page does: only what differs is written. */
  edit(change: (tr: Transform) => unknown): void {
    const tr = new Transform(this.pm());
    change(tr);
    if (!tr.docChanged) return;
    assignBlockIds(tr);
    const mapping = { mapping: new Map(), isOMark: new Map() };
    this.ydoc.transact(() => updateYFragment(this.ydoc, this.fragment, tr.doc, mapping), 'page');
  }

  /** Types `words` after the first `after`. */
  type(after: string, words: string): void {
    const at = this.find(after)[1];
    this.edit((tr) => tr.insert(at, tr.doc.type.schema.text(words)));
  }

  /** Where some words are. */
  find(words: string): [from: number, to: number] {
    let from = -1;
    this.pm().descendants((node, pos) => {
      const at = node.isText ? node.text!.indexOf(words) : -1;
      if (from < 0 && at >= 0) from = pos + at;
    });
    if (from < 0) throw new Error(`“${words}” is not in ${this.path}.`);
    return [from, from + words.length];
  }

  /** The id of the first block of a kind. */
  block(kind: string): string {
    let id = '';
    this.pm().descendants((node) => {
      if (!id && node.type.name === kind) id = String(node.attrs.bid);
    });
    if (!id) throw new Error(`There is no ${kind} in ${this.path}.`);
    return id;
  }

  /** Puts the cursor of a person on some words. */
  select(name: string, words: string): void {
    const { mapping } = initProseMirrorDoc(this.fragment, docSchema());
    const place = (at: number) =>
      Y.relativePositionToJSON(absolutePositionToRelativePosition(at, this.fragment, mapping));
    const [from, to] = this.find(words);
    this.awareness.setLocalState({
      user: { name, color: '#000', kind: 'person' },
      cursor: { anchor: place(from), head: place(to) },
    });
  }

  /** What the button Undo Claude does. Null when there was nothing to take back. */
  async undoClaude(): Promise<{ undone: boolean; remaining: number } | null> {
    await this.sync();
    const answer = await this.app.post('claude/undo', { path: this.path });
    await this.sync();
    return answer.ok ? answer.json() : null;
  }

  close(): void {
    this.awareness.destroy();
    this.socket.close();
  }
}

/** A socket for a document, with what a page sends along or with other headers. */
export function connect(app: App, path: string, headers = app.headers): WebSocket {
  const query = new URLSearchParams({ doc: `doc:${path}`, saves: '1' });
  return new WebSocket(`ws://127.0.0.1:${app.port}/ws?${query}`, { headers });
}

/** A request with headers that `fetch` does not let through, such as another host. */
export function ask(
  port: number,
  path: string,
  headers: Record<string, string> = {},
  method = 'GET',
) {
  type Heard = { status: number; headers: Record<string, unknown>; body: string };
  return new Promise<Heard>((done, fail) => {
    request({ host: '127.0.0.1', port, path, method, headers }, (answer) => {
      let body = '';
      answer.on('data', (chunk) => (body += chunk));
      answer.on('end', () =>
        done({ status: answer.statusCode ?? 0, headers: answer.headers, body }),
      );
    })
      .on('error', fail)
      .end();
  });
}
