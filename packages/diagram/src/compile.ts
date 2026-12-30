import { transform } from 'sucrase';

export interface Compiled {
  /** CommonJS-style code: expects `require`, `exports` and `module` in scope. */
  code: string;
}

/**
 * Compile a diagram module (ES module + JSX) with sucrase, a pure-JavaScript compiler. Validate the
 * source first: compiling does not make a module safe.
 */
export function compile(source: string): Compiled {
  const { code } = transform(source, {
    transforms: ['jsx', 'imports'],
    jsxRuntime: 'automatic',
    production: true,
    disableESTransforms: true,
  });
  return { code };
}
