import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assemble, checkTree, withoutSourceOnly } from '../assemble-plugin.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
let temp: string;

beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'doc-canvas-assemble-'));
});

afterEach(() => {
  rmSync(temp, { recursive: true, force: true });
});

function write(path: string, content: string | object) {
  const full = join(temp, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, typeof content === 'string' ? content : JSON.stringify(content));
}

describe('assemble', () => {
  it('ships the plugin files and leaves development files behind', () => {
    const out = join(temp, 'plugin');
    expect(assemble(repo, out)).toEqual([]);
    for (const path of [
      '.claude-plugin/plugin.json',
      '.mcp.json',
      'hooks/hooks.json',
      'README.md',
      'assets/icon.png',
    ]) {
      expect(existsSync(join(out, path)), path).toBe(true);
    }
    for (const path of ['CLAUDE.md', 'packages', 'hooks/test', 'package.json', 'docs']) {
      expect(existsSync(join(out, path)), path).toBe(false);
    }
  });

  it('ships the README without its source-only parts, and every file it links to', () => {
    const out = join(temp, 'plugin');
    assemble(repo, out);
    const readme = readFileSync(join(out, 'README.md'), 'utf8');
    expect(readme).not.toContain('source-only');
    expect(readme).not.toContain('## Develop');
    expect(readme).toContain('## License');
    const files = [...readme.matchAll(/\]\((?!https?:|#)([^)]+)\)/g)].map((m) => m[1]!);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) expect(existsSync(join(out, file)), file).toBe(true);
  });

  it('refuses a source-only part that is not closed', () => {
    expect(withoutSourceOnly('a\n\n<!-- source-only -->\nb\n<!-- /source-only -->\n\nc\n')).toBe(
      'a\n\nc\n',
    );
    expect(() => withoutSourceOnly('a\n<!-- source-only -->\nb\n')).toThrow(/source-only/);
  });

  it('refuses to empty the repo, a folder holding it, or a source folder', () => {
    const fake = join(temp, 'repo');
    write('repo/packages/keep.txt', 'keep');
    write('repo/.claude-plugin/plugin.json', { name: 'x', network: { hosts: [] } });
    write('repo/THIRD-PARTY-NOTICES.txt', 'None.');
    expect(() => assemble(fake, fake)).toThrow(/Refusing/);
    expect(() => assemble(fake, temp)).toThrow(/Refusing/);
    expect(() => assemble(fake, join(fake, 'packages'))).toThrow(/Refusing/);
    expect(existsSync(join(fake, 'packages/keep.txt'))).toBe(true);
    expect(assemble(fake, join(fake, 'out/plugin'))).toEqual([]);
  });

  it('stamps the build number into the patch version', () => {
    const out = join(temp, 'plugin');
    assemble(repo, out, { build: '57' });
    const manifest = JSON.parse(readFileSync(join(out, '.claude-plugin/plugin.json'), 'utf8'));
    expect(manifest.version).toMatch(/^\d+\.\d+\.57$/);
    expect(() => assemble(repo, out, { build: 'abc' })).toThrow(/Bad build number/);
  });

  it('requires a program for each system, and all else that is run, for a release', () => {
    const fake = join(temp, 'repo');
    const out = join(temp, 'plugin');
    const program = '${CLAUDE_PLUGIN_ROOT}/dist/engine/doc-canvas';
    write('repo/.claude-plugin/plugin.json', { name: 'x', network: { hosts: [] } });
    write('repo/THIRD-PARTY-NOTICES.txt', 'None.');
    write('repo/.mcp.json', { mcpServers: { studio: { command: program } } });
    write('repo/dist/web/index.html', '');
    expect(assemble(fake, out)).toEqual([]);
    expect(assemble(fake, out, { requireDist: true })).toEqual([
      'dist/engine/doc-canvas: run by the plugin but not shipped',
      'dist/engine/doc-canvas.exe: run by the plugin but not shipped',
    ]);
    write('repo/dist/engine/doc-canvas', 'the one for Linux');
    write('repo/dist/engine/doc-canvas.exe', 'the one for Windows');
    expect(assemble(fake, out, { requireDist: true })).toEqual([]);
    expect(readFileSync(join(out, 'dist/engine/doc-canvas.exe'), 'utf8')).toBe(
      'the one for Windows',
    );
  });

  it('listens for the page of all files wherever it listens for the canvas', () => {
    interface Hook {
      command: string;
      args: string[];
    }
    const file = JSON.parse(readFileSync(join(repo, 'hooks/hooks.json'), 'utf8')) as {
      hooks: Record<string, { hooks: Hook[] }[]>;
    };
    let count = 0;
    for (const { hooks } of Object.values(file.hooks).flat())
      for (const hook of hooks) {
        const event = hook.args[0]?.match(/\/(listen|prompt-submit)\.mjs$/)?.[1];
        if (!event) continue;
        count++;
        const command = '${CLAUDE_PLUGIN_ROOT}/dist/engine/doc-canvas';
        expect(hooks).toContainEqual({ ...hook, command, args: ['hook', event] });
      }
    expect(count).toBeGreaterThan(4);
  });
});

describe('checkTree', () => {
  it('flags node_modules, links, bin/, network hosts, and a missing icon or hook script', () => {
    write('.claude-plugin/plugin.json', {
      name: 'x',
      icon: './assets/icon.png',
      network: { hosts: ['example.com'] },
    });
    write('dist/node_modules/a/index.js', '');
    write('bin/tool', '');
    write('hooks/hooks.json', {
      hooks: {
        SessionStart: [
          {
            hooks: [
              { type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/hooks/x.mjs'] },
            ],
          },
        ],
      },
    });
    symlinkSync('/etc/hosts', join(temp, 'link'));
    const problems = checkTree(temp);
    expect(problems).toEqual(
      expect.arrayContaining([
        'dist/node_modules: node_modules must not ship',
        'link: symbolic links do not survive install',
        'bin/: a top-level bin/ folder is not allowed',
        '.claude-plugin/plugin.json: network.hosts must be an empty list',
        "./assets/icon.png: named as the plugin's icon but not shipped",
        'hooks/x.mjs: run by the plugin but not shipped',
      ]),
    );
  });
});
