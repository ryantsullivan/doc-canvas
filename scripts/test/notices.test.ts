import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ownNotices } from '../plugin.mjs';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const shipped = readFileSync(join(repo, 'THIRD-PARTY-NOTICES.txt'), 'utf8');

describe('the third-party notices', () => {
  it('name every font that KaTeX brings', () => {
    const katex = dirname(
      createRequire(join(repo, 'packages/web/package.json')).resolve('katex/package.json'),
    );
    const families = readdirSync(join(katex, 'dist/fonts')).map((file) => file.split('-')[0]!);
    expect(families.length).toBeGreaterThan(0);
    for (const family of new Set(families)) expect(shipped).toContain(family);
  });

  it('have the parts that only this repository knows of', () => {
    const own = ownNotices();
    expect(own.length).toBeGreaterThanOrEqual(5);
    for (const part of own) expect(shipped).toContain(part);
    expect(shipped).toContain('Joyent, Inc. and other Node contributors');
    expect(shipped).toContain('Ported to Rust in engine/crates/doc-markdown');
  });
});
