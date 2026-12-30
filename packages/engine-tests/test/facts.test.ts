import type { FactView } from '@doc-canvas/core';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { make, until } from './app.js';

const TEXT = '# Visits\n\nWe had 120 visits in May, and Dana asked for 20 more. Few came by bus.\n';
const CSV = 'Month,Visits\nApril,95\nMay,120\n';
const files = { 'docs/a.md': TEXT, 'data/visits.csv': CSV };
const facts = [
  { find: '120 visits in May', source: 'data/visits.csv:3' },
  { find: '20 more', source: 'the brief' },
  { find: 'Few came by bus' },
];

describe('the sources of facts', () => {
  it('are kept beside the document, and out of it', async () => {
    const app = await make(files);
    const { summary, text } = await app.tools.cite({ path: 'docs/a.md', facts });
    expect(summary).toMatchObject({ cited: 2, without: 1, refused: 0 });
    expect(text).toBe('Cited 2, and marked 1 as without a source.');
    await app.sync();
    expect(await app.read('docs/a.md')).toBe(TEXT);
    const kept = JSON.parse(await app.read('docs/a.canvas/facts.json')) as { facts: FactView[] };
    expect(kept.facts.map((fact) => [fact.quote, fact.source])).toEqual([
      ['120 visits in May', { at: 'data/visits.csv:3', words: 'May,120' }],
      ['20 more', { at: 'the brief' }],
      ['Few came by bus', undefined],
    ]);
  });

  it('are asked for where they are missing or do not say so', async () => {
    const app = await make(files);
    const cite = (...facts: object[]) => app.tools.cite({ path: 'docs/a.md', facts });
    await expect(cite({ find: 'May', source: 'data/none.csv:1' })).rejects.toThrow('no file');
    await expect(cite({ find: 'May', source: 'data/visits.csv' })).rejects.toThrow('Say where');
    await expect(cite({ find: 'May', source: 'data/visits.csv:9' })).rejects.toThrow('nothing on');
    const words = { find: 'May', source: 'data/visits.csv', words: 'June,7' };
    await expect(cite(words)).rejects.toThrow('does not say');
    await expect(cite({ find: 'June', source: 'the brief' })).rejects.toThrow('not in the doc');
    const { text } = await cite(
      { find: '120 visits', source: 'data/visits.csv:2' },
      { find: 'nowhere', source: 'the brief' },
    );
    expect(text).toContain('Cited 1.');
    expect(text).toContain('Not cited:\n- "nowhere"');
    expect(text).toContain('120 is not in what data/visits.csv:2 says');
  });

  it('are compared with all of a long line, of which only the start is kept', async () => {
    const line = `${'So many words. '.repeat(40)}In May it was 120.\n`;
    const app = await make({ ...files, 'notes.txt': line });
    const all = [{ find: '120 visits', source: 'notes.txt:1' }];
    const { text } = await app.tools.cite({ path: 'docs/a.md', facts: all });
    expect(text).toBe('Cited 1.');
  });

  it('are looked at again when a file changes, and the person decides', async () => {
    const app = await make(files);
    await app.tools.cite({ path: 'docs/a.md', facts });
    const page = await app.open('docs/a.md');
    const shown = () => (page.meta.get('facts') ?? []) as FactView[];
    const states = () => shown().map((fact) => fact.state);
    await until('the facts', () => shown().length === 3);
    expect(states()).toEqual(['holds', 'told', 'none']);

    await writeFile(join(app.root, 'data/visits.csv'), CSV.replace('120', '131'));
    await until('the change', () => states()[0] === 'changed');
    const { text } = await app.tools.readDoc({ path: 'docs/a.md' });
    expect(text).toContain('"120 visits in May" (data/visits.csv:3)');
    const { summary } = await app.tools.check({ path: 'docs/a.md' });
    const rules = (summary.findings as { rule: string }[]).map((finding) => finding.rule);
    expect(rules).toEqual(['changed-source', 'no-source']);

    const decide = (index: number, action: string, source?: string) =>
      app.post('fact', { doc: 'docs/a.md', id: shown()[index]!.id, action, source });
    expect((await decide(0, 'keep')).status).toBe(200);
    await until('the fact to hold', () => states()[0] === 'holds');
    expect(shown()[0]!.source!.words).toBe('May,131');
    expect((await decide(2, 'source', 'data/none.csv:3')).status).toBe(400);
    expect((await decide(2, 'source', 'https://site.example/bus')).status).toBe(200);
    await until('the source', () => states()[2] === 'told');
    expect((await decide(1, 'remove')).status).toBe(200);
    await until('one to go', () => shown().length === 2);

    await rm(join(app.root, 'data/visits.csv'));
    await until('the missing file', () => states()[0] === 'changed');
  });

  it('stay while a suggestion is open in their words, and are cited anew in place', async () => {
    const app = await make(files);
    const cite = (fact: object) => app.tools.cite({ path: 'docs/a.md', facts: [fact] });
    await cite(facts[0]!);
    const edit = { path: 'docs/a.md', find: '120 visits', replace: '130 visits', reason: 'New' };
    await app.tools.proposeEdit({ ...edit, mode: 'suggest' });
    await cite(facts[1]!);
    const quotes = async () => {
      const kept = JSON.parse(await app.read('docs/a.canvas/facts.json')) as { facts: FactView[] };
      return kept.facts.map((fact) => fact.quote);
    };
    expect(await quotes()).toEqual(['120 visits in May', '20 more']);
    await app.tools.settle({ path: 'docs/a.md', action: 'reject' });
    // The words before it are others now.
    const before = { path: 'docs/a.md', find: 'We had', replace: 'There were', reason: 'New' };
    await app.tools.proposeEdit({ ...before, mode: 'direct' });
    await cite(facts[0]!);
    expect(await quotes()).toEqual(['120 visits in May', '20 more']);
  });

  it('hold again for a file without a line when the person says so', async () => {
    const app = await make({ ...files, 'notes.md': 'The budget is 120 visits in May.\n' });
    const source = { find: '120 visits in May', source: 'notes.md', words: 'budget is 120' };
    await app.tools.cite({ path: 'docs/a.md', facts: [source] });
    const page = await app.open('docs/a.md');
    const fact = () => ((page.meta.get('facts') ?? []) as FactView[])[0];
    await until('the fact', () => fact()?.state === 'holds');
    await writeFile(join(app.root, 'notes.md'), 'The budget is 1200 visits in May.\n');
    await until('the change', () => fact()?.state === 'changed');
    const kept = await app.post('fact', { doc: 'docs/a.md', id: fact()!.id, action: 'keep' });
    expect(kept.status).toBe(200);
    await until('the fact to hold', () => fact()?.state === 'holds');
  });

  it('go with words that change', async () => {
    const app = await make(files);
    await app.tools.cite({ path: 'docs/a.md', facts });
    const edit = {
      path: 'docs/a.md',
      find: '120 visits',
      replace: '130 visits',
      reason: 'New',
      mode: 'direct',
    };
    await app.tools.proposeEdit(edit);
    const { summary } = await app.tools.check({ path: 'docs/a.md' });
    expect(summary).toMatchObject({ warnings: 0, notes: 1 });
    await app.tools.cite({ path: 'docs/a.md', facts: [{ find: 'Visits' }] });
    const kept = JSON.parse(await app.read('docs/a.canvas/facts.json')) as { facts: FactView[] };
    expect(kept.facts.map((fact) => fact.quote)).toEqual(['Visits', '20 more', 'Few came by bus']);
  });
});
