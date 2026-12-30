#!/usr/bin/env node
// @ts-check
/**
 * Starts the program of an assembled plugin tree the way Claude Code does (stdio, from
 * `.mcp.json`), in an empty repo, and checks that it answers the MCP handshake and lists its tools.
 * The release job runs this with networking switched off, which is how it proves the prebuilt
 * plugin needs nothing from the network at run time.
 *
 *   node scripts/smoke-plugin.mjs out/plugin
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Some of the tools that it must list. */
export const REQUIRED_TOOLS = ['open_doc', 'list_docs', 'read_doc', 'draw', 'look'];

/**
 * @param {string} pluginRoot
 * @param {{ timeoutMs?: number }} [options]
 * @returns {Promise<{ server: string, tools: string[] }>}
 */
export async function smoke(pluginRoot, options = {}) {
  const config = JSON.parse(readFileSync(join(pluginRoot, '.mcp.json'), 'utf8')).mcpServers.studio;
  const project = mkdtempSync(join(tmpdir(), 'doc-canvas-smoke-'));
  const data = mkdtempSync(join(tmpdir(), 'doc-canvas-data-'));
  /** @param {string} value */
  const expand = (value) =>
    value
      .replaceAll('${CLAUDE_PLUGIN_ROOT}', pluginRoot)
      .replaceAll('${CLAUDE_PROJECT_DIR}', project)
      .replaceAll('${CLAUDE_PLUGIN_DATA}', data);
  const env = Object.fromEntries(
    Object.entries(config.env ?? {}).map(([k, v]) => [k, expand(String(v))]),
  );
  const child = spawn(expand(config.command), (config.args ?? []).map(expand), {
    cwd: project,
    env: { ...process.env, ...env, CLAUDE_PLUGIN_ROOT: pluginRoot, CLAUDE_PROJECT_DIR: project },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdin.on('error', () => {
    // The program exited before reading; the exit handler reports it.
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += chunk));
  /** @type {Promise<void>} */
  const gone = new Promise((done) => child.on('close', () => done()));

  /** @type {Map<number, (message: any) => void>} */
  const waiting = new Map();
  let buffer = '';
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      try {
        const message = JSON.parse(line);
        // Only answers to our own requests: a request from the server also carries an id.
        if (message.method !== undefined || !('result' in message || 'error' in message)) continue;
        const handle = waiting.get(message.id);
        waiting.delete(message.id);
        handle?.(message);
      } catch {
        // Not a JSON-RPC line; the program logs to stderr, so this should not happen.
      }
    }
  });

  let nextId = 1;
  /** @param {string} method @param {unknown} params */
  const request = (method, params) =>
    new Promise((resolveReply, reject) => {
      const id = nextId++;
      const timer = setTimeout(
        () =>
          reject(
            new Error(`${method}: no answer within ${options.timeoutMs ?? 15000} ms\n${stderr}`),
          ),
        options.timeoutMs ?? 15000,
      );
      waiting.set(id, (message) => {
        clearTimeout(timer);
        if (message.error) reject(new Error(`${method}: ${JSON.stringify(message.error)}`));
        else resolveReply(message.result);
      });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });

  /** @type {Promise<never>} */
  const exited = new Promise((_, reject) => {
    child.on('exit', (code) =>
      reject(new Error(`the program exited with code ${code}\n${stderr}`)),
    );
    child.on('error', (error) => reject(new Error(`the program did not start: ${error.message}`)));
  });
  exited.catch(() => {});
  try {
    /** @type {any} */
    const init = await Promise.race([
      request('initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'doc-canvas-smoke', version: '0' },
      }),
      exited,
    ]);
    child.stdin.write(
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n',
    );
    /** @type {any} */
    const list = await Promise.race([request('tools/list', {}), exited]);
    const tools = (list.tools ?? []).map((/** @type {{ name: string }} */ t) => t.name);
    const missing = REQUIRED_TOOLS.filter((name) => !tools.includes(name));
    if (missing.length > 0) throw new Error(`the program does not list ${missing.join(', ')}`);
    return { server: `${init.serverInfo?.name} ${init.serverInfo?.version}`, tools };
  } finally {
    child.kill();
    await Promise.race([gone, new Promise((done) => setTimeout(done, 5000))]);
    for (const dir of [project, data]) {
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
      } catch {
        // A temp folder left behind must not hide the result.
      }
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = resolve(process.argv[2] ?? 'out/plugin');
  smoke(root).then(
    ({ server, tools }) => {
      console.log(`${server} answered and lists ${tools.length} tools: ${tools.join(', ')}`);
      process.exit(0);
    },
    (error) => {
      console.error(String(error instanceof Error ? error.message : error));
      process.exit(1);
    },
  );
}
