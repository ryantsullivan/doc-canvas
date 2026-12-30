import { describe, expect, it } from 'vitest';
import { make, type App } from './app.js';

// W2: full-text search across every doc in the repo, as the canvas's search box and Claude's
// search_docs tool use it.

interface Hit {
  path: string;
  title: string;
  line: number;
  text: string;
}
const search = async (app: App, words: string) =>
  (await app.get<{ results: Hit[] }>(`search?q=${encodeURIComponent(words)}`)).results;

const FILES = {
  'docs/expenses.md':
    '# Expense approvals\n\nApprovals take four days.\n\nClaims are checked by hand.\n',
  'docs/travel.md': '---\ntitle: Travel policy\n---\n\nBook flights two weeks ahead.\n',
  'notes/ideas.md': '# Ideas\n\nAutomate the APPROVAL of small claims.\n',
  'docs/expenses.canvas/comments/c1.json': '{"text": "approvals in a comment file"}',
  'node_modules/pkg/README.md': 'approvals inside a dependency\n',
  '.hidden/secret.md': 'approvals in a hidden folder\n',
};

describe('search', () => {
  it('finds every line with all the words, in any order and any case', async () => {
    const app = await make(FILES);
    const hits = await search(app, 'CLAIMS by checked');
    expect(hits).toEqual([
      {
        path: 'docs/expenses.md',
        title: 'Expense approvals',
        line: 5,
        text: 'Claims are checked by hand.',
      },
    ]);
    // Claude gets every line. The box shows each doc once.
    const { text } = await app.tools.searchDocs({ query: 'approval' });
    expect(text!.match(/\S+\.md:\d+/g)!.sort()).toEqual([
      'docs/expenses.md:1',
      'docs/expenses.md:3',
      'notes/ideas.md:3',
    ]);
  });

  it('only searches docs: not side files, dependencies or hidden folders', async () => {
    const app = await make(FILES);
    const paths = new Set((await search(app, 'approvals')).map((h) => h.path));
    expect([...paths]).toEqual(['docs/expenses.md']);
  });

  it('matches a doc by its title or path when no single line has every word', async () => {
    const app = await make(FILES);
    // "expenses" is only in the path, "approvals" in the title (and on lines without "expenses").
    expect(await search(app, 'expenses approvals')).toEqual([
      { path: 'docs/expenses.md', title: 'Expense approvals', line: 1, text: 'Expense approvals' },
    ]);
    expect((await search(app, 'notes ideas')).map((h) => h.path)).toEqual(['notes/ideas.md']);
  });

  it('searches what is in the open doc, including edits not saved yet', async () => {
    const app = await make(FILES);
    const doc = await app.open('docs/travel.md');
    doc.type('ahead.', ' Trains are fine under four hours.');
    await doc.sync();
    const hits = await search(app, 'trains hours');
    expect(hits.map((h) => h.path)).toEqual(['docs/travel.md']);
    expect(hits[0]!.text).toContain('Trains are fine under four hours.');
  });

  it('finds the words of the file while a suggestion takes them out, and those it proposes', async () => {
    const app = await make({ 'a.md': '# Room\n\nIt holds forty people.\n' });
    await app.tools.proposeEdit({
      path: 'a.md',
      find: 'forty',
      replace: 'fifty',
      mode: 'suggest',
      reason: 'It was measured again.',
    });
    expect((await search(app, 'forty')).map((h) => h.text)).toEqual(['It holds forty people.']);
    expect((await search(app, 'fifty')).map((h) => h.text)).toEqual(['It holds fifty people.']);
  });

  it('returns nothing for an empty query and stops at the limit', async () => {
    const lines = Array.from({ length: 30 }, (_, i) => `Budget line ${i}.`).join('\n\n');
    const app = await make({ 'a.md': lines + '\n', 'b.md': lines + '\n' });
    expect(await search(app, '   ')).toEqual([]);
    const { summary } = await app.tools.searchDocs({ query: 'budget', limit: 10 });
    expect(summary.count).toBe(10);
    expect((await search(app, 'budget')).map((hit) => hit.path)).toEqual(['a.md', 'b.md']);
  });

  it('keeps long lines short in results', async () => {
    const app = await make({ 'long.md': `Needle ${'x'.repeat(500)}\n` });
    const [hit] = await search(app, 'needle');
    expect(hit!.text.length).toBe(200);
  });
});
