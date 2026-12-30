import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { smoke } from '../smoke-plugin.mjs';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'doc-canvas-smoke-test-'));
  mkdirSync(join(root, 'dist'));
  writeFileSync(
    join(root, '.mcp.json'),
    JSON.stringify({
      mcpServers: {
        studio: {
          command: process.execPath,
          args: ['${CLAUDE_PLUGIN_ROOT}/dist/program.mjs'],
          env: { DOC_CANVAS_ROOT: '${CLAUDE_PROJECT_DIR}' },
        },
      },
    }),
  );
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A stand-in program: answers initialize and tools/list over stdio with the given tool names. */
function fakeProgram(tools: string[]) {
  writeFileSync(
    join(root, 'dist/program.mjs'),
    `import { createInterface } from 'node:readline';
const tools = ${JSON.stringify(tools)};
createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.id === undefined) {
    // Like a real MCP server, ask the client something with an id that clashes with ours.
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'roots/list' }) + '\\n');
    return;
  }
  if (msg.method === undefined) return;
  const result = msg.method === 'initialize'
    ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'studio', version: process.env.DOC_CANVAS_ROOT ? '1' : '0' } }
    : { tools: tools.map((name) => ({ name, inputSchema: { type: 'object' } })) };
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\\n');
});
`,
  );
}

describe('smoke', () => {
  it('passes a program that answers the handshake and lists its tools', async () => {
    fakeProgram(['open_doc', 'list_docs', 'read_doc', 'draw', 'look', 'write_section']);
    const { server, tools } = await smoke(root);
    expect(server).toBe('studio 1');
    expect(tools).toHaveLength(6);
  });

  it('fails when a required tool is missing', async () => {
    fakeProgram(['open_doc']);
    await expect(smoke(root)).rejects.toThrow(/does not list list_docs, read_doc/);
  });

  it('fails when the program exits', async () => {
    writeFileSync(join(root, 'dist/program.mjs'), 'process.exit(3);');
    await expect(smoke(root)).rejects.toThrow(/exited with code 3/);
  });

  it('fails clearly when the command cannot start', async () => {
    writeFileSync(
      join(root, '.mcp.json'),
      JSON.stringify({ mcpServers: { studio: { command: join(root, 'no-such-node'), args: [] } } }),
    );
    await expect(smoke(root)).rejects.toThrow(/did not start/);
  });

  it('fails when the program never answers', async () => {
    writeFileSync(join(root, 'dist/program.mjs'), 'setInterval(() => {}, 1000);');
    await expect(smoke(root, { timeoutMs: 300 })).rejects.toThrow(/no answer/);
  });
});
