import { createContext, runInContext } from 'node:vm';
import { withoutCodeGeneration, type Runner } from './runtime.js';

export { withoutCodeGeneration, lockCodeGeneration } from './runtime.js';

/**
 * A runner for Node: the module's top level runs in a fresh V8 context with no `process`,
 * `require` or host globals, code generation from strings refused, and a time limit. Rendering
 * itself happens when React calls the component; `build` renders inside `withoutCodeGeneration`,
 * and the studio does that in a worker with its own time limit.
 */
export const vmRunner: Runner = (code, scope) => {
  const names = Object.keys(scope);
  const context = createContext(Object.create(null) as object, {
    codeGeneration: { strings: false, wasm: false },
    // Promise jobs of the module run before runInContext returns, inside the time limit and the
    // guard, rather than later on the host's queue.
    microtaskMode: 'afterEvaluate',
  });
  // Stack traces would show the studio's files: freeze the context's Error before the module runs.
  runInContext(
    "Object.defineProperty(Error, 'prepareStackTrace', { value: undefined, writable: false, configurable: false }); Object.freeze(Error);",
    context,
  );
  (context as Record<string, unknown>).__dcArgs = names.map((n) => scope[n]);
  // The call itself runs inside runInContext, so the time limit covers the module's top level.
  // (Calling the returned function from outside, as before, ran it with no limit at all.)
  const source =
    `(function (${names.join(', ')}) { "use strict";\n${code}\n})` +
    `.apply(undefined, (() => { const a = globalThis.__dcArgs; delete globalThis.__dcArgs; return a; })());`;
  withoutCodeGeneration(() =>
    runInContext(source, context, { timeout: 1000, filename: 'diagram.jsx' }),
  );
};
