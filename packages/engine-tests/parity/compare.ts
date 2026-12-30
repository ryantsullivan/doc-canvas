/// <reference lib="es2024.string" />
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import {
  parseConflicts,
  parseMarkdownWithSource,
  resolveConflicts,
  serializeMarkdown,
  type ConflictChoice,
  type PMNode,
} from '@doc-canvas/core';
import { answerChanges, changes, type Changes } from './changes.js';
import { edited, markdown, pick, random, withConflicts } from './generate.js';
import { answerTree, readTree, tree, type Tree } from './trees.js';

const { values } = parseArgs({
  options: {
    count: { type: 'string', default: '3000' },
    seed: { type: 'string', default: '1' },
    show: { type: 'string', default: '5' },
    /** One kind of request, such as `tree`. */
    only: { type: 'string' },
  },
});

interface Document {
  doc: PMNode;
  frontmatter: string | null;
  accepted: boolean;
}
type Request =
  | { op: 'parse'; source: string }
  | ({ op: 'serialize' } & Document)
  | ({ op: 'change' } & Changes)
  | { op: 'conflicts'; source: string; choice: ConflictChoice }
  | ({ op: 'tree' } & Tree);

/* ---- the Rust side ---- */

/** Longer than any file here should take: more means that it never ends. */
const TIMEOUT_MS = 5000;

class Rust {
  private child = spawn(process.env.PARITY_BIN!, { stdio: ['pipe', 'pipe', 'inherit'] });
  private answer: (line: string) => void = () => {};

  constructor() {
    createInterface({ input: this.child.stdout }).on('line', (line) => this.answer(line));
  }

  ask(request: Request): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('it takes too long')), TIMEOUT_MS);
      this.answer = (line) => {
        clearTimeout(timer);
        resolve(JSON.parse(line));
      };
      this.child.stdin.write(JSON.stringify(request) + '\n');
    });
  }

  stop() {
    this.child.kill('SIGKILL');
  }
}

let rust = new Rust();
async function askRust(request: Request): Promise<unknown> {
  try {
    return await rust.ask(request);
  } catch (error) {
    rust.stop();
    rust = new Rust();
    return String(error);
  }
}

/* ---- the TypeScript side ---- */

function askTypeScript(request: Request): unknown {
  if (request.op === 'parse') {
    const { frontmatter, doc, ranges } = parseMarkdownWithSource(request.source);
    return { frontmatter, doc, ranges };
  }
  if (request.op === 'change') return answerChanges(request);
  if (request.op === 'tree') return answerTree(request);
  if (request.op === 'conflicts') {
    const { source, choice } = request;
    const parts = parseConflicts(source);
    const hunks = parts.filter((part) => part.kind === 'conflict');
    const resolved = resolveConflicts(
      source,
      hunks.map(() => choice),
    );
    return { hunks: hunks.map(({ kind: _, ...hunk }) => ({ base: null, ...hunk })), resolved };
  }
  const { doc, frontmatter, accepted } = request;
  return serializeMarkdown(doc, { frontmatter, suggestions: accepted ? 'accepted' : 'original' });
}

/** As JSON would carry it. */
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

/** What the page does as well, of what the engine gives for changes. The rest is recorded. */
function ofPage(answer: unknown) {
  if (typeof answer === 'string') return answer;
  const { parts, review: _, ...rest } = answer as { parts: { anchor: unknown }[]; review: unknown };
  return { ...rest, parts: parts.map(({ anchor: _, ...part }) => part) };
}

async function differs(request: Request) {
  const ts = plain(askTypeScript(request));
  let rs = await askRust(request);
  if (request.op === 'tree') rs = plain(readTree(rs, request));
  if (request.op === 'change') rs = ofPage(rs);
  return isDeepStrictEqual(ts, rs) ? null : { ts, rs };
}

/* ---- the smallest request that still differs, for a message that a person can read ---- */

type Still<T> = (value: T) => Promise<boolean>;

async function shrinkText(text: string, still: Still<string>) {
  let best = text;
  for (let size = Math.ceil(best.length / 2); size >= 1; size = Math.floor(size / 2)) {
    for (let at = 0; at < best.length;) {
      const next = (best.slice(0, at) + best.slice(at + size)).toWellFormed();
      if (next.length < best.length && (await still(next))) best = next;
      else at += size;
    }
  }
  return best;
}

/** Every smaller document that is one step away. */
function* smaller(node: PMNode): Generator<PMNode> {
  const { content, marks, attrs, text } = node;
  if (content) {
    for (const [i, child] of content.entries()) {
      yield { ...node, content: content.toSpliced(i, 1) };
      if (child.content) yield { ...node, content: content.toSpliced(i, 1, ...child.content) };
    }
    for (const [i, child] of content.entries())
      for (const next of smaller(child)) yield { ...node, content: content.with(i, next) };
  }
  for (const i of marks?.keys() ?? []) yield { ...node, marks: marks!.toSpliced(i, 1) };
  for (const key of Object.keys(attrs ?? {})) {
    const { [key]: _, ...rest } = attrs!;
    yield { ...node, attrs: rest };
  }
  if (text)
    for (let size = Math.ceil(text.length / 2); size >= 1; size = Math.floor(size / 2))
      for (let at = 0; at < text.length; at += size) {
        const next = (text.slice(0, at) + text.slice(at + size)).toWellFormed();
        if (next && next.length < text.length) yield { ...node, text: next };
      }
}

async function shrinkDocument(document: Document, still: Still<Document>) {
  let best = document;
  if (best.frontmatter !== null && (await still({ ...best, frontmatter: null })))
    best = { ...best, frontmatter: null };
  for (let found = true; found;) {
    found = false;
    for (const doc of smaller(best.doc)) {
      if (!(await still({ ...best, doc }))) continue;
      best = { ...best, doc };
      found = true;
      break;
    }
  }
  return best;
}

async function shrinkChanges(request: { op: 'change' } & Changes) {
  let best = request;
  const attempt = async (next: Partial<Changes>) => {
    const small = { ...best, ...next };
    if (await stillDiffers(small)) best = small;
  };
  await attempt({ parts: [] });
  await attempt({ changes: [] });
  for (let i = best.parts.length - 1; i >= 0; i--)
    await attempt({ parts: best.parts.toSpliced(i, 1) });
  // Later changes first: the earlier ones say where the later ones are.
  for (let i = best.changes.length - 1; i >= 0; i--)
    await attempt({ changes: best.changes.toSpliced(i, 1) });
  // Without the blocks after the last one that matters.
  for (let blocks = best.doc.content!; blocks.length > 1; blocks = blocks.slice(0, -1)) {
    await attempt({ doc: { ...best.doc, content: blocks.slice(0, -1) } });
    if (best.doc.content!.length === blocks.length) break;
  }
  return best;
}

const stillDiffers = async (request: Request) => {
  try {
    return (await differs(request)) !== null;
  } catch {
    // The TypeScript version cannot write this one.
    return false;
  }
};

async function shrink(request: Request): Promise<Request> {
  if (request.op === 'tree') {
    let best = request;
    for (let i = best.steps.length - 1; i >= 0; i--) {
      const next = { ...best, steps: best.steps.toSpliced(i, 1) };
      if (await stillDiffers(next)) best = next;
    }
    return best;
  }
  if (request.op === 'change') return shrinkChanges(request);
  if (request.op === 'serialize') {
    const document = await shrinkDocument(request, (d) => stillDiffers({ ...d, op: 'serialize' }));
    return { op: 'serialize', ...document };
  }
  const source = await shrinkText(request.source, (s) => stillDiffers({ ...request, source: s }));
  return { ...request, source };
}

/** The path to the first place where two answers differ, and what each has there. */
function firstDifference(a: unknown, b: unknown, path = ''): [string, unknown, unknown] {
  const parts = (v: unknown) => (v && typeof v === 'object' ? Object.entries(v) : null);
  const [left, right] = [parts(a), parts(b)];
  if (!left || !right || Array.isArray(a) !== Array.isArray(b)) return [path, a, b];
  if (left.length !== right.length) return [path, a, b];
  for (const [key, value] of left) {
    const other = (b as Record<string, unknown>)[key];
    if (!isDeepStrictEqual(value, other)) return firstDifference(value, other, `${path}/${key}`);
  }
  return [path, a, b];
}

const root = process.env.PARITY_ROOT!;
const read = (dir: string) =>
  readdirSync(join(root, dir))
    .filter((f) => f.endsWith('.md'))
    .map((f) => readFileSync(join(root, dir, f), 'utf8'));
const fixtures = [
  ...read('packages/core/test/fixtures'),
  ...read('docs'),
  ...read('templates'),
  readFileSync(join(root, 'README.md'), 'utf8'),
];

const count = Number(values.count);
const r = random(Number(values.seed));
const seen = new Set<string>();
let compared = 0;
let failed = 0;
const cases = function* (): Generator<Request> {
  const files = function* () {
    yield* fixtures;
    for (let i = 0; i < count; i++) yield markdown(r, fixtures);
  };
  for (const source of files()) {
    yield { op: 'parse', source };
    const { doc, frontmatter } = parseMarkdownWithSource(source);
    yield { op: 'serialize', doc, frontmatter, accepted: false };
    const document = {
      doc: edited(r, doc),
      frontmatter: r() < 0.05 ? 'title: Another' : frontmatter,
      accepted: r() < 0.4,
    };
    yield { op: 'serialize', ...document };
    // Documents that the editor can hold, and now and then one that it cannot.
    yield { op: 'change', ...changes(r, r() < 0.1 ? document.doc : doc, document.doc) };
    const choice = pick(r, ['ours', 'theirs', 'both'] as const);
    yield { op: 'conflicts', source: withConflicts(r, source), choice };
    yield { op: 'tree', ...tree(r, doc) };
  }
};
const DOING = {
  parse: 'Reading',
  serialize: 'Writing',
  change: 'Changing',
  conflicts: 'Resolving',
  tree: 'Sharing',
};
for (const request of cases()) {
  if (values.only && request.op !== values.only) continue;
  compared++;
  if (!(await differs(request))) continue;
  failed++;
  if (seen.size >= Number(values.show)) continue;
  const small = await shrink(request);
  // Once per kind of difference, whatever the letters.
  const kind = JSON.stringify(small).replace(/[a-z\d]+/gi, 'a');
  if (seen.has(kind)) continue;
  seen.add(kind);
  const found = await differs(small);
  const { op, ...what } = small;
  console.error(`\n${DOING[op]} ${JSON.stringify(what)}`);
  const [where, ts, rs] = firstDifference(found?.ts, found?.rs);
  console.error(`  at ${where || 'the top'}`);
  console.error(`  TypeScript ${JSON.stringify(ts)}`);
  console.error(`  Rust       ${JSON.stringify(rs)}`);
}
console.warn(`${compared} results compared, ${failed} different.`);
rust.stop();
process.exitCode = failed ? 1 : 0;
