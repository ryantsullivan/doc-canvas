/**
 * The browser-safe entry. It has no Node built-ins.
 *
 * `build` runs a module's code, so call it only on the sandboxed frame origin (or in a Web Worker
 * there), never on the canvas origin: the validator allows only plain data globals and the first
 * build locks host constructors for good, but it cannot stop a loop, and the frame origin's CSP
 * is the boundary. The canvas itself shows the SVG the studio rendered.
 */
import { build as buildWith, type Built } from './pipeline.js';
import type { RenderOptions } from './render.js';
import { functionRunner, lockCodeGeneration } from './runtime.js';

let locked = false;

export * from './shared.js';

/** Validate, compile, run and render a module in the page. */
export function build(source: string, opts: RenderOptions = {}): Built {
  // The frame origin exists only to draw diagrams, so lock host constructors for good: nothing a
  // module leaves behind (a promise job, a getter) can find them later.
  if (!locked) {
    lockCodeGeneration();
    locked = true;
  }
  return buildWith(source, functionRunner, opts);
}
