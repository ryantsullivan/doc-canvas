import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { format, resolveConfig } from 'prettier';
import { expect, it } from 'vitest';

const file = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url));

interface Tool {
  name: string;
  description: string;
  inputSchema: unknown;
}

/** After a change to the tools, run `pnpm vitest run scripts/test/eval-tools.test.ts --update`. */
it('gives Claude the same tools in the evals as in a session', async () => {
  const text = readFileSync(file('engine/crates/doc-canvas/tools.json'), 'utf8');
  const tools = (JSON.parse(text) as Tool[]).map(({ name, description, inputSchema }) => ({
    name,
    description,
    inputSchema,
  }));
  const path = file('evals/mocks/studio/_tools.json');
  const options = { ...(await resolveConfig(path)), filepath: path };
  const mocked = await format(JSON.stringify({ tools }, null, 2), options);
  await expect(mocked).toMatchFileSnapshot(path);
});
