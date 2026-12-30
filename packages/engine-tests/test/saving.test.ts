import { existsSync } from 'node:fs';
import { readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  acceptSuggestion,
  CLAUDE,
  docSchema,
  listSuggestions,
  parseMarkdown,
  suggestInsertBlocks,
  suggestReplace,
  type CommentFile,
  type CommentThread,
} from '@doc-canvas/core';
import { App, folder, make, pause, until, type Doc } from './app.js';

// How a doc and its side files are written and read: what the person types reaches the file about half a
// second after they stop, whole files at a time, the parts that nobody touched stay byte for byte, and a
// change that someone makes on disk comes in without taking anything away.

const by = (id: string) => ({
  id,
  author: CLAUDE,
  reason: 'Clearer',
  createdAt: '2026-12-20T10:00:00Z',
});
const isIn = async (app: App, words: string) => (await app.read('a.md')).includes(words);

/** Ends the session and starts another one in the same folder. */
async function again(app: App): Promise<{ app: App; doc: Doc }> {
  // What was typed has arrived, but is not saved yet. What has not arrived when a session ends is
  // the page's to bring to the next one.
  await app.sync();
  await app.stop();
  const next = await App.start(app.root);
  return { app: next, doc: await next.open('a.md') };
}

async function opened(text: string) {
  const app = await make({ 'a.md': text });
  return { app, doc: await app.open('a.md'), file: join(app.root, 'a.md') };
}

describe('autosave', () => {
  it('waits for a pause in typing of about half a second', async () => {
    const { app, doc } = await opened('Hello.\n');
    for (const word of [' One.', ' Two.', ' Three.']) {
      doc.type(doc.pm().textContent, word);
      await pause(250);
      expect(await app.read('a.md')).toBe('Hello.\n');
    }
    await until('the save', () => isIn(app, 'Three.'), 1500);
    expect(await app.read('a.md')).toBe('Hello. One. Two. Three.\n');
  });

  it('writes nothing when the text did not change, and a new file in place when it did', async () => {
    const { app, doc, file } = await opened('Hello.\n');
    const before = await stat(file);
    doc.type('Hello.', '!');
    doc.edit((tr) => tr.delete(...doc.find('!')));
    await doc.flush();
    expect((await stat(file)).ino).toBe(before.ino);
    doc.type('Hello.', ' Saved.');
    await doc.flush();
    // Readers never see a half-written one.
    expect((await stat(file)).ino).not.toBe(before.ino);
    expect(await app.read('a.md')).toBe('Hello. Saved.\n');
    expect((await readdir(app.root)).filter((name) => name.includes('tmp'))).toEqual([]);
  });

  it('never reads its own save back as a change on disk', async () => {
    const { app, doc } = await opened('Hello.\n');
    let fromElsewhere = 0;
    doc.ydoc.on('update', (_: Uint8Array, origin: unknown) => {
      if (origin === doc && doc.markdown() !== text) fromElsewhere++;
    });
    let text = 'Hello.\n';
    for (let i = 0; i < 3; i++) {
      text = text.replace('\n', ` Edit ${i}.\n`);
      doc.type(doc.pm().textContent, ` Edit ${i}.`);
      await until('the save', () => isIn(app, `Edit ${i}.`));
      // Time for the watcher to report the write.
      await pause(300);
    }
    expect(fromElsewhere).toBe(0);
    expect(doc.markdown('accepted')).toBe('Hello. Edit 0. Edit 1. Edit 2.\n');
  });

  it('saves what was typed last when the session ends', async () => {
    const { app, doc } = await opened('Hello.\n');
    doc.type('Hello.', ' Bye.');
    await doc.sync();
    await app.stop();
    expect(await app.read('a.md')).toBe('Hello. Bye.\n');
  });
});

/** A file in a style the canonical writer would change: `*` bullets, `_` emphasis, `***` rules. */
const HAND = [
  '---',
  'title:   Plan',
  '---',
  '',
  'Title',
  '=====',
  '',
  '* first point',
  '* second point',
  '',
  'Some _emphasis_ and __strong__ text.',
  '',
  '***',
  '',
  '    indented code',
  '',
  'Last paragraph.',
  '',
].join('\n');

describe('a hand-written file', () => {
  it('changes only in the line that was edited', async () => {
    const { app, doc } = await opened(HAND);
    doc.type('Last paragraph', ', typed in the canvas');
    await doc.flush();
    expect(await app.read('a.md')).toBe(
      HAND.replace('Last paragraph.', 'Last paragraph, typed in the canvas.'),
    );
    // And again: the second save starts from what was kept, not from the canonical text.
    doc.edit((tr) => tr.insert(doc.find('Last')[0], docSchema().text('The ')));
    await doc.flush();
    expect(await app.read('a.md')).toBe(
      HAND.replace('Last paragraph.', 'The Last paragraph, typed in the canvas.'),
    );
  });

  it('has only the changed block in the canonical style', async () => {
    const { app, doc } = await opened(HAND);
    doc.type('second point', ', changed');
    await doc.flush();
    // The list is one block.
    expect(await app.read('a.md')).toBe(
      HAND.replace('* first point\n* second point', '- first point\n- second point, changed'),
    );
  });

  it('keeps its lines, however many others were saved in between', async () => {
    const others = Array.from({ length: 40 }, (_, i) => `${i}.md`);
    // Nothing closes the last block, so what comes after it reads back as a part of it.
    const app = await make({
      'a.md': 'Title\n---\n\n:::embed{src=costs.sheet kind=sheet}\nx\n',
      ...Object.fromEntries(others.map((path) => [path, '* one\n'])),
    });
    const add = async (path: string, markdown: string) => {
      await app.call('add_block', { path, kind: 'markdown', markdown, mode: 'direct' });
      await (await app.open(path)).flush();
    };
    await add('a.md', '- one');
    for (const path of others) await add(path, 'More.');
    await add('a.md', 'The end');
    const text = await app.read('a.md');
    expect(text).toMatch(/^Title\n---\n\n:::embed/);
    expect(text).toContain('The end');
  });

  it('stays as it is for a paragraph that is only proposed', async () => {
    const { app, doc } = await opened(HAND);
    doc.edit((tr) => {
      const { schema } = tr.doc.type;
      const block = schema.nodes.paragraph!.create(null, schema.text('New.'));
      suggestInsertBlocks(tr, tr.doc.content.size, [block], by('s1'));
      // An empty paragraph, where the person is about to write.
      tr.insert(tr.doc.content.size, schema.nodes.paragraph!.create());
    });
    await doc.flush();
    expect(await app.read('a.md')).toBe(HAND);
    doc.edit((tr) => acceptSuggestion(tr, 's1'));
    await doc.flush();
    expect(await app.read('a.md')).toBe(`${HAND}\nNew.\n`);
  });
});

describe('suggestions in side files', () => {
  it('leave the .md clean and come back with the next session', async () => {
    const { app, doc } = await opened('The quick fox.\n');
    doc.suggestions.set('s_1', by('s_1'));
    doc.edit((tr) => suggestReplace(tr, ...doc.find('quick'), 'slow', by('s_1')));
    await doc.flush();
    expect(await app.read('a.md')).toBe('The quick fox.\n');
    expect(await readdir(join(app.root, 'a.canvas/suggestions'))).toEqual(['s_1.json']);
    expect(JSON.parse(await app.read('a.canvas/suggestions/s_1.json'))).toMatchObject({
      id: 's_1',
      reason: 'Clearer',
      parts: [{ insert: 'slow', anchor: { quote: 'quick' } }],
    });

    const next = await again(app);
    expect(listSuggestions(next.doc.pm())).toEqual([
      expect.objectContaining({ id: 's_1', inserted: 'slow', deleted: 'quick' }),
    ]);
    next.doc.edit((tr) => acceptSuggestion(tr, 's_1'));
    await next.doc.flush();
    expect(await app.read('a.md')).toBe('The slow fox.\n');
    expect(await readdir(join(app.root, 'a.canvas/suggestions'))).toEqual([]);
  });

  const read = (markdown: string) => docSchema().nodeFromJSON(parseMarkdown(markdown).doc);

  it.each<[what: string, before: string, propose: (doc: Doc) => void, after: string]>([
    [
      'a new section',
      '# Plan\n\nIntro.\n\n## Next\n\nLater.\n',
      (doc) => {
        const at = doc.pm().resolve(doc.find('Intro.')[1]).after(1);
        const blocks = read('## Risks\n\n- Slip\n- Cost\n').content.content;
        doc.edit((tr) => suggestInsertBlocks(tr, at, blocks, by('s_1')));
      },
      '# Plan\n\nIntro.\n\n## Risks\n\n- Slip\n- Cost\n\n## Next\n\nLater.\n',
    ],
    [
      'words with a space before them',
      'Body.\n',
      (doc) => {
        const at = doc.find('Body.')[1];
        doc.edit((tr) => suggestReplace(tr, at, at, ' More.', by('s_1')));
      },
      'Body. More.\n',
    ],
    [
      'only a space',
      'One-two\n',
      (doc) => doc.edit((tr) => suggestReplace(tr, ...doc.find('-'), ' ', by('s_1'))),
      'One two\n',
    ],
    [
      'a first list item',
      'Intro.\n\n- b\n- c\n',
      (doc) => {
        const at = doc.pm().child(0).nodeSize + 1;
        const item = read('- a\n').child(0).child(0);
        doc.edit((tr) => suggestInsertBlocks(tr, at, [item], by('s_1')));
      },
      'Intro.\n\n- a\n- b\n- c\n',
    ],
    [
      'to take out a code block',
      'Intro.\n\n```js\nx()\n```\n',
      (doc) => {
        const pm = doc.pm();
        const range = [pm.child(0).nodeSize, pm.content.size] as const;
        doc.edit((tr) => suggestReplace(tr, ...range, '', by('s_1')));
      },
      'Intro.\n',
    ],
  ])('keep %s until the next session', async (_what, before, propose, after) => {
    const { app, doc } = await opened(before);
    doc.suggestions.set('s_1', by('s_1'));
    propose(doc);
    const next = await again(app);
    expect(await app.read('a.md')).toBe(before);
    expect(next.doc.markdown('accepted')).toBe(after);
  });
});

const anchor = { quote: 'beta', prefix: 'Alpha ', suffix: ' gamma.' };
const comment = (id: string, threadId: string, minute: number): CommentFile => ({
  id,
  threadId,
  author: CLAUDE,
  body: id,
  createdAt: `2026-12-20T10:0${minute}:00Z`,
});
const thread = (...comments: CommentFile[]): CommentThread => ({
  id: comments[0]!.threadId,
  anchor,
  status: 'open',
  comments,
});

describe('comments in side files', () => {
  it('have a file each, and find their text again after it has moved', async () => {
    const { app, doc } = await opened('Alpha beta gamma.\n');
    const [first, second] = [comment('c_1', 'c_1', 0), comment('c_2', 'c_1', 1)];
    doc.threads.set('c_1', thread({ ...first, toClaude: true }, second));
    doc.edit((tr) =>
      tr.addMark(...doc.find('beta'), docSchema().marks.comment!.create({ id: 'c_1' })),
    );
    await doc.flush();
    const names = await readdir(join(app.root, 'a.canvas/comments'));
    expect(names.sort()).toEqual(['c_1.json', 'c_2.json']);
    const saved = JSON.parse(await app.read('a.canvas/comments/c_1.json'));
    expect(saved).toMatchObject({ status: 'open', anchor: { quote: 'beta' }, toClaude: true });
    expect(JSON.parse(await app.read('a.canvas/comments/c_2.json')).anchor).toBeUndefined();

    await app.stop();
    await app.write('a.md', 'Intro. Alpha beta gamma.\n');
    const next = await (await App.start(app.root)).open('a.md');
    expect(next.threads.get('c_1')?.comments).toHaveLength(2);
    let marked = '';
    next.pm().descendants((node) => {
      if (node.marks.some((mark) => mark.type.name === 'comment')) marked += node.text;
    });
    expect(marked).toBe('beta');
  });

  it('go when their file is deleted elsewhere, and those not saved yet stay', async () => {
    const { app, doc } = await opened('Alpha beta gamma.\n');
    const [a1, a2, a3] = [comment('a1', 'a1', 1), comment('a2', 'a1', 2), comment('a3', 'a1', 3)];
    const ids = (id: string) => doc.threads.get(id)?.comments.map((it) => it.id);
    doc.threads.set('a1', thread(a1, a2));
    await doc.flush();
    // A reply and a thread that have no file yet, while a pull changes the files of the first one.
    doc.threads.set('a1', thread(a1, a2, a3));
    doc.threads.set('b1', thread(comment('b1', 'b1', 4)));
    await app.write('a.canvas/comments/a4.json', JSON.stringify(comment('a4', 'a1', 2)));
    await rm(join(app.root, 'a.canvas/comments/a2.json'));
    await expect.poll(() => ids('a1')).toEqual(['a1', 'a4', 'a3']);
    expect(ids('b1')).toEqual(['b1']);
    await doc.flush();
    const names = await readdir(join(app.root, 'a.canvas/comments'));
    expect(names.sort()).toEqual(['a1.json', 'a3.json', 'a4.json', 'b1.json']);
    // A whole thread.
    await rm(join(app.root, 'a.canvas/comments/b1.json'));
    await expect.poll(() => doc.threads.has('b1')).toBe(false);
  });

  it('leave a reply alone whose thread is not here', async () => {
    const reply = 'a.canvas/comments/c_2.json';
    const text = JSON.stringify(comment('c_2', 'c_1', 0));
    const app = await make({ 'a.md': 'Text.\n', [reply]: text });
    const doc = await app.open('a.md');
    doc.type('Text.', '!');
    await doc.flush();
    expect(await app.read(reply)).toBe(text);
  });
});

describe('a change on disk', () => {
  it('comes in beside what is being typed elsewhere in the doc', async () => {
    const { app, doc } = await opened('# A\n\nOne.\n\nTwo.\n');
    doc.type('One.', ' Typed.');
    await app.write('a.md', '# A\n\nOne.\n\nTwo, edited on disk.\n');
    const both = '# A\n\nOne. Typed.\n\nTwo, edited on disk.\n';
    await until('the edit', () => doc.markdown() === both);
    await doc.flush();
    expect(await app.read('a.md')).toBe(both);
  });

  it('becomes a suggestion where both changed the same words', async () => {
    const { app, doc } = await opened('Shared line.\n');
    doc.type('Shared line.', ' Mine.');
    await doc.sync();
    await app.write('a.md', 'Shared line, theirs.\n');
    await until('the suggestion', () => listSuggestions(doc.pm()).length > 0);
    expect(doc.markdown()).toBe('Shared line. Mine.\n');
    expect(doc.markdown('accepted')).toBe('Shared line, theirs.\n');
    expect(listSuggestions(doc.pm())[0]!.reason).toMatch(/changed outside the canvas/i);
  });

  it('moves a paragraph with its open suggestion', async () => {
    const { app, doc } = await opened('One.\n\nMeet on Monday.\n\nTwo.\n\nThree.\n');
    doc.edit((tr) => suggestReplace(tr, ...doc.find('Monday'), 'Tuesday', by('s_1')));
    await doc.flush();
    const moved = 'One.\n\nTwo.\n\nThree.\n\nMeet on Monday.\n';
    await app.write('a.md', moved);
    await until('the move', () => doc.markdown() === moved);
    expect(doc.markdown('accepted')).toBe(moved.replace('Monday', 'Tuesday'));
    expect(listSuggestions(doc.pm()).map((s) => s.id)).toEqual(['s_1']);
  });

  it('is left alone when it is not UTF-8, and saved over once it is again', async () => {
    const { app, doc, file } = await opened('Café.\n\nOther.\n');
    const latin = Buffer.from('Café, señor.\n\nOther.\n', 'latin1');
    await app.write('a.md', latin);
    await until('the problem', () => !!doc.meta.get('notUtf8'));
    doc.type('Other', ' text');
    await doc.sync();
    await pause(1000);
    expect(await readFile(file)).toEqual(latin);
    await app.write('a.md', 'Café, señor.\n\nOther.\n');
    await until('the save', () => isIn(app, 'Other text.'));
    expect(await app.read('a.md')).toBe('Café, señor.\n\nOther text.\n');
    expect(doc.meta.get('notUtf8')).toBeFalsy();
  });
});

describe('git conflict markers', () => {
  const conflicted = '<<<<<<< HEAD\nMine.\n=======\nTheirs.\n>>>>>>> branch\n';

  it('are never written over, and what was typed meanwhile is kept', async () => {
    const { app, doc } = await opened('Base.\n\nOther.\n');
    await app.write('a.md', conflicted);
    await until('the conflict', () => doc.meta.get('conflict') === true);
    doc.type('Other.', '!');
    await doc.sync();
    await pause(1000);
    expect(await app.read('a.md')).toBe(conflicted);
    await app.write('a.md', 'Theirs.\n\nOther.\n');
    await until('the end of the conflict', () => doc.meta.get('conflict') === false);
    expect(doc.markdown()).toBe('Theirs.\n\nOther.!\n');
  });

  it('can go back to the text from before them', async () => {
    const { app, doc } = await opened('Base.\n');
    await app.write('a.md', conflicted);
    await until('the conflict', () => doc.meta.get('conflict') === true);
    await app.write('a.md', 'Base.\n');
    await until('the end of the conflict', () => doc.meta.get('conflict') === false);
    doc.type('Base.', ' More.');
    await doc.flush();
    expect(await app.read('a.md')).toBe('Base. More.\n');
  });

  it('are found with any line ends, but not in code', async () => {
    const crlf = await opened(conflicted.replaceAll('\n', '\r\n'));
    expect(crlf.doc.meta.get('conflict')).toBe(true);
    const code = await opened(`\`\`\`diff\n${conflicted}\`\`\`\n`);
    expect(code.doc.meta.get('conflict')).toBeFalsy();
  });
});

describe('where the files go', () => {
  it('is never outside the folder, through a link', async () => {
    const outside = await folder('outside');
    await writeFile(join(outside, 'x.md'), '# X\n');
    const app = await make();
    await symlink(outside, join(app.root, 'link'), 'junction');
    await expect(app.tools.openDoc({ path: 'link/x.md' })).rejects.toThrow();
    await expect(app.tools.openDoc({ path: 'link/new.md' })).rejects.toThrow();
    expect(existsSync(join(outside, 'new.md'))).toBe(false);
  });

  it('differs for the side files of a .md and a .markdown file', async () => {
    const app = await make({ 'a.md': 'One.\n', 'a.markdown': 'One.\n' });
    for (const path of ['a.md', 'a.markdown'])
      await app.tools.comment({ path, find: 'One', body: path });
    await (await app.open('a.md')).flush();
    await (await app.open('a.markdown')).flush();
    const folders = (await readdir(app.root)).filter((name) => name.endsWith('.canvas'));
    expect(folders).toHaveLength(2);
  });
});
