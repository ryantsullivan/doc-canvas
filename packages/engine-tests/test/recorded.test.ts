import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'vitest';
import { cleanly } from './app.js';
import { replay, type Recording } from './recording.js';

const recorded = fileURLToPath(new URL('recorded/', import.meta.url));

// They run side by side, so on a slow machine each also waits for the others.
const TIME = 90_000;

describe('what was answered before', () => {
  for (const name of readdirSync(recorded))
    it.concurrent(name, { timeout: TIME }, async ({ expect }) => {
      const recording = JSON.parse(readFileSync(recorded + name, 'utf8')) as Recording;
      const now = `${JSON.stringify(await cleanly(() => replay(recording)), null, 1)}\n`;
      await expect(now).toMatchFileSnapshot(recorded + name);
    });
});
