// @ts-check
/**
 * Whether a Claude Code session stays open after a turn, so it can be woken for a comment. A run that
 * ends with its answer (`claude -p`) would wait for the listening hook instead of ending, so nobody
 * may listen there. Whether a person started the session in a terminal does not matter: desktop apps,
 * editors, Remote Control and background sessions stay open too, though Claude Code calls some of them
 * unattended.
 */
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { win32 } from 'node:path';
import { promisify } from 'node:util';

/**
 * - `open`: it stays open.
 * - `streams`: it takes messages from a program for as long as that program likes, perhaps only one.
 * - `once`: it ends with its answer.
 * - `unknown`: it was not started in a terminal, and the system does not say how.
 * @typedef {'open' | 'streams' | 'once' | 'unknown'} SessionKind
 */

/**
 * @param {NodeJS.ProcessEnv} env the hook's environment
 * @param {() => Promise<string[] | null>} readArgs the arguments Claude Code was started with, or null
 * @returns {Promise<SessionKind>}
 */
export async function sessionKind(env, readArgs) {
  const entry = env.CLAUDE_CODE_ENTRYPOINT ?? '';
  // Claude Code itself changes `cli` to `sdk-cli` in print mode.
  if (entry === '' || entry === 'cli') return 'open';
  const sdk = entry.startsWith('sdk');
  // With an SDK entry point, only a session in a terminal is called attended.
  if (sdk && env.CLAUDE_CODE_SESSION_ATTENDED === '1') return 'open';
  const args = await readArgs();
  if (args) {
    if (takesStream(args)) return sdk ? 'streams' : 'open';
    return sdk || args.includes('-p') || args.includes('--print') ? 'once' : 'open';
  }
  if (!sdk) return 'open';
  // The SDK libraries always stream; `sdk-cli` is also what a plain `claude -p` says.
  return entry === 'sdk-cli' ? 'unknown' : 'streams';
}

/** @param {string[]} args */
function takesStream(args) {
  return args.some(
    (arg, i) =>
      arg === '--input-format=stream-json' ||
      (arg === '--input-format' && args[i + 1] === 'stream-json') ||
      /^--sdk-url(=|$)/.test(arg),
  );
}

/**
 * The arguments a process was started with, or null where the system does not say.
 * @param {number} pid
 * @param {NodeJS.Platform} [platform]
 * @returns {Promise<string[] | null>}
 */
export async function argsOf(pid, platform = process.platform) {
  try {
    if (platform === 'linux') {
      const args = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean);
      return args.length ? args : null;
    }
    const [file, args] = platform === 'win32' ? windowsQuery(pid) : macQuery(pid);
    const { stdout } = await promisify(execFile)(file, args, {
      timeout: 15_000,
      windowsHide: true,
    });
    return splitArgs(stdout);
  } catch {
    return null;
  }
}

/** @param {number} pid @returns {[string, string[]]} */
const macQuery = (pid) => ['ps', ['-ww', '-o', 'args=', '-p', String(pid)]];

/** @param {number} pid @returns {[string, string[]]} */
function windowsQuery(pid) {
  // By its full path, so nothing else called powershell is run.
  const folder = process.env.SystemRoot ?? 'C:\\Windows';
  return [
    win32.join(folder, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `(Get-CimInstance Win32_Process -Filter 'ProcessId=${Math.trunc(pid)}').CommandLine`,
    ],
  ];
}

/**
 * Splits a command line at spaces outside double quotes, which is enough to find options in it.
 * @param {string} line
 * @returns {string[] | null}
 */
export function splitArgs(line) {
  const args = line.trim().match(/(?:[^\s"]|"(?:\\.|[^"\\])*(?:"|$))+/g);
  return args ? args.map((arg) => arg.replaceAll('"', '')) : null;
}
