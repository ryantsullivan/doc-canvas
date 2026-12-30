// The default build worker. Registers a small loader that compiles the package's TypeScript with
// sucrase (pure JS), then serves one build.
import { register } from 'node:module';

register(new URL('./ts-hooks.mjs', import.meta.url));
const { serveBuildWorker } = await import('./isolate.ts');
await serveBuildWorker();
