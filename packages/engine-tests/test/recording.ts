/**
 * Calls of Claude's tools and requests of the page, with what was answered and what came to be in the files.
 * They were made at random while there were two programs, a Node one and this one, and both gave these
 * answers. `pnpm test:engine -u` writes them anew after a change that is meant: look at what differs.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { App, folder, write } from './app.js';

export interface Step {
  /** A tool, or the method and address of a request that the page makes. */
  call: string;
  arguments: Record<string, unknown>;
  answer: string[];
  /** The files that are others after it. Null for one that is gone. */
  files?: Record<string, string | null>;
}
export interface Recording {
  /** The documents at the start, beside what {@link FOLDER} has. */
  documents: Record<string, string>;
  steps: Step[];
  /** The files that are others once the program has ended. */
  end: Record<string, string | null>;
}

type Files = Record<string, string>;

/** Ids are random, and so are times: each gets a name from the place where it is first seen. */
class Names {
  private readonly names = new Map<string, string>();
  private readonly ids = new Map<string, string>();

  private name(kind: string, id: string): string {
    let name = this.names.get(id);
    if (!name) {
      name = `<${kind}${this.names.size}>`;
      this.names.set(id, name);
      this.ids.set(name, id);
    }
    return name;
  }

  hide(text: string): string {
    return (
      text
        // In JSON, a line end before an id is an `n`.
        .replace(/(?<=^|[^0-9a-z]|\\n)(b[0-9a-z]{8}|[scd]_[0-9a-z]{15})\b/g, (id) =>
          this.name(id[0]!, id),
        )
        // What brings a deleted document back.
        .replace(/(?<="id":\s?")[0-9A-Za-z_-]{24,}(?=")/g, (id) => this.name('g', id))
        // A snapshot has its time in its name.
        .replace(/\d{8}T\d{9}Z/g, (id) => this.name('v', id))
        .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{3})?Z/g, '<time>')
        .replace(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<export>')
    );
  }

  show<T>(value: T): T {
    const text = JSON.stringify(value);
    return JSON.parse(text.replace(/<[bscdvg]\d+>/g, (name) => this.ids.get(name) ?? name));
  }
}

const isObject = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value);
const inOrder = (value: unknown) =>
  JSON.stringify(value, (_, value) =>
    isObject(value) ? Object.fromEntries(Object.entries(value).sort()) : value,
  );

/** The text of a Word file. How it is packed, and how it looks, has tests of its own. */
function wordText(file: Uint8Array): string {
  const text = strFromU8(unzipSync(file)['word/document.xml']!);
  return text.replace(/<\/w:p>/g, '\n').replace(/<[^>]+>/g, '');
}

function contentOf(address: string, type: string, bytes: Buffer): string {
  if (type.includes('wordprocessingml')) return wordText(bytes);
  if (type.startsWith('text/html')) return 'a page';
  const text = bytes.toString('utf8');
  if (!type.startsWith('application/json') || address.startsWith('/files')) return text;
  const answer = JSON.parse(text);
  if (typeof answer.frame === 'string') answer.frame = 'the frames';
  if (answer.root) answer.root = 'the folder';
  // The order of what changed last is a matter of milliseconds.
  answer.docs?.sort((a: { path: string }, b: { path: string }) => (a.path < b.path ? -1 : 1));
  return inOrder(answer);
}

async function ask(app: App, name: string, args: Record<string, unknown>): Promise<string[]> {
  if (!name.includes(' ')) {
    const { isError, content } = await app.engine.ask('tools/call', { name, arguments: args });
    const parts = content.map((part: { text?: string; mimeType?: string }) =>
      (part.text ?? `a ${part.mimeType}`)
        .replace(/http:\/\/127\.0\.0\.1:[^\s"]+/, 'the link')
        .replace(/"bytes":\d+/, '"bytes":0')
        .replace(/(\.(docx|html)) \(\d+ KB\)/, '$1'),
    );
    if (name === 'list_docs') parts.push(parts.pop().split('\n').sort().join('\n'));
    return isError ? ['error', ...parts] : parts;
  }
  const [method, address] = name.split(' ') as [string, string];
  const { query = {}, body } = args as { query?: Record<string, string>; body?: unknown };
  const answer = await app.fetch(`/api/doc${address}?${new URLSearchParams(query)}`, {
    method,
    ...(method === 'GET' ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });
  const type = answer.headers.get('content-type') ?? '';
  const about = [answer.status, type, answer.headers.get('content-disposition') ?? ''];
  const bytes = Buffer.from(await answer.arrayBuffer());
  return [about.join(' ').trim(), contentOf(address, type, bytes)];
}

function filesOf(root: string): Files {
  const paths = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .filter((path) => !path.startsWith('.'))
    .sort();
  const text = (path: string) => {
    const file = readFileSync(join(root, path));
    if (path.endsWith('.html')) return 'a page';
    return path.endsWith('.docx') ? wordText(file) : file.toString('utf8');
  };
  return Object.fromEntries(paths.map((path) => [path, text(path)]));
}

function changed(before: Files, now: Files): Record<string, string | null> {
  const paths = [...new Set([...Object.keys(before), ...Object.keys(now)])].sort();
  const others = paths.filter((path) => before[path] !== now[path]);
  return Object.fromEntries(others.map((path) => [path, now[path] ?? null]));
}

/** Makes the calls of a recording. Gives the recording as it is now. */
export async function replay({ documents, steps }: Recording): Promise<Recording> {
  const root = await folder('recorded');
  await start(root, documents);
  const app = await App.start(root);
  const names = new Names();
  let files = filesOf(root);
  const hidden = (files: Files) =>
    Object.fromEntries(
      Object.entries(files).map(([path, text]) => [names.hide(path), names.hide(text)]),
    );
  const difference = () => {
    const before = files;
    files = filesOf(root);
    const now = hidden(files);
    return changed(hidden(before), now);
  };
  const made: Step[] = [];
  for (const { call, arguments: args } of steps) {
    const answer = (await ask(app, call, names.show(args))).map((text) => names.hide(text));
    const step: Step = { call, arguments: args, answer };
    // This one saves before it answers.
    if (call === 'set_review_state') {
      const now = difference();
      if (Object.keys(now).length) step.files = now;
    }
    made.push(step);
  }
  await app.stop();
  return { documents, steps: made, end: difference() };
}

/** What is there at the start of each, beside the documents: a comment that waits for Claude, for one. */
async function start(root: string, documents: Files): Promise<void> {
  await write(root, {
    ...documents,
    'a.canvas/diagrams/flow.jsx': 'export default () => <svg />;\n\n',
    'old.md': Buffer.from('# Caf\xe9\n', 'latin1'),
    'data/sales.csv': 'Month,Sales,Cost\nJan,1,2\n',
    '.doc-canvas-templates/team.md':
      '---\ntitle: Team\ndescription: For us\n---\n\n# {{title}}\n\n## Risks\n\n## Plan {{ title }} {{x}}\n',
    'reviews/one.json': review(
      'original',
      [
        comment(2, 0, 'I agree'),
        comment(1, 1, 'Which plan?', 'plan'),
        comment(3, 1, '@claude look'),
        comment(4, 4, 'Gone', 'xyzzy'),
      ],
      [status('c_000000000000001', 'resolved', 1)],
    ),
    'reviews/two.json': review(
      'accepted',
      [
        comment(1, 1, 'Which plan?', 'plan'),
        comment(5, 1, 'x'.repeat(20_001)),
        comment(6, 9, 'Nowhere'),
        comment(7, 1, 'Later'),
      ],
      [status('c_000000000000001', 'open', 2), status('c_000000000000101', 'resolved', 3)],
    ),
    'reviews/bad.json': review('show', [comment(8, 8, ' ', 'plan')], []),
    'a.canvas/comments/c_000000000000001.json': `${JSON.stringify(
      {
        id: 'c_000000000000001',
        threadId: 'c_000000000000001',
        author: { name: 'Dana', kind: 'person' },
        body: '@claude is this right?',
        createdAt: '2026-01-02T03:04:05.000Z',
        anchor: { quote: 'The plan', prefix: '', suffix: '' },
        status: 'open',
      },
      null,
      2,
    )}\n`,
  });
  // With the same dates, the commits have the same ids each time.
  const run = (day: number, ...args: string[]) => {
    const date = `2026-01-0${day}T12:00:00+02:00`;
    const who = ['-c', 'user.name=Dana', '-c', 'user.email=dana@site.example'];
    execFileSync(
      'git',
      [...who, '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args],
      {
        cwd: root,
        stdio: 'ignore',
        env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
      },
    );
  };
  run(1, 'init', '--initial-branch=main');
  run(1, 'add', '.');
  run(1, 'commit', '--message=Start | "here"');
  run(2, 'mv', 'c.markdown', 'old.markdown');
  run(2, 'commit', '--message=Move');
  run(3, 'mv', 'old.markdown', 'c.markdown');
  run(3, 'commit', '--message=Move it back');
}

/** What comes back from a copy of a document. */
const review = (view: string, comments: unknown[], statusChanges: unknown[]) =>
  JSON.stringify({
    format: 'doc-canvas-review',
    version: 1,
    doc: 'a.md',
    exportId: `the copy with ${view}`,
    exportedAt: '2026-01-03T00:00:00.000Z',
    view,
    reviewer: 'Sam ',
    comments,
    statusChanges,
  });

const comment = (n: number, thread: number, body: string, quote?: string) => ({
  id: `c_00000000000010${n}`,
  threadId: thread ? `c_00000000000010${thread}` : 'c_000000000000001',
  author: { kind: 'person', name: 'Sam' },
  body,
  createdAt: `2026-01-03T03:04:0${n}.000Z`,
  ...(quote === undefined ? {} : { anchor: { quote, prefix: '', suffix: '' }, status: 'open' }),
});

const status = (threadId: string, status: string, second: number) => ({
  threadId,
  status,
  at: `2026-01-04T03:04:0${second}.000Z`,
});
