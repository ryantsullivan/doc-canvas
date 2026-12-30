#!/usr/bin/env node
// @ts-check
/**
 * SessionEnd (also `/clear`): stops this session's listener by removing its file, and gives back the
 * requests it holds, so the next session hears about any that were never answered.
 */
import { rmSync } from 'node:fs';
import { releaseClaims } from './claims.mjs';
import { projectRoot, readInput, runHook, sessionHolder, studiosFor } from './lib.mjs';
import { listenerPath } from './listen.mjs';

await runHook(async () => {
  const input = await readInput();
  const root = projectRoot(input);
  rmSync(listenerPath(root, input.session_id), { force: true });
  const { own } = studiosFor(root, input.session_id);
  releaseClaims(root, [...(own ? [own.instance] : []), sessionHolder(input.session_id)]);
});
