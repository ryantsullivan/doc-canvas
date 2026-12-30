import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import { parentPort, workerData } from 'node:worker_threads';
import type { Built } from './pipeline.js';
import { finishSvg, type RenderOptions } from './render.js';
import { errorText } from './util.js';
import { validate } from './validate.js';

export interface IsolateOptions {
  /** Give up and stop the worker after this long. Defaults to 5 seconds. */
  timeoutMs?: number;
  /**
   * The worker script. Defaults to the package's own, which compiles the TypeScript sources on the fly.
   */
  workerUrl?: URL | string;
  /** Heap limit for the worker, in MB. Defaults to 256. */
  maxHeapMb?: number;
}

interface Request {
  source: string;
  opts: RenderOptions;
}

/**
 * Build a module in a fresh worker thread that is thrown away afterwards: what the canvas's dev server does
 * with anything that a file has. A module that loops forever is stopped at the time limit, and
 * anything it does to the worker's objects (prototype changes, stray promises) dies with the worker,
 * so it cannot reach the server.
 */
export function buildIsolated(
  source: string,
  opts: RenderOptions = {},
  iso: IsolateOptions = {},
): Promise<Built> {
  const timeoutMs = iso.timeoutMs ?? 5000;
  const failed = (code: string, message: string): Built => ({
    ok: false,
    svg: '',
    width: opts.width ?? 0,
    height: 0,
    labels: [],
    anchors: [],
    notes: [],
    issues: [{ code, message }],
    stage: 'render',
  });
  // Static checks need no sandbox, and give the width the picture must have.
  const v = validate(source);
  if (!v.ok) return Promise.resolve({ ...failed('', ''), issues: v.issues, stage: 'validate' });
  const width = opts.width ?? v.width!;
  // The worker draws plain SVG; prefixing and token resolution happen here, after the checks.
  const { idPrefix: _p, tokens: _t, ...inWorker } = opts;
  return withSlot(
    () =>
      new Promise<Built>((resolve) => {
        const worker = new Worker(iso.workerUrl ?? new URL('./worker.mjs', import.meta.url), {
          workerData: { source, opts: inWorker } satisfies Request,
          resourceLimits: { maxOldGenerationSizeMb: iso.maxHeapMb ?? 256 },
          stdout: true,
          stderr: true,
        });
        /**
         * Trust nothing the worker says about its own output: keep its issues as plain strings, and
         * check the SVG again here, where the module never ran.
         */
        const fromWorker = (b: unknown): Built => {
          const r = (b ?? {}) as Record<string, unknown>;
          const raw = Array.isArray(r.issues) ? (r.issues as unknown[]) : [];
          const issues = raw.map((i) => {
            const o = (i ?? {}) as Record<string, unknown>;
            return {
              code: typeof o.code === 'string' ? o.code : 'run',
              message: typeof o.message === 'string' ? o.message : 'The diagram failed to draw.',
              ...(typeof o.line === 'number' ? { line: o.line } : {}),
              ...(typeof o.column === 'number' ? { column: o.column } : {}),
            };
          });
          const stage =
            (['compile', 'run', 'render'] as const).find((s) => s === r.stage) ?? 'render';
          if (typeof r.svg !== 'string' || r.svg === '' || issues.length) {
            return {
              ...failed('run', ''),
              issues: issues.length ? issues : failed('run', 'The diagram drew nothing.').issues,
              stage,
            };
          }
          const checked = finishSvg(r.svg, width, opts);
          return { ...checked, stage: checked.ok ? 'done' : 'render' };
        };
        let done = false;
        const finish = (b: Built) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          void worker.terminate();
          resolve(b);
        };
        // Loading the worker has its own, generous budget; the module's time starts once it is ready.
        let timer = setTimeout(
          () =>
            finish(failed('timeout', 'The diagram worker did not start. Try again in a moment.')),
          STARTUP_MS,
        );
        worker.on('message', (m: unknown) => {
          const msg = (m ?? {}) as { type?: unknown; built?: unknown };
          if (msg.type === 'ready') {
            clearTimeout(timer);
            timer = setTimeout(
              () =>
                finish(
                  failed(
                    'timeout',
                    `The diagram took longer than ${timeoutMs / 1000} s to draw. Look for a loop that never ends.`,
                  ),
                ),
              timeoutMs,
            );
            return;
          }
          finish(fromWorker(msg.type === 'result' ? msg.built : m));
        });
        worker.once('error', (e: unknown) =>
          finish(failed('run', `The diagram failed to draw: ${errorText(e)}`)),
        );
        worker.once('exit', (code) =>
          finish(failed('run', `The diagram stopped before it finished drawing (exit ${code}).`)),
        );
      }),
  );
}

const STARTUP_MS = 30_000;
/** Builds at once: a doc with many diagrams queues rather than starving every worker of CPU. */
const MAX_WORKERS = Math.max(1, Math.min(4, availableParallelism() - 1));
let running = 0;
const waiting: (() => void)[] = [];

async function withSlot<T>(task: () => Promise<T>): Promise<T> {
  if (running >= MAX_WORKERS) await new Promise<void>((r) => waiting.push(r));
  running++;
  try {
    return await task();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

/** The body of a build worker: read the request, build it, post the result. */
export async function serveBuildWorker(): Promise<void> {
  if (!parentPort) throw new Error('serveBuildWorker runs inside a worker thread.');
  const { build, lockCodeGeneration } = await import('./index.js');
  const { source, opts } = workerData as Request;
  lockCodeGeneration();
  parentPort.postMessage({ type: 'ready' });
  parentPort.postMessage({ type: 'result', built: build(source, opts) });
}
