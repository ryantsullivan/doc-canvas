#!/usr/bin/env node
// @ts-check
/**
 * The free check of the eval suite, the skills and the agents, without a model: the shared one
 * (`vendor/canvas-design/plugin/evals.mjs`), with what differs here.
 *
 * Usage: node scripts/check-evals.mjs [plugin-root]
 */
import { resolve } from 'node:path';
import { runEvalCheck } from '../vendor/canvas-design/plugin/evals.mjs';

/** @type {import('../vendor/canvas-design/plugin/evals.mjs').EvalOptions} */
// `roof` is a part of a drawing in an example.
const options = { server: 'studio', notTools: ['roof'] };

if (!runEvalCheck(resolve(process.argv[2] ?? '.'), options)) process.exitCode = 1;
