#!/usr/bin/env node
// @ts-check
/**
 * SessionStart: checks that the program of the plugin is there and made for this system, and tells Claude
 * about requests from the canvas that are already waiting.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  emitContext,
  oneLine,
  projectRoot,
  readInput,
  readStudio,
  runHook,
  pendingRequests,
  isMain,
} from './lib.mjs';

/**
 * The problem that would stop the program from starting, as a sentence for Claude.
 * @param {string} pluginRoot
 * @param {string} [system] e.g. `linux x64`
 * @returns {string[]}
 */
export function buildProblems(pluginRoot, system = `${process.platform} ${process.arch}`) {
  const isCheckout = existsSync(join(pluginRoot, 'packages'));
  const isBuilt = ['doc-canvas', 'doc-canvas.exe'].some((name) =>
    existsSync(join(pluginRoot, 'dist', 'engine', name)),
  );
  if (!isBuilt)
    return [
      isCheckout
        ? `doc-canvas is not built yet, so its tools are missing. Run \`pnpm install && pnpm build\` in ${pluginRoot}, then restart the session.`
        : 'The doc-canvas install is missing its program, dist/engine/doc-canvas, so its tools are missing. Reinstall the plugin from its release branch.',
    ];
  // A checkout is built for the computer that it is on. Windows runs a program for Intel on ARM too.
  if (isCheckout || /^(linux x64|win32 (x64|arm64))$/.test(system)) return [];
  return [
    'This version of doc-canvas needs Windows, or Linux on a 64-bit Intel or AMD computer, so its tools are missing here.',
  ];
}

/**
 * The context this hook adds for a session in `root`.
 * @param {string} root
 * @param {string} pluginRoot
 */
export function sessionContext(root, pluginRoot) {
  const lines = buildProblems(pluginRoot);
  const pending = pendingRequests(root);
  if (pending.length > 0) {
    const docs = [...new Set(pending.map((p) => p.doc))];
    lines.push(
      `doc-canvas: ${pending.length} request${pending.length === 1 ? '' : 's'} from the canvas ` +
        `${pending.length === 1 ? 'is' : 'are'} waiting for Claude in ${docs.map((d) => `\`${d}\``).join(', ')}. ` +
        `The person's first message brings the details.`,
    );
  }
  const studio = readStudio(root);
  if (studio && studio.open.length > 0) {
    lines.push(
      `doc-canvas: the studio is running with ${oneLine(studio.open.join(', '), 300)} open in the canvas. ` +
        `Edit those docs through the doc-canvas tools, not the Edit tool.`,
    );
  }
  return lines.join('\n');
}

if (isMain(import.meta.url)) {
  await runHook(async () => {
    const input = await readInput();
    const pluginRoot =
      process.env.CLAUDE_PLUGIN_ROOT || fileURLToPath(new URL('..', import.meta.url));
    emitContext('SessionStart', sessionContext(projectRoot(input), pluginRoot));
  });
}
