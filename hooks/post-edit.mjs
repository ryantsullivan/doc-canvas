#!/usr/bin/env node
// @ts-check
/**
 * PostToolUse on Write and Edit: when Claude edits a Markdown file that is open in the canvas (or has
 * a sidecar folder), it says the studio merged the change into the live page, steers Claude back to
 * the doc-canvas tools, and runs quick checks on the file.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import {
  SIDECAR_SUFFIX,
  emitContext,
  isInside,
  projectRoot,
  readInput,
  readStudio,
  runHook,
  toPosix,
  isMain,
} from './lib.mjs';

/** At most this many check findings are listed. */
const MAX_FINDINGS = 8;

/**
 * Quick checks on a Markdown file: git conflict markers, images without alt text, and relative links
 * or images that point at nothing. Code blocks and inline code are skipped.
 * @param {string} text
 * @param {(target: string) => boolean} exists resolves a relative target against the doc's folder
 * @returns {string[]}
 */
export function quickCheck(text, exists) {
  const findings = [];
  let fence = '';
  let markers = 0;
  const lines = text.split(/\r?\n/);
  for (const [index, raw] of lines.entries()) {
    const n = index + 1;
    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(raw);
    if (fenceMatch) {
      const mark = /** @type {string} */ (fenceMatch[1]);
      if (!fence) fence = mark;
      else if (mark[0] === fence[0] && mark.length >= fence.length) fence = '';
      continue;
    }
    if (fence) continue;
    if (/^(<{7}|>{7})( |$)/.test(raw)) {
      markers++;
      continue;
    }
    const line = raw.replace(/`[^`]*`/g, '');
    for (const match of line.matchAll(/(!?)\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
      const [, bang, label, target = ''] = match;
      if (bang && !label?.trim()) findings.push(`line ${n}: image ${target} has no alt text`);
      if (/^([a-z][a-z0-9+.-]*:|#|\/\/)/i.test(target)) continue;
      const path = decodeSafe(target.replace(/[#?].*$/, ''));
      if (path && !exists(path))
        findings.push(`line ${n}: ${bang ? 'image' : 'link'} ${target} points at nothing`);
    }
  }
  if (markers > 0)
    findings.unshift('the file has git conflict markers; resolve them in the canvas');
  return findings;
}

/** @param {string} text */
function decodeSafe(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/**
 * The context for an edit of `filePath`, or '' when the file is not a canvas doc.
 * @param {string} root
 * @param {string} filePath
 */
export function editContext(root, filePath) {
  const path = isAbsolute(filePath) ? filePath : resolve(root, filePath);
  if (!/\.md$/i.test(path) || !isInside(root, path) || !existsSync(path)) return '';
  const rel = toPosix(relative(root, path));
  const studio = readStudio(root);
  const open = studio?.open.includes(rel) ?? false;
  const tracked = existsSync(path.replace(/\.md$/i, SIDECAR_SUFFIX));
  if (!open && !tracked) return '';

  const lines = [];
  if (open) {
    lines.push(
      `doc-canvas: \`${rel}\` is open in the canvas. The studio merges this file edit into the live page, ` +
        `but it bypasses suggestions and the one-step undo the person relies on. For further changes to ` +
        `this doc, use read_doc and propose_edit or write_section instead of Edit or Write.`,
    );
  } else {
    lines.push(
      `doc-canvas: \`${rel}\` has comments or suggestions in its sidecar folder. They re-anchor by quoted ` +
        `text when the doc next opens; prefer the doc-canvas tools for edits to this doc.`,
    );
  }
  const base = dirname(path);
  const findings = quickCheck(readFileSync(path, 'utf8'), (target) =>
    existsSync(target.startsWith('/') ? join(root, target) : resolve(base, target)),
  );
  if (findings.length > 0) {
    lines.push(`Quick check of \`${rel}\`:`);
    for (const finding of findings.slice(0, MAX_FINDINGS)) lines.push(`- ${finding}`);
    if (findings.length > MAX_FINDINGS) lines.push(`- and ${findings.length - MAX_FINDINGS} more.`);
  }
  return lines.join('\n');
}

if (isMain(import.meta.url)) {
  await runHook(async () => {
    const input = await readInput();
    const filePath = input.tool_input?.file_path;
    if (typeof filePath !== 'string') return;
    emitContext('PostToolUse', editContext(projectRoot(input), filePath));
  });
}
