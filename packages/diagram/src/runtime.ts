import * as React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import type { ComponentType } from 'react';
import * as kit from './kit/index.js';
import type { Row } from './kit/context.js';

export interface DiagramProps {
  width: number;
  rows: Row[];
}

/** A compiled, instantiated diagram module. */
export interface DiagramModule {
  default: ComponentType<DiagramProps>;
  width: number;
  /** The rows in the module, as CSV. */
  data?: string;
}

/** Runs compiled code with `require`, `exports` and `module` and returns `module.exports`. */
export type Runner = (code: string, scope: Record<string, unknown>) => void;

/**
 * Refuse props that would put raw markup or script into the picture. The validator refuses them in
 * JSX it can read; this catches the ones a module builds at run time (spreads, computed keys).
 */
export function guardProps(props: unknown): void {
  if (!props || typeof props !== 'object') return;
  for (const key of Reflect.ownKeys(props)) {
    if (typeof key !== 'string') continue;
    if (key === 'dangerouslySetInnerHTML') {
      throw new Error('dangerouslySetInnerHTML is not allowed in a diagram; write the SVG as JSX.');
    }
    if (/^xmlns/i.test(key) || key.includes(':')) {
      throw new Error(`${key} is not allowed: a diagram draws in the SVG namespace only.`);
    }
    if (/^on/i.test(key)) {
      throw new Error(
        `${key} is not allowed: a diagram is a picture, and the page handles clicks.`,
      );
    }
  }
}

function guarded<F extends (...args: never[]) => unknown>(fn: F, propsAt: number): F {
  return ((...args: Parameters<F>) => {
    guardProps(args[propsAt]);
    const el = fn(...args);
    // Freeze the element and its props, so nothing can be added to them after the check.
    if (el && typeof el === 'object') {
      Object.freeze((el as { props?: object }).props);
      Object.freeze(el);
    }
    return el;
  }) as F;
}

/** React and the JSX runtime as a module sees them: element creation checks its props. */
const moduleReact = Object.freeze({
  ...React,
  createElement: guarded(React.createElement, 1),
  cloneElement: guarded(React.cloneElement, 1),
});
const moduleJsx = Object.freeze({
  Fragment: jsxRuntime.Fragment,
  jsx: guarded(jsxRuntime.jsx, 1),
  jsxs: guarded(jsxRuntime.jsxs, 1),
});

const MODULES: Record<string, unknown> = {
  react: moduleReact,
  'react/jsx-runtime': moduleJsx,
  '@doc-canvas/diagram/kit': kit,
};

/** Instantiate compiled code with the kit and React as its only imports. */
export function instantiate(code: string, run: Runner): DiagramModule {
  const module = { exports: {} as Record<string, unknown> };
  const require = (name: string) => {
    if (!(name in MODULES)) throw new Error(`A diagram cannot import "${name}".`);
    return MODULES[name];
  };
  run(code, { require, exports: module.exports, module });
  const exp = module.exports;
  const component = exp.default;
  if (typeof component !== 'function')
    throw new Error('The module has no default export component.');
  const width = Number(exp.width);
  const data = typeof exp.data === 'string' ? exp.data : undefined;
  return { default: component as ComponentType<DiagramProps>, width, ...(data ? { data } : {}) };
}

/** The host's function constructors: every host function's `.constructor` reaches one of them. */
const CONSTRUCTORS = [
  Function,
  Object.getPrototypeOf(async function () {}).constructor,
  Object.getPrototypeOf(function* () {}).constructor,
  Object.getPrototypeOf(async function* () {}).constructor,
] as ((...args: string[]) => unknown)[];

function refuse(): never {
  throw new EvalError('Code generation from strings disallowed for this context');
}

/** How many guarded runs are open; `Infinity` once `lockCodeGeneration` has run. */
let openRuns = 0;
let gatesInstalled = false;

/**
 * Put a gate on each host property a module could use to reach code generation or to run its own
 * function later: every function constructor's `prototype.constructor`, and `Error`'s
 * `prepareStackTrace` and `captureStackTrace`. A gate is a non-configurable accessor, installed
 * once, so nothing can redefine or delete it, and no restore step is needed that a module could make
 * fail. While a guarded run is open, `.constructor` reads as a function that throws, and the
 * stack-trace hooks refuse writes. Outside one they behave as the plain data properties they were
 * for reads and assignments; what changes for good is that they can no longer be redefined (with
 * `Object.defineProperty`) or deleted, and a descriptor read shows a getter and setter. That is the
 * price of a guard with nothing to restore; a host that cannot pay it builds with `buildIsolated`.
 */
function installGates(): void {
  if (gatesInstalled) return;
  gatesInstalled = true;
  for (const C of CONSTRUCTORS) {
    const proto = C.prototype as object;
    const desc = Object.getOwnPropertyDescriptor(proto, 'constructor')!;
    let value: unknown = desc.value;
    Object.defineProperty(proto, 'constructor', {
      configurable: false,
      enumerable: desc.enumerable ?? false,
      get: () => (openRuns > 0 ? refuse : value),
      set(this: object, v: unknown) {
        if (this === proto) {
          if (openRuns > 0) throw new TypeError('Cannot assign to read only property constructor');
          value = v;
          return;
        }
        // An assignment on an object that inherits the gate makes its own property, as it would
        // have; on a frozen object it changes nothing, as a plain assignment would.
        Reflect.defineProperty(this, 'constructor', {
          value: v,
          writable: true,
          enumerable: true,
          configurable: true,
        });
      },
    });
  }
  const E = Error as unknown as Record<string, unknown>;
  for (const k of ['prepareStackTrace', 'captureStackTrace']) {
    const desc = Object.getOwnPropertyDescriptor(E, k);
    if (desc && !desc.configurable) continue;
    let value: unknown = desc?.value;
    const set = function (this: object, v: unknown): void {
      if (this !== E) {
        // A subclass that sets its own hook gets an own property, as it would have.
        const own = { value: v, writable: true, enumerable: true, configurable: true };
        if (Reflect.defineProperty(this, k, own)) return;
        // Refused: only a view of Error itself (a Proxy over it) goes on to set the shared hook.
        // A frozen subclass changes nothing, as a plain assignment would.
        if (Object.getOwnPropertyDescriptor(this, k)?.set !== set) return;
      }
      if (openRuns > 0) throw new TypeError(`Cannot assign to read only property ${k}`);
      value = v;
    };
    Object.defineProperty(E, k, {
      configurable: false,
      enumerable: desc?.enumerable ?? false,
      get: () => value,
      set,
    });
  }
  // V8 reads `stackTraceLimit` only as a data property, so it stays one: a writable number that can
  // never become a getter. (React writes it while rendering.)
  // In an engine without one, a plain writable property is defined so no getter can take its place.
  const limit = Object.getOwnPropertyDescriptor(E, 'stackTraceLimit');
  if (!limit)
    Object.defineProperty(E, 'stackTraceLimit', {
      value: undefined,
      writable: true,
      enumerable: false,
      configurable: false,
    });
  else if (limit.configurable)
    Object.defineProperty(E, 'stackTraceLimit', { ...limit, configurable: false });
}

/**
 * Run `fn` with the host's function constructors unreachable through `.constructor`.
 *
 * The fresh V8 context refuses `eval` and `Function` of its own, but a module also holds host
 * objects: React, the kit, its props. `Box.constructor` is the host's `Function`, which would compile
 * `return process` in the studio itself. While a module runs or renders (both synchronous), every
 * `<host function>.constructor` is a function that throws instead, and the host's stack-trace hooks
 * cannot be set. The real constructors stay in place for the host's own code, which names them
 * directly. This is defence in depth for trusted modules: anything Claude or a file wrote goes
 * through `buildIsolated`.
 */
export function withoutCodeGeneration<T>(fn: () => T): T {
  installGates();
  openRuns++;
  try {
    return fn();
  } finally {
    openRuns--;
  }
}

/**
 * Make every host function's `.constructor` throw for good, and the stack-trace hooks fixed. For a
 * throwaway build worker, where nothing the module leaves behind (a getter, a finaliser) should ever
 * find the real constructors.
 */
export function lockCodeGeneration(): void {
  installGates();
  openRuns = Infinity;
}

/** A runner for the page (the sandboxed frame origin): a plain function scope. */
export const functionRunner: Runner = (code, scope) => {
  const names = Object.keys(scope);
  // The frame origin's CSP is the boundary here; `validate` has already refused eval and globals.
  const fn = new Function(...names, `"use strict";\n${code}`) as (...args: unknown[]) => void;
  fn(...names.map((n) => scope[n]));
};
