import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { binary, make, until, type App } from './app.js';

const DOC = '# Plan\n\nIntro.\n\n## Costs\n\n## Risks\n\n## Dates\n\nIn May.\n';
const path = 'plan.md';

/** A subagent: the hook of the plugin adds its id to what it calls. */
const as = (app: App, id: string) => (name: string, args: Record<string, unknown>) =>
  app.call(name, { path, ...args, _writer: id });

/** What the hook of the plugin does. */
const hook = (app: App, event: string, input: object) =>
  execFileSync(binary, ['hook', event], {
    cwd: app.root,
    env: { ...process.env, CLAUDE_PROJECT_DIR: app.root },
    input: JSON.stringify(input),
    encoding: 'utf8',
  });

type Shown = { user: { name: string; kind: string }; status?: string; cursor?: unknown };
/** The Claudes that a page shows. */
const shown = async (app: App) =>
  [...(await app.open(path)).awareness.getStates().values()]
    .map((state) => state as Shown)
    .filter((state) => state.user?.kind === 'claude' && state.cursor);

it('lets several Claudes write at once, each in its own section', async () => {
  const app = await make({ [path]: DOC });
  await app.open(path);
  const [ana, ben] = [as(app, 'ana'), as(app, 'ben')];
  const text = (what: string) => [1, 2, 3, 4].map((n) => `${what} ${n}.`).join('\n\n');
  const began = Date.now();
  await Promise.all([
    ana('write_section', { heading: 'Costs', markdown: text('Cost') }),
    ben('write_section', { heading: 'Risks', markdown: text('Risk') }),
  ]);
  const took = Date.now() - began;
  const both = DOC.replace('Costs\n', `Costs\n\n${text('Cost')}\n`).replace(
    'Risks\n',
    `Risks\n\n${text('Risk')}\n`,
  );
  expect(await app.markdown(path)).toBe(both);
  // Each takes back its own, and all of it.
  expect((await ana('take_back', {})).summary).toMatchObject({ left: 0 });
  expect(await app.markdown(path)).toBe(both.replace(`${text('Cost')}\n\n`, ''));
  expect((await ana('take_back', {})).text).toContain('There is no change of yours');
  // Four blocks one after another take half a second, so eight would take longer.
  expect(took).toBeLessThan(2 * 3 * 160 + 400);
});

it('refuses a change in the section of another one, and keeps it whole', async () => {
  const app = await make({ [path]: DOC });
  const [ana, ben] = [as(app, 'ana'), as(app, 'ben')];
  await ana('write_section', { heading: 'Costs', markdown: 'Ten a day.\n\n### Rent\n\nFive.' });
  const before = await app.markdown(path, 'accepted');
  const taken = 'Claude 2 is writing in "Costs", so nothing was changed.';
  await expect(ben('propose_edit', { find: 'Ten', replace: '12', reason: 'New' })).rejects.toThrow(
    taken,
  );
  await expect(ben('propose_edit', { find: 'Five', replace: '6', reason: 'New' })).rejects.toThrow(
    '"Rent"',
  );
  await expect(ben('write_section', { heading: 'Costs', markdown: 'No.' })).rejects.toThrow(taken);
  expect(await app.markdown(path, 'accepted')).toBe(before);
  // Its own section, a new one after that of the other, and a comment are fine.
  await ben('propose_edit', { find: 'May', replace: 'June', reason: 'Later' });
  await ben('comment', { find: 'Ten a day', body: 'Per person?' });
  await ben('write_section', { heading: 'People', markdown: 'Two.', after: undefined });
  // The one that the person talks with writes where it wants.
  await app.tools.proposeEdit({ path, find: 'Ten', replace: '11', reason: 'Checked' });
  expect(await app.markdown(path, 'accepted')).toContain('11 a day.');
});

it('keeps the words of others where they are, whatever a tool does', async () => {
  const app = await make({ [path]: DOC });
  const [ana, ben] = [as(app, 'ana'), as(app, 'ben')];
  await ana('write_section', { heading: 'Costs', markdown: 'One.\n\nTwo.' });
  const doc = await app.open(path);
  const id = (text: string) => {
    let found = '';
    doc.pm().forEach((node) => {
      if (node.textContent === text) found = node.attrs.bid as string;
    });
    return found;
  };
  const taken = 'Claude 2 is writing in "Costs"';
  const after = id('Dates');
  await expect(
    ben('move_blocks', { blockId: id('Two.'), after, reason: 'There', mode: 'direct' }),
  ).rejects.toThrow(taken);
  await expect(
    ben('write_section', { heading: 'New', markdown: 'No.', after: id('One.') }),
  ).rejects.toThrow(taken);
  const draft = `[${id('Plan')}]\n\nShort.`;
  await expect(ben('reshape', { draft, reason: 'Shorter' })).rejects.toThrow('Other Claudes');

  // One who was refused before it wrote is on no page yet, with no place that a page cannot read.
  const cursors = [...doc.awareness.getStates().values()].map((state) => state.cursor);
  for (const cursor of cursors) if (cursor) expect(cursor).toMatchObject({ head: {}, anchor: {} });

  // A suggestion of another one stays, and so do words that another one wrote in one's own.
  const main = await app.tools.proposeEdit({ path, find: 'May', replace: 'June', reason: 'Later' });
  await expect(
    ben('take_back', { suggestionId: main.summary.suggestionId as string }),
  ).rejects.toThrow('of another Claude');
  await app.tools.setClaudeMode({ path, mode: 'direct' });
  await app.tools.proposeEdit({ path, find: 'Two', replace: 'Three', reason: 'Checked' });
  await expect(ana('take_back', {})).rejects.toThrow('Another Claude has changed your words');
  expect(await app.markdown(path)).toContain('Three.');
  // The pages know by this id that a change is Claude's.
  const engines = [...doc.awareness.getStates().values()].filter((s) => s.user?.name === 'AI');
  expect(engines).toHaveLength(1);
});

it('lets a new section go below a blank last line', async () => {
  const app = await make({ [path]: DOC });
  const [ana, ben] = [as(app, 'ana'), as(app, 'ben')];
  await ana('propose_edit', { find: 'May', replace: 'June', reason: 'Later' });
  const doc = await app.open(path);
  doc.edit((tr) => tr.insert(tr.doc.content.size, tr.doc.type.schema.nodes.paragraph!.create()));
  await app.leave();
  await ben('write_section', { heading: 'People', markdown: 'Two.' });
  expect(await app.markdown(path, 'accepted')).toContain('## People\n\nTwo.');
});

it('frees a section when its writer ends, and takes it off the page', async () => {
  const app = await make({ [path]: DOC });
  const [ana, ben] = [as(app, 'ana'), as(app, 'ben')];
  await app.open(path);
  await ana('write_section', { heading: 'Costs', markdown: 'Ten.' });
  await ben('write_section', { heading: 'Risks', markdown: 'Rain.' });
  const names = async () => (await shown(app)).map((state) => state.user.name).sort();
  await until('both to be shown', async () => (await names()).join() === 'AI 2,AI 3');

  hook(app, 'writer-end', { agent_id: 'ana' });
  await until('one to go', async () => (await names()).join() === 'AI 3');
  // What it wrote is now for the one that the person talks with to take back, and what the other one does is not.
  await app.tools.takeBack({ path });
  expect(await app.markdown(path, 'accepted')).toBe(DOC.replace('Risks\n', 'Risks\n\nRain.\n'));
  expect((await app.tools.takeBack({ path })).text).toContain('There is no change of yours');

  await ben('write_section', { heading: 'Costs', markdown: 'Twelve.' });
  expect(await app.markdown(path, 'accepted')).toContain('Twelve.');
});

it('marks only the calls of subagents, and leaves the permission to the person', async () => {
  const app = await make({ [path]: DOC });
  const input = { path, heading: 'Costs', markdown: 'Ten.' };
  expect(hook(app, 'writer', { tool_input: input })).toBe('');
  expect(hook(app, 'writer', { agent_type: 'lead', tool_input: input })).toBe('');
  expect(JSON.parse(hook(app, 'writer', { agent_id: 'ana', tool_input: input }))).toEqual({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      updatedInput: { ...input, _writer: 'ana' },
    },
  });
  // A file is taken away only when it is one of these.
  await app.write('.doc-canvas/keep', '');
  hook(app, 'writer-end', { agent_id: '../keep' });
  expect(app.has('.doc-canvas/keep')).toBe(true);
});
