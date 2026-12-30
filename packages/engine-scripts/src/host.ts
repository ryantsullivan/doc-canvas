/**
 * What the engine gives a script: a few functions, and nothing of a browser or of Node. The scripts
 * run in a process of their own, in a JavaScript engine that has no way to files or the network.
 */
import '../../../vendor/canvas-design/engine/crates/canvas-look/js/intl.js';

interface Host {
  /** Asks the canvas for something, such as a file, and waits for the answer. Both are JSON. */
  ask(name: string, args: string): string;
  encode(text: string): Uint8Array;
  decode(bytes: Uint8Array): string;
  toBase64(bytes: Uint8Array): string;
  fromBase64(text: string): Uint8Array;
  random(length: number): Uint8Array;
}

type Calls = Record<string, (args: never) => unknown>;

const globals = globalThis as unknown as Record<string, unknown> & { __host: Host };
export const host = globals.__host;

export function ask<T>(name: string, args: unknown): T {
  return JSON.parse(host.ask(name, JSON.stringify(args ?? null))) as T;
}

/** The functions that the canvas can call by name. */
export function serve(calls: Calls): void {
  globals.__call = async (name: string, args: string) => {
    try {
      const result = await calls[name]!(JSON.parse(args) as never);
      return JSON.stringify({ result: result ?? null });
    } catch (error) {
      return JSON.stringify({ error: described(error) });
    }
  };
}

function described(error: unknown): { name: string; message: string; code?: string } {
  if (!(error instanceof Error)) return { name: 'Error', message: String(error) };
  const { name, message } = error;
  const { code } = error as { code?: unknown };
  return { name, message, ...(typeof code === 'string' ? { code } : {}) };
}

class Encoder {
  encode(text: string) {
    return host.encode(text);
  }
}

class Decoder {
  decode(bytes: Uint8Array) {
    return host.decode(bytes);
  }
}

const later = (run: (...args: unknown[]) => void, _delay?: number, ...args: unknown[]) => {
  void Promise.resolve().then(() => run(...args));
  return 0;
};

Object.assign(globals, {
  TextEncoder: Encoder,
  TextDecoder: Decoder,
  // Only for `Buffer.from(…).toString('base64')`.
  Buffer: {
    from: (data: string | Uint8Array) => {
      const bytes = typeof data === 'string' ? host.encode(data) : data;
      return { toString: () => host.toBase64(bytes) };
    },
  },
  crypto: {
    getRandomValues(into: Uint8Array) {
      into.set(host.random(into.length));
      return into;
    },
  },
  // Everything that is cloned here is JSON.
  structuredClone: (value: unknown) =>
    value === undefined ? undefined : JSON.parse(JSON.stringify(value)),
  setTimeout: later,
  setImmediate: later,
  clearTimeout: () => {},
  console: { log() {}, warn() {}, error() {} },
});
