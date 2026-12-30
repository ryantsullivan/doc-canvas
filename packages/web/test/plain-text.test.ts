import { Fragment } from '@tiptap/pm/model';
import { describe, expect, it } from 'vitest';
import { docSchema, parseMarkdown } from '@doc-canvas/core';
import { plainText } from '../src/features/navigation/clipboard/plainText';

const docOf = (md: string) => docSchema().nodeFromJSON(parseMarkdown(md).doc);

describe('copied as plain text', () => {
  it.each([
    [
      'inline signs',
      'Some **bold**, _slanted_ and `code` in a [link](https://a.example).\n',
      'Some bold, slanted and code in a link.',
    ],
    ['blocks', '## Goals\n\nShip it.\n\n> Said once.\n', 'Goals\n\nShip it.\n\nSaid once.'],
    [
      'lists',
      'Then:\n\n- One\n  1. Inner\n  2. Next\n- Two\n',
      'Then:\n\n- One\n  1. Inner\n  2. Next\n- Two',
    ],
    ['tasks', '- [ ] Open\n- [x] Done\n', '[ ] Open\n[x] Done'],
    ['tables', '| A | B |\n| --- | --- |\n| 1 | **2** |\n', 'A\tB\n1\t2'],
    ['code', '```js\nconst a = 1;\nb();\n```\n\nEnd.\n', 'const a = 1;\nb();\n\nEnd.'],
    [
      'links and pictures kept as they are',
      'See [the guide][g] now <kbd>K</kbd> ![alt](x.png) end.\n\n[g]: https://a.example\n',
      'See the guide now K alt end.\n\n[g]: https://a.example',
    ],
    ['a picture with no words', 'Look:\n\n![](assets/red.png)\n', 'Look:\n\nassets/red.png'],
  ])('%s', (_name, md, text) => expect(plainText(docOf(md).content)).toBe(text));

  it('some cells of a table keep their tabs', () => {
    const table = docOf('| A | B | C |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n').firstChild!;
    const rows = table.children.map((row) =>
      row.cut(0, row.content.size - row.lastChild!.nodeSize),
    );
    expect(plainText(Fragment.from(rows))).toBe('A\tB\n1\t2');
  });

  it('words out of one item come without its bullet', () => {
    const doc = docOf('- One thing\n- Two\n');
    expect(plainText(doc.slice(3, 6, true).content)).toBe('One');
  });
});
