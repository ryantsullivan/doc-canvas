import { describe, expect, it } from 'vitest';
import { make } from './app.js';

const path = 'docs/a.md';
const TEXT = `# Late evenings

The library closes at six. People who work cannot come.

## Why evenings

Visits bunch up on Saturday, and the study tables are full by eleven in the morning.

Two late evenings would spread them over the week, and would cost one more person at the desk.

## What it costs

| Item | Cost |
| --- | --- |
| Staff | 400 |

## History

The library opened in 1931. It has moved twice since.

## Next

Ask the board in March.
`;

/** The ids of the blocks at the top, in order. */
async function idsOf(app: Awaited<ReturnType<typeof make>>): Promise<string[]> {
  const { text } = await app.tools.readDoc({ path });
  return [...text!.matchAll(/\bb[a-z\d]{8}\b/g)].map(([id]) => id);
}

describe('a new draft of a document', () => {
  it('is a suggestion for each section that changes, and taken whole it reads as drafted', async () => {
    const app = await make({ [path]: TEXT });
    await app.open(path);
    const { text: outline } = await app.tools.readDoc({ path });
    const ids = await idsOf(app);
    expect(ids.length, outline).toBeGreaterThanOrEqual(10);
    const at = async (find: string) => {
      const { text } = await app.tools.readDoc({ path, range: ids });
      return text!.includes(find);
    };
    expect(await at('Ask the board')).toBe(true);
    const comment = await app.tools.comment({
      path,
      find: 'spread them over the week',
      body: 'How?',
    });
    const draft = [
      `[${ids[0]}..${ids[1]}]`,
      '',
      '## Why evenings',
      '',
      'Two late evenings would spread them over the week.',
      '',
      `[${ids[5]}..${ids[6]}]`,
      `[${ids[9]}..${ids[10]}]`,
      '',
      '## Who decides',
      '',
      'The board does.',
    ].join('\n');
    const { summary, text } = await app.tools.reshape({ path, draft, reason: 'Cut to a page.' });
    expect(summary).toMatchObject({ mode: 'suggest', parts: 3 });
    expect(text).toMatch(/“Why evenings”: \d+ words become \d+\./);
    expect(text).toContain('“History” goes.');
    expect(text).toContain('“Who decides” is new.');
    await app.sync();
    expect(await app.read(path)).toBe(TEXT);

    await app.tools.settle({ path, action: 'accept' });
    const now = () => app.read(path);
    await expect
      .poll(now)
      .toBe(
        TEXT.replace(
          /Visits bunch[^]*?at the desk\./,
          'Two late evenings would spread them over the week.',
        ).replace(/## History[^]*?since\.\n\n/, '') + '\n## Who decides\n\nThe board does.\n',
      );
    const read = await app.tools.readDoc({ path });
    expect(read.text).toContain(String(comment.summary.threadId));
    expect(read.text).not.toContain('is gone');
  });

  it('is decided together where text moves from one section to another', async () => {
    const app = await make({ [path]: TEXT });
    await app.open(path);
    const ids = await idsOf(app);
    const all = `[${ids[0]}..${ids[2]}]\n[${ids[10]}]\n[${ids[3]}..${ids[9]}]`;
    const { summary, text } = await app.tools.reshape({ path, draft: all, reason: 'Ask first.' });
    expect(summary).toMatchObject({ parts: 1 });
    expect(text).toContain('“Why evenings” and “Next”: text moves between them.');
    const id = /\((s_\w+)\)/.exec(text!)![1];
    await app.tools.takeBack({ path, suggestionId: id });
    await app.sync();
    expect(await app.read(path)).toBe(TEXT);
  });

  it('puts new sections where the draft has them, also beside one that changes', async () => {
    const text =
      '# A\n\nThe first words of all.\n\nThe second words move away.\n\n# B\n\nOld words here.\n';
    for (const mode of ['suggest', 'direct']) {
      const app = await make({ [path]: text });
      await app.open(path);
      const [a, a1, a2, b] = await idsOf(app);
      const draft = `[${a}..${a1}]\n[${b}]\n\nNothing like it was.\n\n# C\n\n[${a2}]\n\n# D\n\nThe end.\n`;
      await app.tools.reshape({ path, draft, reason: 'New order.', mode });
      if (mode === 'suggest') await app.tools.settle({ path, action: 'accept' });
      await expect
        .poll(() => app.read(path))
        .toBe(
          '# A\n\nThe first words of all.\n\n# B\n\nNothing like it was.\n\n# C\n\nThe second words move away.\n\n# D\n\nThe end.\n',
        );
    }
  });

  it('takes the place of the draft before it, and says what is wrong with one', async () => {
    const app = await make({ [path]: TEXT });
    await app.open(path);
    const ids = await idsOf(app);
    const reshape = (draft: string) => app.tools.reshape({ path, draft, reason: 'Shorter.' });
    await expect(reshape('[b00000000]')).rejects.toThrow('No block with id');
    await expect(reshape(`[${ids[0]}]\n[${ids[0]}]`)).rejects.toThrow('kept already');
    await expect(reshape(`[${ids[3]}..${ids[1]}]`)).rejects.toThrow('backwards');
    await expect(reshape(' ')).rejects.toThrow('empty');
    expect((await reshape(`[${ids[0]}..${ids.at(-1)!}]`)).summary).toMatchObject({
      changed: false,
    });
    await reshape(`[${ids[0]}..${ids[1]}]`);
    const { summary } = await reshape(`[${ids[0]}..${ids[8]}]`);
    expect(summary).toMatchObject({ parts: 1 });
    await app.tools.settle({ path, action: 'accept' });
    await expect.poll(() => app.read(path)).toBe(TEXT.replace(/\n## Next[^]*$/, ''));
  });
});
