// Module hooks for the default build worker: `.js` specifiers that name a `.ts`/`.tsx` source in
// this package resolve to it, and those sources are compiled with sucrase.
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { transform } from 'sucrase';

const root = new URL('./', import.meta.url).href;

export async function resolve(specifier, context, next) {
  if (
    context.parentURL?.startsWith(root) &&
    /^\.{1,2}\//.test(specifier) &&
    specifier.endsWith('.js')
  ) {
    for (const ext of ['.ts', '.tsx']) {
      const url = new URL(specifier.slice(0, -3) + ext, context.parentURL);
      if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
    }
  }
  return next(specifier, context);
}

export async function load(url, context, next) {
  if (url.startsWith(root) && /\.tsx?$/.test(url)) {
    const source = await readFile(fileURLToPath(url), 'utf8');
    const { code } = transform(source, {
      transforms: url.endsWith('.tsx') ? ['typescript', 'jsx'] : ['typescript'],
      jsxRuntime: 'automatic',
      production: true,
      disableESTransforms: true,
      filePath: fileURLToPath(url),
    });
    return { format: 'module', source: code, shortCircuit: true };
  }
  return next(url, context);
}
