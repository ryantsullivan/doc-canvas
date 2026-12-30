import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { listSuggestions, settleAll, suggestReplace, type CommentThread } from '@doc-canvas/core';
import { make, ToolError, until, type Doc } from './app.js';

const PRD =
  '# Expenses\n\nApprovals take four days because every claim is checked by hand.\n\n## Goals\n\nCut approval time to one day.\n';

/** A template of the team, which comes before the one of the plugin. */
const TEMPLATE = {
  '.doc-canvas-templates/prd.md': '---\ntitle: PRD\n---\n\n# {{title}}\n\n## Problem\n\n## Goals\n',
};

describe('reading', () => {
  it('opens a doc from a template and returns its link', async () => {
    const app = await make(TEMPLATE);
    const { tools } = app;
    const r = await tools.openDoc({ path: 'docs/expense-approvals', template: 'prd' });
    expect(r.summary).toMatchObject({
      path: 'docs/expense-approvals.md',
      created: true,
      template: 'prd',
    });
    expect(String(r.summary.url)).toContain('docs/expense-approvals.md');
    expect(await app.read('docs/expense-approvals.md')).toContain('# Expense approvals');
  });

  it('refuses an unknown template instead of creating a blank doc', async () => {
    const app = await make();
    const { tools } = app;
    await expect(tools.openDoc({ path: 'a.md', template: 'nope' })).rejects.toThrow(
      /No template named nope/,
    );
  });

  it('names diagrams and charts in the outline, and counts in words that agree', async () => {
    const app = await make();
    const { tools } = app;
    await app.write(
      'a.md',
      [
        '# A',
        '',
        'One.',
        '',
        ':::diagram{id=launch-flow}',
        '![Launch flow](a.canvas/diagrams/launch-flow.svg)',
        ':::',
        '',
        ':::chart{type=bar x=m y=n title=Signups}',
        '```csv',
        'm,n',
        'Jan,1',
        'Feb,2',
        '```',
        ':::',
        '',
      ].join('\n'),
    );
    const read = await tools.readDoc({ path: 'a.md' });
    const outline = read.text!;
    expect(outline).toMatch(/\] diagram: id launch-flow, "Launch flow"$/m);
    expect(outline).toMatch(/\] chart: "Signups", bar, 2 rows$/m);
    expect(outline).toMatch(/\] paragraph, 1 word: One\.$/m);
    expect(read.summary.words).toBe(2);
  });

  it('lists a long doc in runs of ids, every block reachable, and reads a run', async () => {
    const app = await make();
    const { tools } = app;
    const parts: string[] = [];
    // Text before the first heading, and one long section.
    for (let i = 0; i < 60; i++) parts.push(`Intro ${i}.`, '');
    parts.push('## Body', '');
    for (let i = 0; i < 300; i++) parts.push(`Paragraph ${i} of the plan.`, '');
    await app.write('big.md', parts.join('\n'));
    const outline = (await tools.readDoc({ path: 'big.md' })).text!;
    expect(outline.split('\n').length).toBeLessThan(30);
    const runs = [...outline.matchAll(/\[(\w+)\.\.(\w+)\] (\d+) blocks/g)];
    expect(runs.reduce((n, r) => n + Number(r[3]), 0)).toBe(360);
    expect(outline).toMatch(/^## Body \[\w+\]$/m);
    // Intro runs of 25, 25 and 10, then the body's runs: the eleventh holds paragraphs 250 to 274.
    const run = runs[13]!;
    const text = (await tools.readDoc({ path: 'big.md', range: [`${run[1]}..${run[2]}`] })).text!;
    expect(text).toContain('Paragraph 250 of the plan.');
    expect(text).not.toContain('Paragraph 249 of the plan.');
    expect(text).not.toContain('Paragraph 275 of the plan.');
    // A heading id still reads just the heading.
    const body = /^## Body \[(\w+)\]$/m.exec(outline)![1]!;
    const heading = (await tools.readDoc({ path: 'big.md', range: [body] })).text!;
    expect(heading).not.toContain('Paragraph 0 of the plan.');
    // Spans are capped.
    await expect(
      tools.readDoc({ path: 'big.md', range: [`${runs[0]![1]}..${runs[runs.length - 1]![2]}`] }),
    ).rejects.toThrow(/at most 200/);
  });

  it('outlines the file as it is on disk, and says when a comment lost its text', async () => {
    const app = await make({ 'n.md': '# Notes\n\nAlpha line.\n\nBeta line.\n' });
    const { tools } = app;
    await tools.proposeEdit({ path: 'n.md', find: 'Alpha', replace: 'First', reason: 'clearer' });
    await tools.comment({ path: 'n.md', find: 'Beta line', body: 'Is this needed?' });
    const read = await tools.readDoc({ path: 'n.md' });
    let outline = read.text!;
    expect(outline).toMatch(/paragraph, 2 words: Alpha line\.$/m);
    expect(read.summary.words).toBe(5);
    expect(outline).not.toContain('has changed or is gone');
    const beta = /\[(\w+)\] paragraph, 2 words: Beta line\.$/m.exec(outline)![1]!;
    await tools.proposeEdit({
      path: 'n.md',
      blockId: beta,
      replace: '',
      reason: 'x',
      mode: 'direct',
    });
    outline = (await tools.readDoc({ path: 'n.md' })).text!;
    expect(outline).toMatch(/on "Beta line" \(that text has changed or is gone\)/);
  });

  it('lists a proposed block in the outline, and keeps a comment on code that is still there', async () => {
    const app = await make({ 'n.md': '# Notes\n\nText.\n\n```js\nconst x = 1;\n```\n' });
    const { tools } = app;
    await tools.comment({ path: 'n.md', find: 'const x = 1', body: 'Why one?' });
    const added = await tools.addBlock({
      path: 'n.md',
      kind: 'markdown',
      markdown: 'A new paragraph.',
      reason: 'more',
      mode: 'suggest',
    });
    const id = (added.summary.blockIds as string[])[0]!;
    const out = (await tools.readDoc({ path: 'n.md' })).text!;
    expect(out).toContain(`[${id}] proposed paragraph, 3 words: A new paragraph.`);
    expect(out).toMatch(new RegExp(`by Claude in ${id}`));
    expect(out).not.toContain('has changed or is gone');
    // A proposed rule is a proposal too, not an empty paragraph.
    const rule = await tools.addBlock({
      path: 'n.md',
      kind: 'markdown',
      markdown: '---',
      reason: 'split',
      mode: 'suggest',
    });
    const ruleId = (rule.summary.blockIds as string[])[0]!;
    const again = (await tools.readDoc({ path: 'n.md' })).text!;
    expect(again).toContain(`[${ruleId}] proposed horizontalRule`);
    // A proposed table with an empty cell is still a proposal.
    const table = await tools.addBlock({
      path: 'n.md',
      kind: 'table',
      markdown: '| A | |\n|---|---|\n| x | |',
      reason: 'data',
      mode: 'suggest',
    });
    const tableId = (table.summary.blockIds as string[])[0]!;
    expect((await tools.readDoc({ path: 'n.md' })).text!).toContain(`[${tableId}] proposed table`);
    // Deleting the code block takes its comment's text with it.
    const code = /\[(\w+)\] codeBlock/.exec(again)![1]!;
    await tools.proposeEdit({
      path: 'n.md',
      blockId: code,
      replace: '',
      reason: 'x',
      mode: 'direct',
    });
    expect((await tools.readDoc({ path: 'n.md' })).text!).toMatch(
      /on "const x = 1" \(that text has changed or is gone\)/,
    );
  });

  it('refuses add_block markdown that is not the kind asked for', async () => {
    const app = await make({ 'a.md': '# A\n\nText.\n' });
    const { tools } = app;
    await expect(
      tools.addBlock({ path: 'a.md', kind: 'table', markdown: 'not a table' }),
    ).rejects.toThrow(/does not read as a table; it gives paragraph\. A table is/);
    const ok = await tools.addBlock({
      path: 'a.md',
      kind: 'table',
      markdown: '| a | b |\n|---|---|\n| 1 | 2 |',
    });
    expect(ok.text).toMatch(/table/);
    await tools.addBlock({ path: 'a.md', kind: 'markdown', markdown: 'Any paragraph.' });
  });

  it('gives an outline with block ids, then blocks by id', async () => {
    const app = await make({ 'prd.md': PRD });
    const { tools } = app;
    const outline = await tools.readDoc({ path: 'prd.md' });
    expect(outline.text).toMatch(/^# Expenses \[\w+\]$/m);
    expect(outline.text).toMatch(/^## Goals \[\w+\]$/m);
    const goalsPara = /\[(\w+)\] paragraph, 6 words: Cut approval time/.exec(outline.text!)![1]!;
    const part = await tools.readDoc({ path: 'prd.md', range: [goalsPara] });
    expect(part.text).toContain(`<!-- bid:${goalsPara} -->\nCut approval time to one day.`);
    expect(part.text).not.toContain('four days');
    const all = await tools.readDoc({ path: 'prd.md', range: 'all' });
    expect(all.text).toContain('because every claim is checked by hand.');
    expect(all.summary).toMatchObject({ words: 19, openSuggestions: 0 });
  });

  it('refuses a doc that does not exist rather than creating it', async () => {
    const app = await make();
    const { tools } = app;
    await expect(tools.readDoc({ path: 'missing.md' })).rejects.toThrow(/no doc at missing.md/);
  });

  it('lists and searches docs', async () => {
    const app = await make({ 'prd.md': PRD, 'notes/other.md': '# Other\n\nNothing here.\n' });
    const { tools } = app;
    expect((await tools.listDocs()).text).toContain('prd.md · "Expenses"');
    const hits = await tools.searchDocs({ query: 'approval day' });
    expect(hits.text).toContain('prd.md:7');
  });
});

describe('editing', () => {
  it('suggests the smallest word-level change, with the reason, once the doc has content', async () => {
    const app = await make({ 'prd.md': PRD });
    const { tools } = app;
    const r = await tools.proposeEdit({
      path: 'prd.md',
      find: 'Approvals take four days',
      replace: 'Approvals take five days',
      reason: 'The audit says five',
    });
    expect(r.summary).toMatchObject({ mode: 'suggest', changes: 1 });
    const doc = await app.open('prd.md');
    const [s] = listSuggestions(doc.pm());
    expect(s).toMatchObject({ deleted: 'four', inserted: 'five', reason: 'The audit says five' });
    expect(await app.markdown('prd.md')).toBe(PRD);
    expect(await app.markdown('prd.md', 'accepted')).toContain('Approvals take five days');
    await doc.flush();
    const files = await readdir(join(app.root, 'prd.canvas/suggestions'));
    expect(files).toEqual([`${String(r.summary.suggestionId)}.json`]);
  });

  it('matches a quote copied from the Markdown, with its syntax', async () => {
    const app = await make({ 'a.md': '# T\n\nThis is **very** important.\n' });
    const { tools } = app;
    await tools.proposeEdit({
      path: 'a.md',
      find: 'is **very** important',
      replace: 'is **very** urgent',
      reason: 'r',
    });
    expect(await app.markdown('a.md', 'accepted')).toBe('# T\n\nThis is **very** urgent.\n');
  });

  it('keeps marks on the words it does not change', async () => {
    const app = await make({
      'a.md': '# T\n\nShip the *new* flow in [March](https://x.y).\n',
    });
    const { tools } = app;
    await tools.proposeEdit({
      path: 'a.md',
      find: 'Ship the new flow in March',
      replace: 'Ship the *new* flow in [April](https://x.y)',
      reason: 'Moved',
    });
    expect(await app.markdown('a.md', 'accepted')).toBe(
      '# T\n\nShip the *new* flow in [April](https://x.y).\n',
    );
    const [s] = listSuggestions((await app.open('a.md')).pm());
    expect(s).toMatchObject({ deleted: 'March', inserted: 'April' });
  });

  it('keeps spaces at the edges of a replacement', async () => {
    const app = await make({ 'a.md': '# T\n\nOne two three.\n' });
    const { tools } = app;
    await tools.proposeEdit({
      path: 'a.md',
      find: 'two ',
      replace: 'and a half ',
      reason: 'r',
      mode: 'suggest',
    });
    expect(await app.markdown('a.md', 'accepted')).toBe('# T\n\nOne and a half three.\n');
  });

  it('takes the vowel signs of a script as parts of a word', async () => {
    const app = await make({ 'a.md': '# T\n\nनमस्ते दुनिया\n' });
    await app.tools.proposeEdit({
      path: 'a.md',
      find: 'नमस्ते दुनिया',
      replace: 'नमस्कार दुनिया',
      reason: 'r',
      mode: 'suggest',
    });
    const doc = await app.open('a.md');
    expect(listSuggestions(doc.pm())).toMatchObject([{ deleted: 'नमस्ते', inserted: 'नमस्कार' }]);
  });

  it('asks for a longer quote when it is not unique, and says when it is missing', async () => {
    const app = await make({ 'a.md': '# T\n\nThe cat. The cat.\n' });
    const { tools } = app;
    await expect(
      tools.proposeEdit({ path: 'a.md', find: 'The cat', replace: 'A dog', reason: 'r' }),
    ).rejects.toThrow(/appears 2 times/);
    await expect(
      tools.proposeEdit({ path: 'a.md', find: 'The dog', replace: 'x', reason: 'r' }),
    ).rejects.toThrow(ToolError);
  });

  describe('on text with an open suggestion', () => {
    const start = async () => {
      const app = await make({ 'prd.md': PRD });
      const edit = (args: object) =>
        app.tools.proposeEdit({ path: 'prd.md', reason: 'r', mode: 'suggest', ...args });
      const doc = await app.open('prd.md');
      const block = (words: string) => {
        let bid = '';
        doc.pm().forEach((b) => {
          if (b.textContent.includes(words)) bid = String(b.attrs.bid);
        });
        return bid;
      };
      return { app, edit, doc, block, open: () => listSuggestions(doc.pm()) };
    };

    it('takes the place of one of its own, with the same id', async () => {
      const { app, edit, doc, block, open } = await start();
      await edit({ find: 'four days', replace: 'five days' });
      const { id } = open()[0]!;
      const r = await edit({ find: 'take four days', replace: 'need a week', reason: 'Shorter' });
      expect(r.summary).toMatchObject({ suggestionId: id });
      expect(r.text).toMatch(/Revised your open suggestion/);
      expect(open()).toMatchObject([{ id, reason: 'Shorter', deleted: 'take four days' }]);
      expect(open()[0]!.inserted).toBe('need a week');
      await edit({ blockId: block('need a week'), replace: 'Approvals need a day.' });
      expect(open().map((s) => s.id)).toEqual([id]);
      await app.tools.settle({ path: 'prd.md', action: 'accept' });
      await doc.flush();
      expect(await app.read('prd.md')).toContain('Approvals need a day.');
      expect(await app.read('prd.md')).not.toContain('week');
    });

    it('undoes the new version, and then the first one', async () => {
      const { edit, doc, open } = await start();
      const before = doc.pm().textContent;
      await edit({ find: 'four days', replace: 'five days' });
      await edit({ find: 'four days', replace: 'a week', reason: 'Rounder' });
      expect(open()[0]!.inserted).toBe('a week');
      await doc.undoClaude();
      expect(open()[0]!.inserted).toBe('five');
      const { id } = open()[0]!;
      expect(doc.suggestions.get(id)).toMatchObject({ id, reason: 'r' });
      await doc.undoClaude();
      expect(open()).toEqual([]);
      expect(doc.pm().textContent).toBe(before);
    });

    it('rewrites a block that is only proposed, and takes one back', async () => {
      const { app, edit, doc, block, open } = await start();
      await app.tools.addBlock({
        path: 'prd.md',
        kind: 'markdown',
        markdown: 'A first try.',
        mode: 'suggest',
      });
      const { id } = open()[0]!;
      const bid = block('A first try.');
      await edit({ blockId: bid, replace: 'A better one.' });
      expect(open()).toMatchObject([{ id, inserted: 'A better one.', deleted: '' }]);
      expect(block('A better one.')).toBe(bid);
      const text = doc.pm().textContent;
      await edit({ find: 'four days', replace: 'five days' });
      const r = await edit({ find: 'four days', replace: 'four days' });
      expect(r.text).toMatch(/Took back/);
      expect(doc.pm().textContent).toBe(text);
    });

    it('changes some words of its own suggestion, and leaves the rest of it', async () => {
      const { app, edit, doc, block, open } = await start();
      const accepted = () => app.markdown('prd.md', 'accepted');
      const markdown = 'A first try, by Ann.\n\n- One day\n- Two days\n\n```\none()\n```';
      await app.tools.addBlock({
        path: 'prd.md',
        kind: 'markdown',
        markdown,
        mode: 'suggest',
        reason: 'Whole',
      });
      const { id } = open()[0]!;
      const bid = block('A first try');
      const r = await edit({ find: 'Ann', replace: '**Bo**', reason: 'Name' });
      expect(r.summary).toMatchObject({ suggestionId: id, blockId: bid });
      await edit({ find: 'one()', replace: 'two()' });
      await edit({ find: 'Two days', replace: '' });
      expect(await accepted()).toContain('A first try, by **Bo**.\n\n- One day\n\n```\ntwo()\n```');
      expect(open()).toMatchObject([{ id, reason: 'Whole' }]);
      await edit({ blockId: bid, replace: 'A second try.' });
      expect(await accepted()).toContain('A second try.\n\n- One day\n\n```\ntwo()\n```');
      expect(open()).toMatchObject([{ id, reason: 'Whole' }]);
      expect(await app.markdown('prd.md')).toBe(PRD);
      await doc.undoClaude();
      expect(await accepted()).toContain('A first try, by **Bo**.');
      expect(open()).toHaveLength(1);
    });

    it('finds words that are partly its own suggestion and partly the text', async () => {
      const { app, edit, open } = await start();
      await edit({ find: 'four days', replace: 'five days', reason: 'First' });
      const { id } = open()[0]!;
      await edit({ find: 'take five days because', replace: 'need five days, as' });
      expect(await app.markdown('prd.md', 'accepted')).toContain(
        'Approvals need five days, as every claim',
      );
      expect(open().map((s) => s.id)).toEqual([id]);
      const r = await edit({ find: 'need five days, as', replace: 'take four days because' });
      expect(r.text).toMatch(/Took back/);
      expect(open()).toEqual([]);
      expect(await app.markdown('prd.md')).toBe(PRD);
    });

    it('takes the place of two of its own in one paragraph', async () => {
      const { edit, block, open } = await start();
      await edit({ find: 'four days', replace: 'five days' });
      await edit({ find: 'by hand', replace: 'twice' });
      expect(open()).toHaveLength(2);
      const { id } = open()[0]!;
      const r = await edit({ blockId: block('Approvals'), replace: 'Approvals take a week.' });
      // It may not know that its new text leaves these out.
      expect(r.text).toContain('before: "five" for "four"; "twice" for "by hand".');
      expect(open().map((s) => s.id)).toEqual([id]);
    });

    it('changes one of two code blocks, and names the blocks of a change that cannot be split', async () => {
      const { app, edit, doc, block, open } = await start();
      const code = (a: string, b: string) => `\`\`\`\n${a}\n\`\`\`\n\n\`\`\`\n${b}\n\`\`\``;
      const markdown = code('one()', 'two()');
      await app.tools.addBlock({ path: 'prd.md', kind: 'markdown', markdown, mode: 'direct' });
      await edit({ blockId: [block('one()'), block('two()')], replace: code('a()', 'b()') });
      await edit({ blockId: block('one()'), replace: '```\nx()\n```' });
      expect(await app.markdown('prd.md', 'accepted')).toContain(code('x()', 'b()'));
      expect(open()).toHaveLength(1);

      // What comes for these two is after both.
      const both = [block('Approvals'), block('Goals')];
      await edit({ blockId: both, replace: '- One\n\n> Two\n\n1. Three' });
      const before = doc.pm().textContent;
      await expect(edit({ blockId: both[0], replace: 'x' })).rejects.toThrow(
        new RegExp(`Give blockId as \\[${both[0]}, `),
      );
      expect(doc.pm().textContent).toBe(before);
    });

    it('asks for a longer quote also when a suggestion has those words', async () => {
      const { edit } = await start();
      await edit({ find: 'by hand', replace: 'every day by hand' });
      await expect(edit({ find: 'days', replace: 'x' })).resolves.toBeTruthy();
      await expect(edit({ find: 'a', replace: 'x' })).rejects.toThrow(/appears/);
      await expect(edit({ find: 'daily', replace: 'x' })).rejects.toThrow(/is not in the doc/);
      await expect(edit({ find: ' ', replace: 'x' })).rejects.toThrow(/`find` is empty/);
    });

    it('keeps the thread of a comment on the words that it proposed', async () => {
      const { app, edit, doc, block } = await start();
      const markdown = 'A first try that is far too long.';
      await app.tools.addBlock({ path: 'prd.md', kind: 'markdown', markdown, mode: 'suggest' });
      const [from, to] = doc.find('far too long');
      const comment = doc.pm().type.schema.marks.comment!.create({ id: 'c_1' });
      doc.edit((tr) => tr.addMark(from, to, comment));
      await edit({ blockId: block('A first try'), replace: 'Shorter.' });
      const on: string[] = [];
      doc.pm().descendants((node) => {
        if (node.marks.some((mark) => mark.attrs.id === 'c_1')) on.push(node.text ?? '');
      });
      expect(on).toEqual(['Shorter.']);
    });

    it('leaves each comment in its paragraph, and changes one of two changed blocks', async () => {
      const app = await make({ 'a.md': '# T\n\n## S\n\nOne cat.\n\nTwo dogs.\n\nSix birds.\n' });
      const doc = await app.open('a.md');
      const write = (markdown: string) =>
        app.tools.writeSection({
          path: 'a.md',
          heading: 'S',
          markdown,
          reason: 'r',
          mode: 'suggest',
        });
      await write('One fox.\n\nTwo dogs.\n\nSix ducks.');
      const [from, to] = doc.find('ducks');
      const comment = doc.pm().type.schema.marks.comment!.create({ id: 'c_1' });
      doc.edit((tr) => tr.addMark(from, to, comment));
      const ids: string[] = [];
      doc.pm().forEach((b) => ids.push(String(b.attrs.bid)));
      const only = { path: 'a.md', blockId: ids[2], replace: 'One hen.', reason: 'r' };
      await app.tools.proposeEdit(only);
      expect(await app.markdown('a.md', 'accepted')).toContain(
        'One hen.\n\nTwo dogs.\n\nSix ducks.',
      );
      expect(listSuggestions(doc.pm())).toHaveLength(1);
      await write('One owl.\n\nTwo dogs.\n\nSix geese.');
      const on: string[] = [];
      doc.pm().descendants((node) => {
        if (node.marks.some((mark) => mark.attrs.id === 'c_1')) on.push(node.text ?? '');
      });
      expect(on).toEqual(['geese']);
    });

    it('says when a section goes back to how it was, and Undo Claude brings the change back', async () => {
      const { app, edit, doc, open } = await start();
      await edit({ find: 'one day', replace: 'two days', reason: 'First' });
      const r = await app.tools.writeSection({
        path: 'prd.md',
        heading: 'Goals',
        markdown: 'Cut approval time to one day.',
        reason: 'r',
      });
      expect(r.text).toMatch(/Took back/);
      expect(open()).toEqual([]);
      await doc.undoClaude();
      expect(open()).toMatchObject([{ inserted: 'two days', reason: 'First' }]);
    });

    it('does not lose the rest of its own, nor touch someone else’s', async () => {
      const { edit, doc, open } = await start();
      await edit({ find: 'Approvals take four days', replace: 'Reviews take a week' });
      const before = open();
      await expect(edit({ find: 'four', replace: 'six' })).rejects.toThrow(/of your own/);
      expect(open()).toEqual(before);
      const [from, to] = doc.find('claim');
      const author = { kind: 'person' as const, name: 'Ana' };
      const by = { id: 's_ana', author, reason: '', createdAt: '2026-01-01T00:00:00.000Z' };
      doc.edit((tr) => suggestReplace(tr, from, to, 'form', by));
      const others = open();
      await expect(edit({ find: 'every claim', replace: 'each' })).rejects.toThrow(/one from Ana/);
      expect(open()).toEqual(others);
    });
  });

  it('rewrites whole blocks by id, diffing paragraphs word by word', async () => {
    const app = await make({ 'prd.md': PRD });
    const { tools } = app;
    const doc = await app.open('prd.md');
    let bid = '';
    doc.pm().forEach((b) => {
      if (b.textContent.startsWith('Cut')) bid = String(b.attrs.bid);
    });
    await tools.proposeEdit({
      path: 'prd.md',
      blockId: bid,
      replace: "Cut approval time to one day.\n\nKeep fraud checks at today's level.",
      reason: 'Adds the guardrail',
    });
    const [s] = listSuggestions(doc.pm());
    expect(s?.deleted).toBe('');
    expect(await app.markdown('prd.md', 'accepted')).toContain(
      "one day.\n\nKeep fraud checks at today's level.\n",
    );
  });

  it('edits list items inside a list without replacing the whole list', async () => {
    const app = await make({ 'a.md': '# T\n\n- Alpha one\n- Beta two\n' });
    const { tools } = app;
    const doc = await app.open('a.md');
    const list = doc.pm().child(1);
    await tools.proposeEdit({
      path: 'a.md',
      blockId: String(list.attrs.bid),
      replace: '- Alpha one\n- Beta three\n',
      reason: 'r',
    });
    const [s] = listSuggestions(doc.pm());
    expect(s).toMatchObject({ deleted: 'two', inserted: 'three' });
  });

  it('edits directly while the doc is empty, and when the person chose direct mode', async () => {
    const app = await make({ 'a.md': '# T\n\nOld words.\n' });
    const { tools } = app;
    await tools.setClaudeMode({ path: 'a.md', mode: 'direct' });
    const r = await tools.proposeEdit({ path: 'a.md', find: 'Old', replace: 'New', reason: '' });
    expect(r.summary.mode).toBe('direct');
    expect(await app.markdown('a.md')).toBe('# T\n\nNew words.\n');
  });

  it('changes its own draft directly until a person edits or comments', async () => {
    const app = await make({ 'a.md': '', 'b.md': '' });
    const { tools } = app;
    const change = async (path: string, find: string, replace: string) =>
      (await tools.proposeEdit({ path, find, replace, reason: 'r' })).summary.mode;
    const draft = async (path: string) => {
      const doc = await app.open(path);
      await tools.writeSection({ path, heading: 'Goals', markdown: 'Four days.\n\nTwo teams.' });
      expect(await change(path, 'Four', 'Three')).toBe('direct');
      const again = { path, heading: 'Goals', markdown: 'One day.\n\nTwo teams.' };
      expect((await tools.writeSection(again)).summary.mode).toBe('direct');
      return doc;
    };

    const doc = await draft('a.md');
    expect(await app.markdown('a.md')).toBe('## Goals\n\nOne day.\n\nTwo teams.\n');
    await doc.undoClaude();
    expect(await change('a.md', 'Three', 'Six')).toBe('direct');
    const [from] = doc.find('Two');
    doc.edit((tr) => tr.insert(from, tr.doc.type.schema.text('About ')));
    await doc.sync();
    expect(await change('a.md', 'Six', 'Five')).toBe('suggest');

    const other = await draft('b.md');
    await tools.comment({ path: 'b.md', find: 'One day', body: 'Is this right?' });
    expect(await change('b.md', 'One', 'Two')).toBe('direct');
    const [thread] = other.threads.values();
    const comment = {
      id: 'c_person',
      threadId: thread!.id,
      author: { kind: 'person' as const, name: 'Ana' },
      body: 'Yes.',
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    other.threads.set(thread!.id, { ...thread!, comments: [...thread!.comments, comment] });
    await other.sync();
    expect(await change('b.md', 'teams', 'groups')).toBe('suggest');
  });

  it('writes its draft directly under a title and into a template, also when asked on the page', async () => {
    const hints =
      '# {{title}}\n\n**To:** Who reads this\n\n## Why\n\nWhat changed.\n\n## Cost\n\n- One line.\n';
    const app = await make({
      'a.md': '# Boats\n',
      '.doc-canvas-templates/note.md': `---\ntitle: Note\n---\n\n${hints}`,
    });
    const { tools } = app;
    const write = async (path: string, heading: string, markdown: string) =>
      (await tools.writeSection({ path, heading, markdown })).summary.mode;
    const change = async (path: string, find: string, replace: string) =>
      (await tools.proposeEdit({ path, find, replace, reason: 'r' })).summary.mode;
    const says = (doc: Doc, id: string) => {
      const thread = {
        id: `t_${id}`,
        anchor: { quote: 'Boats', prefix: '', suffix: '' },
        status: 'open' as const,
        toClaude: true,
        comments: [
          {
            id,
            threadId: `t_${id}`,
            author: { kind: 'person' as const, name: 'Ana' },
            body: 'Write a first draft.',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        ],
      };
      doc.threads.set(thread.id, thread as never);
      return doc.sync();
    };

    const doc = await app.open('a.md');
    await says(doc, 'c_1');
    expect(await write('a.md', 'Why', 'The old one leaks.')).toBe('direct');
    expect(await change('a.md', 'leaks', 'sank')).toBe('direct');
    await says(doc, 'c_2');
    expect(await change('a.md', 'sank', 'leaks')).toBe('suggest');

    // Every hint goes, those above the first heading too.
    await tools.openDoc({ path: 'b.md', template: 'note' });
    expect(await change('b.md', 'Who reads this', 'The club')).toBe('direct');
    expect(await write('b.md', 'Why', 'The old one leaks.')).toBe('direct');
    expect(await app.markdown('b.md')).toBe(
      '# B\n\n**To:** The club\n\n## Why\n\nThe old one leaks.\n\n## Cost\n\n- One line.\n',
    );

    // Where the person has begun, only the hints are free.
    await tools.openDoc({ path: 'c.md', template: 'note' });
    const begun = await app.open('c.md');
    const [from] = begun.find('What changed');
    begun.edit((tr) => tr.insert(from, tr.doc.type.schema.text('Mine. ')));
    await begun.sync();
    expect(await write('c.md', 'Cost', 'About 900.')).toBe('direct');
    expect(await write('c.md', 'Why', 'The old one leaks.')).toBe('suggest');
  });

  it('honours mode "direct" in auto mode during a draft, never in suggest mode or review', async () => {
    const app = await make({ 'a.md': '# T\n\nOld words.\n' });
    const { tools } = app;
    await tools.proposeEdit({
      path: 'a.md',
      find: 'Old',
      replace: 'New',
      reason: 'r',
      mode: 'direct',
    });
    expect(await app.markdown('a.md')).toBe('# T\n\nNew words.\n');
    await tools.setClaudeMode({ path: 'a.md', mode: 'suggest' });
    await expect(
      tools.proposeEdit({
        path: 'a.md',
        find: 'New',
        replace: 'Newer',
        reason: 'r',
        mode: 'direct',
      }),
    ).rejects.toThrow(/suggestions only/);
    await tools.setClaudeMode({ path: 'a.md', mode: 'auto' });
    await tools.setReviewState({ path: 'a.md', state: 'in-review' });
    await expect(
      tools.proposeEdit({
        path: 'a.md',
        find: 'New',
        replace: 'Newer',
        reason: 'r',
        mode: 'direct',
      }),
    ).rejects.toThrow(/in-review/);
  });

  it('needs a reason for a suggestion', async () => {
    const app = await make({ 'prd.md': PRD });
    const { tools } = app;
    await expect(
      tools.proposeEdit({ path: 'prd.md', find: 'four', replace: 'five', reason: ' ' }),
    ).rejects.toThrow(/reason/);
  });

  it("undoes a whole tool call in one step, leaving the person's typing", async () => {
    const app = await make({ 'a.md': '# T\n\nOld words.\n' });
    const { tools } = app;
    await tools.proposeEdit({
      path: 'a.md',
      find: 'Old',
      replace: 'New',
      reason: 'r',
      mode: 'direct',
    });
    const doc = await app.open('a.md');
    doc.edit((tr) => tr.insert(2, tr.doc.type.schema.text('!')));
    await doc.undoClaude();
    expect(doc.markdown()).toBe('# T!\n\nOld words.\n');
  });
});

describe('presence', () => {
  it('shows Claude before its first edit reaches the page', async () => {
    const app = await make({ 'a.md': '# T\n\nText.\n' });
    const doc = await app.open('a.md');
    const users = () =>
      [...doc.awareness.getStates().values()].map((state) => state.user?.kind as string);
    let atFirstEdit: string[] | undefined;
    doc.fragment.observeDeep(() => (atFirstEdit ??= users()));
    await app.tools.addBlock({ path: 'a.md', kind: 'callout', markdown: '> [!NOTE]\n> Hi' });
    expect(atFirstEdit).toContain('claude');
  });
});

describe('drafting', () => {
  it('drafts into a blank doc directly, streaming one block at a time', async () => {
    const app = await make();
    const { tools } = app;
    await tools.openDoc({ path: 'new.md' });
    const doc = await app.open('new.md');
    const seen: number[] = [];
    doc.fragment.observeDeep(() => seen.push(doc.pm().childCount));
    const r = await tools.writeSection({
      path: 'new.md',
      heading: 'Problem',
      markdown: 'Approvals are slow.\n\nThey take four days.',
    });
    expect(r.summary.mode).toBe('direct');
    expect(doc.markdown()).toBe('## Problem\n\nApprovals are slow.\n\nThey take four days.\n');
    expect(seen.length).toBeGreaterThanOrEqual(3);
    expect((r.summary.blockIds as string[]).length).toBe(3);
  });

  it('fills an empty template section under its heading', async () => {
    const app = await make(TEMPLATE);
    const { tools } = app;
    await tools.openDoc({ path: 'p.md', template: 'prd' });
    await tools.writeSection({ path: 'p.md', heading: 'Problem', markdown: 'It is slow.' });
    expect(await app.markdown('p.md')).toBe('# P\n\n## Problem\n\nIt is slow.\n\n## Goals\n');
  });

  it('adds a new section after a whole section, at the level around it', async () => {
    const app = await make({
      'prd.md': PRD.replace('## Goals', '## Background\n\nWhy.\n\n## Goals'),
    });
    const { tools } = app;
    const doc = await app.open('prd.md');
    let bg = '';
    doc.pm().forEach((b) => {
      if (b.textContent === 'Background') bg = String(b.attrs.bid);
    });
    const r = await tools.writeSection({
      path: 'prd.md',
      heading: 'Risks',
      markdown: 'Fraud.',
      after: bg,
    });
    expect(r.summary.mode).toBe('direct');
    expect(doc.markdown()).toContain('## Background\n\nWhy.\n\n## Risks\n\nFraud.\n\n## Goals');
  });

  it('suggests a rewrite of a section that has content', async () => {
    const app = await make({ 'prd.md': PRD });
    const { tools } = app;
    const r = await tools.writeSection({
      path: 'prd.md',
      heading: 'Goals',
      markdown: 'Cut approval time to two hours.',
    });
    expect(r.summary).toMatchObject({ mode: 'suggest', changes: 1 });
    expect(await app.markdown('prd.md')).toBe(PRD);
    expect(await app.markdown('prd.md', 'accepted')).toContain('Cut approval time to two hours.');
  });

  it('suggests a new section once the doc is in review', async () => {
    const app = await make({ 'prd.md': PRD });
    const { tools } = app;
    await tools.setReviewState({ path: 'prd.md', state: 'in-review' });
    const r = await tools.writeSection({ path: 'prd.md', heading: 'Risks', markdown: 'Fraud.' });
    expect(r.summary.mode).toBe('suggest');
    expect(await app.markdown('prd.md')).toBe(PRD);
    expect(await app.markdown('prd.md', 'accepted')).toBe(PRD + '\n## Risks\n\nFraud.\n');
  });

  it('adds a chart from rows, checking the columns', async () => {
    const app = await make({ 'prd.md': PRD });
    const { tools } = app;
    await expect(
      tools.addBlock({
        path: 'prd.md',
        kind: 'chart',
        rows: 'month,days\nJan,4\nFeb,3',
        x: 'month',
        y: 'hours',
      }),
    ).rejects.toThrow(/no column "hours"/);
    const r = await tools.addBlock({
      path: 'prd.md',
      kind: 'chart',
      rows: 'month,days\nJan,4\nFeb,3',
      x: 'month',
      y: 'days',
      chartType: 'line',
      title: 'Days to approve',
    });
    expect(r.summary.mode).toBe('direct');
    const doc = await app.open('prd.md');
    const chart = doc.pm().lastChild!;
    expect(chart.type.name).toBe('chart');
    expect(chart.attrs).toMatchObject({
      kind: 'line',
      x: 'month',
      y: 'days',
      title: 'Days to approve',
    });
  });

  it('stores a chart file relative to the doc, given from the repo root', async () => {
    const app = await make({
      'docs/plan.md': PRD,
      'data/approvals.csv': 'month,days\nJan,4\nFeb,3\n',
    });
    const { tools } = app;
    await tools.addBlock({ path: 'docs/plan.md', kind: 'chart', src: 'data/approvals.csv' });
    const chart = (await app.open('docs/plan.md')).pm().lastChild!;
    expect(chart.attrs.src).toBe('../data/approvals.csv');
    const r = await tools.look({ path: 'docs/plan.md', blockId: String(chart.attrs.bid) });
    expect(r.image?.mimeType).toBe('image/png');
  });

  it('adds a callout after a block', async () => {
    const app = await make({ 'prd.md': PRD });
    const { tools } = app;
    const doc = await app.open('prd.md');
    const first = String(doc.pm().child(1).attrs.bid);
    await tools.addBlock({
      path: 'prd.md',
      kind: 'callout',
      markdown: '> [!WARNING]\n> Numbers are from 2025.',
      after: first,
    });
    expect(doc.markdown()).toContain(
      'by hand.\n\n> [!WARNING]\n> Numbers are from 2025.\n\n## Goals',
    );
  });
});

describe('comments and requests', () => {
  it('comments on a quote, and the comment is saved to a side file', async () => {
    const app = await make({ 'prd.md': PRD });
    const { tools } = app;
    const r = await tools.comment({
      path: 'prd.md',
      find: 'four days',
      body: 'Needs a source for this figure.',
    });
    const doc = await app.open('prd.md');
    await doc.flush();
    const file = JSON.parse(
      await app.read(`prd.canvas/comments/${String(r.summary.threadId)}.json`),
    );
    expect(file).toMatchObject({
      author: { kind: 'claude' },
      status: 'open',
      anchor: { quote: 'four days' },
    });
    expect(doc.markdown()).toBe(PRD);
  });

  it('finds requests addressed to Claude, waits for them, replies and resolves', async () => {
    const app = await make({ 'prd.md': PRD });
    const { tools } = app;
    const doc = await app.open('prd.md');
    expect((await tools.getFeedback({})).summary.count).toBe(0);
    const waiting = tools.awaitRequests({ path: 'prd.md', timeoutSec: 5 });
    setTimeout(() => personComment(doc, 'c_1', 'four days', 'Can you tighten this?', true), 30);
    const got = await waiting;
    expect(got.summary).toMatchObject({ count: 1, timedOut: false });
    expect(got.text).toContain('Can you tighten this?');
    await tools.reply({ path: 'prd.md', threadId: 'c_1', body: 'Tightened it.' });
    expect((await tools.getFeedback({ path: 'prd.md' })).summary.count).toBe(0);
    await tools.resolve({ path: 'prd.md', threadId: 'c_1' });
    expect(doc.threads.get('c_1')?.status).toBe('resolved');
  });

  it('times out with nothing waiting', async () => {
    const app = await make({ 'prd.md': PRD });
    const { tools } = app;
    const r = await tools.awaitRequests({ path: 'prd.md', timeoutSec: 1 });
    expect(r.summary).toMatchObject({ count: 0, timedOut: true });
  });

  it('finds requests in docs that are not open, from their side files', async () => {
    const app = await make({ 'prd.md': PRD });
    const { tools } = app;
    await app.write(
      'prd.canvas/comments/c_9.json',
      JSON.stringify({
        id: 'c_9',
        threadId: 'c_9',
        author: { kind: 'person', name: 'Nora' },
        body: '@Claude add a risks section',
        createdAt: '2026-12-20T10:00:00Z',
        anchor: { quote: 'Goals', prefix: '', suffix: '' },
        status: 'open',
      }),
    );
    const r = await tools.getFeedback({});
    expect(r.text).toContain('prd.md · thread c_9');
  });
});

describe('review and settling', () => {
  it('records a decision, writes review.json and keeps frontmatter status in step', async () => {
    const app = await make({
      'a.md': '---\nstatus: draft\n---\n\n# T\n\nText.\n',
    });
    const { tools } = app;
    await tools.setReviewState({ path: 'a.md', state: 'approved', decision: 'Ship in March' });
    const review = JSON.parse(await app.read('a.canvas/review.json'));
    expect(review).toMatchObject({
      state: 'approved',
      decisions: [{ decision: 'Ship in March', by: 'AI' }],
    });
    expect(await app.markdown('a.md')).toBe('---\nstatus: approved\n---\n\n# T\n\nText.\n');
  });

  it('accepts suggestions by author only when asked', async () => {
    const app = await make({ 'prd.md': PRD });
    const { tools } = app;
    await tools.proposeEdit({
      path: 'prd.md',
      find: 'four days',
      replace: 'five days',
      reason: 'r',
    });
    const r = await tools.settle({ path: 'prd.md', action: 'accept', author: 'claude' });
    expect(r.summary).toMatchObject({ settled: 1 });
    expect(await app.markdown('prd.md')).toContain('five days');
    await expect(
      tools.settle({ path: 'prd.md', action: 'reject', ids: ['s_nope'] }),
    ).rejects.toThrow(/No open suggestion/);
  });
});

describe('selection', () => {
  it("reads the person's selection from their cursor", async () => {
    const app = await make({ 'prd.md': PRD });
    const { tools } = app;
    const doc = await app.open('prd.md');
    doc.select('Nora', 'every claim');
    const r = await tools.getSelection({});
    expect(r.summary).toMatchObject({ path: 'prd.md', person: 'Nora', empty: false });
    expect(r.text).toContain('every claim');
  });
});

describe('review findings', () => {
  it('leaves a frontmatter status that is not a review state alone', async () => {
    const app = await make({
      'adr.md': '---\nstatus: accepted\n---\n\n# ADR\n\nText.\n',
    });
    const { tools } = app;
    await tools.setReviewState({ path: 'adr.md', state: 'in-review' });
    expect(await app.markdown('adr.md')).toContain('status: accepted');
  });

  it('revises only the body above subsections, never the subsections or the rest of the doc', async () => {
    const src =
      '# Title\n\nIntro.\n\n## Risks\n\nOld risks.\n\n### Security\n\nKeys.\n\n### Cost\n\nMoney.\n';
    const app = await make({ 'a.md': src });
    const { tools } = app;
    await tools.writeSection({
      path: 'a.md',
      heading: 'Risks',
      markdown: 'New risks.',
      mode: 'suggest',
    });
    expect(await app.markdown('a.md', 'accepted')).toBe(src.replace('Old risks.', 'New risks.'));
    await tools.writeSection({
      path: 'a.md',
      heading: 'Title',
      markdown: 'Better intro.',
      mode: 'suggest',
    });
    expect(await app.markdown('a.md', 'accepted')).toContain('### Cost\n\nMoney.');
  });

  it('hands out each request once, so the watch loop waits for something new', async () => {
    const app = await make({ 'prd.md': PRD });
    const { tools } = app;
    const doc = await app.open('prd.md');
    personComment(doc, 'c_1', 'four days', 'Shorter?', true);
    expect((await tools.awaitRequests({ path: 'prd.md', timeoutSec: 1 })).summary.count).toBe(1);
    expect((await tools.awaitRequests({ path: 'prd.md', timeoutSec: 1 })).summary).toMatchObject({
      count: 0,
      timedOut: true,
    });
    const t = doc.threads.get('c_1')!;
    doc.threads.set('c_1', {
      ...t,
      comments: [
        ...t.comments,
        {
          ...t.comments[0]!,
          id: 'c_2',
          body: 'And clearer',
          createdAt: new Date(Date.now() + 1000).toISOString(),
        },
      ],
    });
    expect((await tools.awaitRequests({ path: 'prd.md', timeoutSec: 1 })).summary.count).toBe(1);
  });

  it('keeps streaming when the person deletes a block that just appeared', async () => {
    const app = await make({ 'prd.md': PRD });
    const doc = await app.open('prd.md');
    const writing = app.tools.writeSection({
      path: 'prd.md',
      heading: 'Risks',
      markdown: 'One.\n\nTwo.\n\nThree.',
    });
    await until('the first block', () => doc.pm().textContent.includes('One.'));
    doc.edit((tr) => {
      tr.doc.forEach((b, offset) => {
        if (b.textContent === 'One.') tr.delete(offset, offset + b.nodeSize);
      });
    });
    const r = await writing;
    expect((r.summary.blockIds as string[]).length).toBe(4);
    expect(doc.markdown()).toContain('## Risks\n\nTwo.\n\nThree.\n');
  });
});

/** A comment as the canvas would add it. */
function personComment(doc: Doc, id: string, quote: string, body: string, toClaude: boolean) {
  const thread: CommentThread = {
    id,
    anchor: { quote, prefix: '', suffix: '' },
    status: 'open',
    comments: [
      {
        id,
        threadId: id,
        author: { kind: 'person', name: 'Nora' },
        body,
        createdAt: new Date().toISOString(),
        toClaude,
      },
    ],
  };
  doc.threads.set(id, thread);
}

describe('suggesting where words cannot be marked one by one', () => {
  const TABLE = '| Item | Cost |\n| ---- | ---- |\n| Tea  | 3    |\n| Cake | 5    |\n';
  const CODE = '```js\nconst open = 9;\nconst close = 18;\n```\n';

  /** Suggests, and gives the file then, after accepting it, after rejecting it, and after Undo Claude. */
  async function results(
    before: string,
    edit: { find: string } | { block: RegExp },
    replace: string,
  ) {
    const out: string[] = [];
    for (const how of ['accept', 'reject', 'undo'] as const) {
      const app = await make({ 'a.md': before });
      const { tools } = app;
      const text = (await tools.readDoc({ path: 'a.md' })).text!;
      const what = 'find' in edit ? { find: edit.find } : { blockId: edit.block.exec(text)![1]! };
      await tools.proposeEdit({ path: 'a.md', ...what, replace, reason: 'x', mode: 'suggest' });
      const doc = await app.open('a.md');
      if (how === 'accept') out.push(await app.markdown('a.md'));
      if (how === 'undo') await doc.undoClaude();
      else doc.edit((tr) => settleAll(tr, how));
      out.push(await app.markdown('a.md'));
    }
    return out;
  }

  it('proposes a whole code block for a change in it', async () => {
    const after = CODE.replace('18', '2*1*');
    expect(await results(CODE, { find: '18' }, '2*1*')).toEqual([CODE, after, CODE, CODE]);
    const more = CODE.replace('18;\n', '18;\nconst days = 7;\n');
    expect(await results(CODE, { block: /\[(\w+)\] codeBlock/ }, more)).toEqual([
      CODE,
      more,
      CODE,
      CODE,
    ]);
  });

  it('proposes another table for one with more columns', async () => {
    const after =
      '| Item | Cost | Who |\n| ---- | ---- | --- |\n| Tea  | 4    | Ana |\n| Cake | 5    | Sam |\n';
    expect(await results(TABLE, { block: /\[(\w+)\] table/ }, after)).toEqual([
      TABLE,
      after,
      TABLE,
      TABLE,
    ]);
  });

  it('keeps every value in its column', async () => {
    const swapped = TABLE.replace('| Tea  | 3    |', '| 3    | Tea  |');
    expect(await results(TABLE, { block: /\[(\w+)\] table/ }, swapped)).toEqual([
      TABLE,
      swapped,
      TABLE,
      TABLE,
    ]);
    const row = `${TABLE}| Bun  | 2    |\n`;
    expect(await results(TABLE, { block: /\[(\w+)\] table/ }, row)).toEqual([
      TABLE,
      row,
      TABLE,
      TABLE,
    ]);
    // Filling an empty cell, and refusing it, leaves that cell where it was.
    const gap = TABLE.replace('| Tea ', '|     ');
    expect(await results(gap, { block: /\[(\w+)\] table/ }, TABLE)).toEqual([gap, TABLE, gap, gap]);
  });
});
