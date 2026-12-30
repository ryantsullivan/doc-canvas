/**
 * The Node entry, for tests and the canvas's dev server: everything in the browser entry, plus a
 * sandboxed runner. The program runs `drawing.ts` and `shared.ts` in its own way (packages/engine-scripts).
 */
import { build as buildWith, type Built } from './pipeline.js';
import type { RenderOptions } from './render.js';
import { vmRunner, withoutCodeGeneration } from './runtime-node.js';

export * from './shared.js';
export { vmRunner, withoutCodeGeneration, lockCodeGeneration } from './runtime-node.js';

/**
 * Validate, compile, run (in a fresh V8 context) and render a module, in this process. Rendering
 * calls the module's component, so it too runs with the host's function constructors out of reach,
 * but a `node:vm` context is not a security boundary and rendering has no time limit: for anything
 * Claude or a file wrote, use `buildIsolated`, which does the same in a throwaway worker.
 */
export function build(source: string, opts: RenderOptions = {}): Built {
  return withoutCodeGeneration(() => buildWith(source, vmRunner, opts));
}
export { buildIsolated, type IsolateOptions } from './isolate.js';
