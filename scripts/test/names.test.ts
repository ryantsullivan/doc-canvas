import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../plugin.mjs', import.meta.url));
const hashOf = (name: string) => createHash('sha256').update(name).digest('hex');

/** Runs the check of texts as `.github/workflows/names.yml` does, on a list of its own. */
function check(list: string, text: string) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [script, 'names', '--stdin'], {
    input: text,
    encoding: 'utf8',
    env: { ...process.env, GITHUB_ACTIONS: 'true', GITHUB_EVENT_PATH: '', FORBIDDEN_TERMS: list },
  });
  return { status, said: stdout + stderr };
}

// Made-up names.
const one = 'vexmoor';
const two = 'zorblatt quimby';

describe('the check for names that must stay out', () => {
  it.each([
    ['plain', `${one}\n${two}`],
    ['hashed', `# a note\n${hashOf(one)}\n${hashOf(two)}\n`],
  ])('fails on a planted name when the list is %s, and does not say it', (_, list) => {
    for (const text of [
      `Thanks to ${one}`,
      `See ${two.replace(' q', 'Q')}.md`,
      `The ${two.toUpperCase()} plan`,
    ]) {
      const { status, said } = check(list, text);
      expect(status, said).toBe(1);
      for (const word of [one, ...two.split(' ')]) expect(said.toLowerCase()).not.toContain(word);
    }
    expect(check(list, 'Nothing to find here')).toMatchObject({ status: 0 });
  });

  it('does not pass without a list, or on one that it cannot use', () => {
    for (const list of ['', '# only a note', hashOf(one).slice(0, 50), `${one}, ${two}`]) {
      expect(check(list, 'Nothing to find here').status).toBe(1);
    }
  });
});
