import { describe, expect, it } from 'vitest';
import { listSuggestions, suggestReplace } from '@doc-canvas/core';
import { make } from './app.js';

// Changes of whole paragraphs and sections, which keep the comments on them.

const TEXT =
  '# Plan\n\n## Why\n\nClaims take four days.\n\nPeople wait for their money.\n\n### Cost\n\nIt costs a lot.\n\n## How\n\nWe use a form.\n';

async function start(text = TEXT) {
  const app = await make({ 'a.md': text });
  const doc = await app.open('a.md');
  const id = (words: string) => {
    let bid = '';
    doc.pm().descendants((node) => {
      if (node.attrs.bid && node.textContent.includes(words)) bid = String(node.attrs.bid);
    });
    return bid;
  };
  /** Each piece of text with a comment, and whether it is only there still, or proposed. */
  const commented = () => {
    const found: string[] = [];
    doc.pm().descendants((node) => {
      const names = node.marks.map((mark) => mark.type.name);
      if (!names.includes('comment')) return;
      const sign = names.includes('suggestionDelete') ? '-' : '';
      found.push(`${names.includes('suggestionInsert') ? '+' : sign}${node.text}`);
    });
    return found;
  };
  const open = () => listSuggestions(doc.pm());
  const accept = () => app.tools.settle({ path: 'a.md', action: 'accept' });
  return { app, doc, id, commented, open, accept };
}
const note = (find: string) => ({ path: 'a.md', find, body: 'Why?' });

describe('joining and splitting paragraphs', () => {
  it('joins two as one suggestion, with the comments of both', async () => {
    const { app, id, commented, open, accept } = await start();
    await app.tools.comment(note('four days'));
    await app.tools.comment(note('for their money'));
    const blockId = [id('four days'), id('People wait')];
    const replace = 'Claims take four days. People wait for their money.';
    await app.tools.proposeEdit({ path: 'a.md', blockId, replace, reason: 'One point' });
    expect(open()).toMatchObject([
      { deleted: 'Claims take four days.', inserted: 'Claims take four days. ' },
    ]);
    expect(commented()).toEqual(['-four days', '+four days', 'for their money']);
    expect(await app.read('a.md')).toBe(TEXT);
    await accept();
    expect(await app.markdown('a.md')).toContain(`## Why\n\n${replace}\n\n### Cost`);
    expect(commented()).toEqual(['four days', 'for their money']);
  });

  it('splits one directly, with the comment on the words that move', async () => {
    const { app, id, commented } = await start('# T\n\nOne is here. Two is there.\n');
    await app.tools.comment(note('Two is'));
    await app.tools.proposeEdit({
      path: 'a.md',
      blockId: id('One is'),
      replace: 'One is here.\n\nTwo is there.',
      reason: 'r',
      mode: 'direct',
    });
    expect(await app.markdown('a.md')).toBe('# T\n\nOne is here.\n\nTwo is there.\n');
    expect(commented()).toEqual(['Two is']);
  });

  it('changes only the words of a paragraph that gets another one beside it', async () => {
    const { app, open } = await start();
    await app.tools.writeSection({
      path: 'a.md',
      heading: 'How',
      markdown: 'First, a pilot.\n\nWe use a short form.\n\nThen everyone.',
      reason: 'r',
    });
    expect(open()).toMatchObject([
      { deleted: '', inserted: 'First, a pilot. … short  … Then everyone.' },
    ]);
  });
});

describe('moving', () => {
  const MOVED =
    '# Plan\n\n## How\n\nWe use a form.\n\n## Why\n\nClaims take four days.\n\nPeople wait for their money.\n\n### Cost\n\nIt costs a lot.\n';

  it('suggests to move a section, with its smaller sections and comments', async () => {
    const { app, id, commented, open, accept } = await start();
    await app.tools.comment(note('costs'));
    const move = { path: 'a.md', blockId: id('Why'), after: id('How'), reason: 'How first' };
    await app.tools.moveBlocks(move);
    expect(open()).toHaveLength(1);
    expect(await app.markdown('a.md')).toBe(TEXT);
    expect(await app.markdown('a.md', 'accepted')).toBe(MOVED);
    expect(commented()).toEqual(['-costs', '+costs']);
    await accept();
    expect(await app.markdown('a.md')).toBe(MOVED);
    expect(commented()).toEqual(['costs']);
  });

  it('moves one directly, which one step takes back', async () => {
    const { app, id, commented } = await start();
    await app.tools.comment(note('costs'));
    const cost = id('It costs');
    const move = { path: 'a.md', blockId: id('Why'), after: 'end', mode: 'direct' };
    await app.tools.moveBlocks(move);
    expect(await app.markdown('a.md')).toBe(MOVED);
    expect(commented()).toEqual(['costs']);
    expect(id('It costs')).toBe(cost);
    expect((await app.tools.takeBack({ path: 'a.md' })).text).toMatch(/last change/);
    expect(await app.markdown('a.md')).toBe(TEXT);
    expect(commented()).toEqual(['costs']);
  });

  it('puts an item elsewhere in its list, and says where blocks cannot go', async () => {
    const { app, id } = await start('# T\n\n- One\n- Two\n- Three\n');
    const item = (word: string) => {
      let bid = '';
      return app.open('a.md').then((doc) => {
        doc.pm().descendants((node) => {
          if (node.type.name === 'listItem' && node.textContent === word)
            bid = String(node.attrs.bid);
        });
        return bid;
      });
    };
    const change = { path: 'a.md', mode: 'direct' };
    await app.tools.moveBlocks({
      ...change,
      blockId: await item('Three'),
      after: await item('One'),
    });
    expect(await app.markdown('a.md')).toBe('# T\n\n- One\n- Three\n- Two\n');
    const wrong = { ...change, blockId: await item('One'), after: id('T') };
    await expect(app.tools.moveBlocks(wrong)).rejects.toThrow(/cannot go there/);
    const same = { ...change, blockId: await item('Three'), after: await item('One') };
    await expect(app.tools.moveBlocks(same)).rejects.toThrow(/there already/);
  });
});

describe('taking back', () => {
  it('withdraws a suggestion of its own, and none of someone else', async () => {
    const { app, doc, open } = await start();
    const edit = (find: string, replace: string) =>
      app.tools.proposeEdit({ path: 'a.md', find, replace, reason: 'r' });
    await edit('four', 'five');
    await edit('a lot', 'little');
    const [first] = open();
    await app.tools.takeBack({ path: 'a.md', suggestionId: first!.id });
    expect(open()).toMatchObject([{ inserted: 'little' }]);
    await expect(app.tools.takeBack({ path: 'a.md', suggestionId: 's_x' })).rejects.toThrow(
      /No open suggestion/,
    );
    const [from, to] = doc.find('form');
    const author = { kind: 'person' as const, name: 'Ana' };
    const by = { id: 's_ana', author, reason: '', createdAt: '2026-01-01T00:00:00.000Z' };
    doc.edit((tr) => suggestReplace(tr, from, to, 'chat', by));

    await expect(app.tools.takeBack({ path: 'a.md', suggestionId: 's_ana' })).rejects.toThrow(
      /not yours/,
    );
  });

  it('says when there is nothing of its own', async () => {
    const { app } = await start();
    expect((await app.tools.takeBack({ path: 'a.md' })).text).toMatch(/no change of yours/);
  });
});
