import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { make, until, type App } from './app.js';

const path = 'docs/plan.md';
const DOC = `# Launch plan

We ship on Friday, after the **security review**.

The team meets every morning at nine to look at what is open.

- Write the notes
- Tell the support desk
- Turn it on

| Step | Owner |
| --- | --- |
| Build | Ana |
| Test | Ben |

## Risks

The vendor may be late. We have a spare.
`;

/** One of everything that a document can have. */
const EVERYTHING = `---
title: Everything
---

# Everything 1 & 2 <three>

Text with **bold**, *italic*, ~~struck~~, \`code\`, ==marked==, a [link](https://example.com/a?b=1&c=2), a [local link](#lists) and math $a^2 + b^2$ in it.[^1]
A second line  
and a hard break. Tabs	and "quotes" — dashes… and emoji 👩‍🚀 end.

> A quote with **two** paragraphs.
>
> - and a list
> - in it

> [!NOTE] A title
> The callout says so.
>
> Twice.

## Lists

1. One
2. Two
   - Two a
     - deep
   - Two b

   More of two.
3. Three

- [ ] open
- [x] done

- loose

- items

| A | B **b** | C |
| :-- | --: | --- |
| 1 | \`2\` | |
| $x$ | [l](https://example.com) | three words here |

\`\`\`ts
const a = 1;

function b() {}
\`\`\`

$$
e = mc^2
$$

<details>
<summary>More</summary>

Hidden **words** here.

</details>

---

Same line.

Same line.

A <kbd>K</kbd> key, H<sub>2</sub>O and a footnote again[^long].

\`\`\`chart
type: bar
x: month
y: sales

month,sales
Jan,1
Feb,2
\`\`\`

:::chart{type=bar title="Sales" lines="4: Goal"}
\`\`\`csv
month,sales
Jan,1
Feb,2
\`\`\`
:::

:::chart{type=line title="With a note" notes="Feb: Better"}
\`\`\`csv
month,sales
Jan,1
Feb,2
\`\`\`
:::

###### Small heading

Last one.

[^1]: The note with *italic*.
[^long]: Another note.

    With two paragraphs.
`;

const by = (name: string, at = '2026-12-28T10:00:00Z') =>
  `w:id="9${Math.floor(Math.random() * 1e6)}" w:author="${name}" w:date="${at}"`;
const text = (words: string, props = '') =>
  `<w:r>${props}<w:t xml:space="preserve">${words}</w:t></w:r>`;
const ins = (words: string, name = 'Sam', props = '') =>
  `<w:ins ${by(name)}>${text(words, props)}</w:ins>`;
const del = (words: string, name = 'Sam') =>
  `<w:del ${by(name)}><w:r><w:delText xml:space="preserve">${words}</w:delText></w:r></w:del>`;
/** The end of a paragraph that comes or goes. */
const end = (kind: 'ins' | 'del', name = 'Sam') => `<w:rPr><w:${kind} ${by(name)}/></w:rPr>`;

/** The Word file of the document, changed the way Word writes it. */
class Copy {
  private constructor(
    private readonly app: App,
    readonly files: Record<string, Uint8Array>,
  ) {}

  static async of(app: App, args: Record<string, unknown> = {}): Promise<Copy> {
    await app.tools.export({ path, format: 'docx', ...args });
    const file = await readFile(join(app.root, 'docs/plan.canvas/exports/plan.docx'));
    return new Copy(app, unzipSync(new Uint8Array(file)));
  }

  part(name: string): string {
    return strFromU8(this.files[`word/${name}`]!);
  }

  write(name: string, xml: string): this {
    this.files[`word/${name}`] = strToU8(xml);
    return this;
  }

  /** Something else in place of some words, which are in one run without a look of its own. */
  swap(words: string, xml: string): this {
    const body = this.part('document.xml');
    expect(body.split(words)).toHaveLength(2);
    const [before, after] = body.split(words) as [string, string];
    expect(before.endsWith('">') || !/<[^>]*$/.test(before)).toBe(true);
    return this.write(
      'document.xml',
      `${before}</w:t></w:r>${xml}<w:r><w:t xml:space="preserve">${after}`,
    );
  }

  /** A paragraph by some of its words, and what becomes of it. */
  para(words: string, change: (xml: string) => string): this {
    const body = this.part('document.xml');
    const at = body.indexOf(words);
    expect(at).toBeGreaterThan(0);
    const from = Math.max(body.lastIndexOf('<w:p>', at), body.lastIndexOf('<w:p ', at));
    const to = body.indexOf('</w:p>', at) + 6;
    return this.write(
      'document.xml',
      body.slice(0, from) + change(body.slice(from, to)) + body.slice(to),
    );
  }

  /** Tracks the end of a paragraph. */
  end(words: string, kind: 'ins' | 'del'): this {
    return this.para(words, (xml) =>
      xml.includes('<w:pPr>')
        ? xml.replace('</w:pPr>', `${end(kind)}</w:pPr>`)
        : xml.replace('<w:p>', `<w:p><w:pPr>${end(kind)}</w:pPr>`),
    );
  }

  /** Takes all text of a paragraph out, tracked. */
  gone(words: string): this {
    return this.para(words, (xml) =>
      xml
        .replaceAll(/<w:r>.*?<\/w:r>/gs, (run) => `<w:del ${by('Sam')}>${run}</w:del>`)
        .replaceAll('<w:t ', '<w:delText ')
        .replaceAll('</w:t>', '</w:delText>'),
    ).end(words, 'del');
  }

  async back(): Promise<Awaited<ReturnType<App['tools']['importReview']>>> {
    await writeFile(join(this.app.root, 'back.docx'), zipSync(this.files));
    return this.app.tools.importReview({ path, file: 'back.docx' });
  }
}

/** The text with its open suggestions: `{-old-}{+new+}`. */
async function shown(app: App): Promise<string> {
  const out: string[] = [];
  (await app.open(path)).pm().descendants((node) => {
    if (!node.isTextblock) return true;
    let line = '';
    node.forEach((child) => {
      const mark = child.marks.find((m) => m.type.name.startsWith('suggestion'));
      const words = child.isText ? child.text! : '*';
      if (!mark) line += words;
      else line += mark.type.name === 'suggestionInsert' ? `{+${words}+}` : `{-${words}-}`;
    });
    out.push(line);
    return false;
  });
  return out.join('\n');
}

async function settled(app: App, action: 'accept' | 'reject'): Promise<string> {
  await app.tools.settle({ path, action });
  await (await app.open(path)).flush();
  return app.read(path);
}

const run = promisify(execFile);
const hasOffice = () =>
  run('soffice', ['--version']).then(
    () => true,
    () => false,
  );

/** Opens a Word file in another word processor and saves it in `saved/`. */
async function office(app: App, file: string): Promise<void> {
  await run('soffice', [
    `-env:UserInstallation=file://${app.root}/office`,
    ...['--headless', '--convert-to', 'docx:MS Word 2007 XML', '--outdir', join(app.root, 'saved')],
    join(app.root, file),
  ]);
}

describe('a Word copy that comes back', () => {
  it('brings changed words as suggestions of who made them, once', async () => {
    const app = await make({ [path]: DOC });
    const copy = await Copy.of(app);
    copy.swap('Friday', del('Friday') + ins('Monday'));
    copy.swap('every morning ', del('every morning ', 'Kim'));
    copy.swap('Ben', del('Ben', 'Kim') + ins('Bea', 'Kim'));
    const first = await copy.back();
    expect(first.summary).toMatchObject({ suggestions: 3, newThreads: 0, notPlaced: 0 });
    expect(first.text).toContain('3 suggestions by Sam and Kim');
    const now = await shown(app);
    expect(now).toContain('We ship on {-Friday-}{+Monday+}, after');
    expect(now).toContain('The team meets {-every morning -}at nine');
    expect(now).toContain('{-Ben-}{+Bea+}');
    const about = [...(await app.open(path)).suggestions.values()];
    expect(about.map((s) => s.author.name).sort()).toEqual(['Kim', 'Kim', 'Sam']);
    expect(about[0]!.createdAt).toBe('2026-12-28T10:00:00Z');

    const second = await copy.back();
    expect(second.summary).toMatchObject({ suggestions: 0, known: 3, notPlaced: 0 });
    // Not after a decision either.
    expect(await settled(app, 'reject')).toBe(DOC);
    expect((await copy.back()).summary).toMatchObject({ suggestions: 0, known: 3, notPlaced: 0 });
  });

  it('changes nothing when nothing changed in Word', async () => {
    const app = await make({ [path]: DOC });
    const r = await (await Copy.of(app)).back();
    expect(r.text).toContain('Nothing in it was changed.');
    expect(await shown(app)).not.toContain('{');
  });

  it('keeps the look of new words, and the look around them', async () => {
    const app = await make({ [path]: DOC });
    const copy = await Copy.of(app);
    copy.swap(
      'a spare',
      del('a spare') + ins('two ') + ins('spares', 'Sam', '<w:rPr><w:b/></w:rPr>'),
    );
    copy.para('security review', (xml) =>
      xml.replace(
        /(<w:rPr>(?:(?!<\/w:rPr>).)*<\/w:rPr>)<w:t[^>]*>security review<\/w:t><\/w:r>/s,
        (run, props: string) => `${run}${ins(' and tests', 'Sam', props)}`,
      ),
    );
    await copy.back();
    const file = await settled(app, 'accept');
    expect(file).toContain('We have two **spares**.');
    expect(file).toContain('after the **security review and tests**.');
  });

  it('brings new paragraphs, headings and items', async () => {
    const app = await make({ [path]: DOC });
    const copy = await Copy.of(app);
    // Enter at the end of a paragraph: that end is new, and the new paragraph has the old one.
    copy
      .end('We ship on', 'ins')
      .para('We ship on', (xml) => `${xml}<w:p>${ins('Nobody works that weekend.')}</w:p>`);
    copy.para('Tell the support desk', (xml) => {
      const about = /<w:pPr>.*?<\/w:pPr>/s.exec(xml)![0];
      const mark = about.replace('</w:pPr>', `${end('ins')}</w:pPr>`);
      return `${xml.replace(about, mark)}<w:p>${about}${ins('Call the vendor')}</w:p>`;
    });
    copy
      .end('The vendor may', 'ins')
      .para(
        'The vendor may',
        (xml) =>
          `${xml}<w:p><w:pPr><w:pStyle w:val="Heading2"/>${end('ins')}</w:pPr>${ins('Costs')}</w:p><w:p>${ins('None so far.')}</w:p>`,
      );
    const r = await copy.back();
    expect(r.summary).toMatchObject({ suggestions: 3, notPlaced: 0 });
    const accepted = await settled(app, 'accept');
    expect(accepted).toBe(
      DOC.replace('review**.\n', 'review**.\n\nNobody works that weekend.\n')
        .replace('desk\n', 'desk\n- Call the vendor\n')
        .concat('\n## Costs\n\nNone so far.\n'),
    );
  });

  it('takes out paragraphs and items that were deleted', async () => {
    const app = await make({ [path]: DOC });
    const copy = (await Copy.of(app)).gone('The team meets').gone('Tell the support desk');
    expect((await copy.back()).summary).toMatchObject({ suggestions: 2, notPlaced: 0 });
    const app2 = await make({ [path]: DOC });
    expect(await settled(app, 'accept')).toBe(
      DOC.replace(/The team meets.*\n\n/, '').replace('- Tell the support desk\n', ''),
    );
    const again = (await Copy.of(app2)).gone('The team meets').gone('Tell the support desk');
    await again.back();
    expect(await settled(app2, 'reject')).toBe(DOC);
  });

  it('splits and joins paragraphs, with what else changed in them', async () => {
    const app = await make({ [path]: DOC });
    const copy = await Copy.of(app);
    copy.swap('We have', '@@');
    copy.para('The vendor may', (xml) => {
      const [first, rest] = xml.split('@@') as [string, string];
      return `${first}</w:p><w:p>${text('We have')}${rest}`;
    });
    copy.end('The vendor may', 'ins');
    copy.end('We ship on', 'del').swap('Friday', del('Friday') + ins('Monday'));
    const r = await copy.back();
    expect(r.summary).toMatchObject({ suggestions: 2, notPlaced: 0 });
    expect(await settled(app, 'accept')).toBe(
      DOC.replace('Friday', 'Monday')
        .replace('review**.\n\nThe team', 'review**.The team')
        .replace('late. We', 'late. \n\nWe')
        .replace('late. \n', 'late.\n'),
    );
    const app2 = await make({ [path]: DOC });
    const other = (await Copy.of(app2)).end('We ship on', 'del');
    await other.back();
    expect(await settled(app2, 'reject')).toBe(DOC);
  });

  it('finds changes that were not tracked, while the doc is as it was sent', async () => {
    const app = await make({ [path]: DOC });
    const copy = await Copy.of(app);
    copy.write('document.xml', copy.part('document.xml').replace('Friday', 'next Monday'));
    copy.para('The team meets', () => '');
    copy.para('The vendor may', (xml) => `${xml}<w:p>${text('And a second one.')}</w:p>`);
    const r = await copy.back();
    expect(r.summary).toMatchObject({ suggestions: 3, notPlaced: 0 });
    expect(await settled(app, 'accept')).toBe(
      DOC.replace('Friday', 'next Monday')
        .replace(/The team meets.*\n\n/, '')
        .concat('\nAnd a second one.\n'),
    );
  });

  it('puts changes in the doc as it is now, and tells of those that no longer fit', async () => {
    const app = await make({ [path]: DOC });
    const copy = await Copy.of(app);
    await app.open(path);
    await writeFile(
      join(app.root, path),
      DOC.replace('We ship', 'Good news. We ship').replace(
        'The vendor may be late.',
        'All parts are here.',
      ),
    );
    await until('the change on the disk', async () => (await shown(app)).includes('Good news'));
    copy.swap('Friday', del('Friday') + ins('Monday'));
    copy.swap('may be late', del('may be late') + ins('was late'));
    const r = await copy.back();
    expect(r.summary).toMatchObject({ suggestions: 1, notPlaced: 1 });
    expect(r.text).toContain('- Sam changed "may be late" to "was late"');
    expect(await shown(app)).toContain('Good news. We ship on {-Friday-}{+Monday+}');
  });

  it('knows the suggestions that it was sent with', async () => {
    const app = await make({ [path]: DOC });
    await app.open(path);
    await app.tools.proposeEdit({
      path,
      find: 'Friday',
      replace: 'Thursday',
      reason: 'Sooner',
      mode: 'suggest',
    });
    const copy = await Copy.of(app, { suggestions: 'tracked' });
    expect((await copy.back()).text).toContain('Nothing in it was changed.');
    copy.swap('at nine', del('at nine') + ins('at ten'));
    expect((await copy.back()).summary).toMatchObject({ suggestions: 1, notPlaced: 0 });
    const now = await shown(app);
    expect(now).toContain('{-Friday-}{+Thursday+}');
    expect(now).toContain('{-at nine-}{+at ten+}');
  });

  it('brings comments, answers and resolved threads', async () => {
    const app = await make({ [path]: DOC });
    const doc = await app.open(path);
    for (const [quote, body] of [
      ['security review', 'Who does it?'],
      ['a spare', 'Is it tested?'],
    ])
      await app.tools.comment({ path, find: quote, body });
    const [one, two] = [...doc.threads.keys()];
    const copy = await Copy.of(app);
    const comment = (id: number, name: string, para: string, body: string) =>
      `<w:comment w:id="${id}" w:author="${name}" w:date="2026-12-28T11:00:00Z"><w:p w14:paraId="${para}">${text(body)}</w:p></w:comment>`;
    let n = 0;
    const paras = ['AA000001', 'AA000002'];
    const comments = copy
      .part('comments.xml')
      // Claude had this name in copies from before; it is the same comment.
      .replace('w:author="AI"', 'w:author="Claude"')
      .replaceAll(/<w:p(?: w14:paraId="[^"]*")?>/g, () => `<w:p w14:paraId="${paras[n++]}">`)
      .replace(
        '</w:comments>',
        `${comment(7, 'Sam', 'AA000003', 'Ana does.')}${comment(8, 'Kim', 'AA000004', 'Which morning?')}${comment(9, 'Sam', 'AA000005', 'All of them.')}</w:comments>`,
      );
    expect(n).toBe(2);
    expect(comments).toMatch(/w:author="Claude"[\s\S]*w:author="AI"/);
    copy.write('comments.xml', comments);
    const ex = (id: string, more = '') => `<w15:commentEx w15:paraId="${id}"${more}/>`;
    copy.write(
      'commentsExtended.xml',
      `<w15:commentsEx xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml">${ex('AA000001', ' w15:done="0"')}${ex('AA000002', ' w15:done="1"')}${ex('AA000003', ' w15:paraIdParent="AA000001"')}${ex('AA000004')}${ex('AA000005', ' w15:paraIdParent="AA000004"')}</w15:commentsEx>`,
    );
    copy.swap(
      'every morning',
      `<w:commentRangeStart w:id="8"/>${text('every morning')}<w:commentRangeEnd w:id="8"/><w:r><w:commentReference w:id="8"/></w:r>`,
    );
    const r = await copy.back();
    expect(r.summary).toMatchObject({
      newThreads: 1,
      replies: 2,
      statusChanged: 1,
      suggestions: 0,
    });
    const said = (id: string) =>
      doc.threads.get(id)!.comments.map((c) => `${c.author.name}: ${c.body}`);
    expect(said(one!)).toEqual(['AI: Who does it?', 'Sam: Ana does.']);
    expect(doc.threads.get(two!)!.status).toBe('resolved');
    const added = [...doc.threads.keys()].find((id) => id !== one && id !== two)!;
    expect(said(added)).toEqual(['Kim: Which morning?', 'Sam: All of them.']);
    let on = '';
    doc.pm().descendants((node) => {
      if (node.marks.some((m) => m.type.name === 'comment' && m.attrs.id === added))
        on += node.text;
    });
    expect(on).toBe('every morning');
    expect((await copy.back()).summary).toMatchObject({
      newThreads: 0,
      replies: 0,
      statusChanged: 0,
    });
  });

  it('knows a copy without our bookmarks by its text, and refuses another document', async () => {
    const app = await make({ [path]: DOC, 'docs/other.md': '# Lunch\n\nSoup, bread and salad.\n' });
    const copy = await Copy.of(app);
    copy.swap('Friday', del('Friday') + ins('Monday'));
    const body = copy.part('document.xml');
    copy.write('document.xml', body.replaceAll(/<w:bookmark(Start|End)[^>]*>/g, ''));
    expect((await copy.back()).summary).toMatchObject({ suggestions: 1, notPlaced: 0 });
    expect(await shown(app)).toContain('We ship on {-Friday-}{+Monday+}');
    const other = app.tools.importReview({ path: 'docs/other.md', file: 'back.docx' });
    await expect(other).rejects.toThrow(
      'None of the text of this Word document is in docs/other.md',
    );
    await writeFile(join(app.root, 'bad.docx'), 'no zip');
    await expect(app.tools.importReview({ path, file: 'bad.docx' })).rejects.toThrow(
      'not a Word document',
    );
  });

  it('moves a paragraph, and keeps the order of new ones', async () => {
    const app = await make({ [path]: DOC });
    const copy = await Copy.of(app);
    const line = 'The team meets every morning at nine to look at what is open.';
    copy.gone('The team meets');
    copy
      .end('The vendor may', 'ins')
      .para('The vendor may', (xml) => `${xml}<w:p>${ins(line)}</w:p>`);
    // Two people, and an empty line between what one of them wrote.
    const empty = `<w:p><w:pPr>${end('ins')}</w:pPr></w:p>`;
    const para = (words: string, name = 'Sam') =>
      `<w:p><w:pPr>${end('ins', name)}</w:pPr>${ins(words, name)}</w:p>`;
    copy
      .end('We ship on', 'ins')
      .para(
        'We ship on',
        (xml) =>
          `${xml}${para('One.')}${empty}${para('Two.')}${para('Three.', 'Kim')}<w:p>${ins('Four.')}</w:p>`,
      );
    const r = await copy.back();
    expect(r.summary).toMatchObject({ notPlaced: 0, known: 0 });
    expect(await settled(app, 'accept')).toBe(
      DOC.replace(`${line}\n`, 'One.\n\nTwo.\n\nThree.\n\nFour.\n').concat(`\n${line}\n`),
    );
  });

  it('never deletes what was written after the copy was made', async () => {
    const app = await make({ [path]: DOC });
    const copy = await Copy.of(app);
    await app.open(path);
    await writeFile(
      join(app.root, path),
      DOC.replace('is open.\n', 'is open.\n\nA line of today.\n'),
    );
    await until('the change on the disk', async () => (await shown(app)).includes('of today'));
    await app.tools.proposeEdit({
      path,
      find: 'be late',
      replace: 'be very late',
      reason: 'So it is',
      mode: 'direct',
    });
    copy.para('The team meets', () => '').para('The vendor may', () => '');
    const r = await copy.back();
    expect(r.summary).toMatchObject({ suggestions: 1, notPlaced: 1 });
    expect(r.text).toContain('The vendor may be very late.');
    const now = await shown(app);
    expect(now).toContain('{-The team meets every morning at nine to look at what is open.-}');
    expect(now).toContain('\nA line of today.\n');
  });

  it('changes tasks and code, tracked or not', async () => {
    const doc = '# Steps\n\n- [ ] Call Ana\n- [x] Pack\n\n```sh\na = 1\nb = 2\nc = 3\n```\n';
    const app = await make({ [path]: doc });
    const copy = await Copy.of(app);
    copy.write('document.xml', copy.part('document.xml').replace('Call Ana', 'Call Ben'));
    copy.end('Pack', 'ins').para('Pack', (xml) => {
      const about = /<w:pPr>.*?<\/w:pPr>/s.exec(xml)![0].replace(/<w:rPr>.*?<\/w:rPr>/s, '');
      return `${xml}<w:p>${about}${ins('Go')}</w:p>`;
    });
    copy.para('b = 2', (xml) => xml.replace('b = 2', 'b = 22'));
    const r = await copy.back();
    expect(r.summary).toMatchObject({ suggestions: 3, notPlaced: 0 });
    const want = doc
      .replace('Ana', 'Ben')
      .replace('Pack\n', 'Pack\n- [ ] Go\n')
      .replace('b = 2', 'b = 22');
    expect(await settled(app, 'accept')).toBe(want);

    const app2 = await make({ [path]: doc });
    const other = await Copy.of(app2);
    const body = other.part('document.xml');
    const line = /<w:r>(?:(?!<\/w:r>).)*b = 2(?:(?!<\/w:r>).)*<\/w:r>/s.exec(body)![0];
    const props = /<w:rPr>.*?<\/w:rPr>/s.exec(line)![0];
    const code = (words: string) => `<w:r>${props}<w:t xml:space="preserve">${words}</w:t></w:r>`;
    const br = `<w:r>${props}<w:br/></w:r>`;
    other.write(
      'document.xml',
      body.replace(
        /(<w:r>(?:(?!<\/w:r>).)*a = 1.*c = 3(?:(?!<\/w:r>).)*<\/w:r>)/s,
        `${code('a = 1')}<w:del ${by('Sam')}>${br}${code('b = 2').replaceAll('w:t', 'w:delText')}</w:del>${br}${code('c = 3')}<w:ins ${by('Sam')}>${br}${code('d = 4')}</w:ins>`,
      ),
    );
    expect((await other.back()).summary).toMatchObject({ notPlaced: 0 });
    expect(await settled(app2, 'accept')).toBe(
      doc.replace('b = 2\n', '').replace('c = 3\n', 'c = 3\nd = 4\n'),
    );
  });

  it('keeps a heading when the empty line before it goes', async () => {
    const app = await make({ [path]: DOC });
    const copy = await Copy.of(app);
    const body = copy.part('document.xml');
    const at = body.indexOf('</w:tbl>') + 8;
    const after = body
      .slice(at)
      .replace(/^<w:p\/>|^<w:p>/, (p) =>
        p === '<w:p/>'
          ? `<w:p><w:pPr>${end('del')}</w:pPr></w:p>`
          : `<w:p><w:pPr>${end('del')}</w:pPr>`,
      );
    copy.write('document.xml', body.slice(0, at) + after);
    await copy.back();
    expect(await settled(app, 'accept')).toBe(DOC);
  });

  it('leaves out what one person added and another one took out', async () => {
    const app = await make({ [path]: DOC });
    const copy = await Copy.of(app);
    copy.swap(
      'a spare',
      `${text('a ')}${ins('quick ')}<w:ins ${by('Sam')}>${del('brown ', 'Kim')}</w:ins>${ins('new ')}${text('spare')}`,
    );
    expect((await copy.back()).summary).toMatchObject({ suggestions: 1, notPlaced: 0 });
    expect(await settled(app, 'accept')).toContain('We have a quick new spare.');
  });

  it('answers the thread that is meant, and reads odd files', async () => {
    const app = await make({ [path]: DOC });
    const doc = await app.open(path);
    const add = async (find: string) => {
      const before = new Set(doc.threads.keys());
      await app.tools.comment({ path, find, body: 'Please check' });
      return [...doc.threads.keys()].find((id) => !before.has(id))!;
    };
    const old = await add('a spare');
    await app.tools.resolve({ path, threadId: old });
    const open = await add('security review');
    const copy = await Copy.of(app);
    const comment = (id: number, para: string, date: string, body: string) =>
      `<w:comment w:id="${id}" w:author="Sam" w:date="${date}"><w:p w14:paraId="${para}">${text(body)}</w:p></w:comment>`;
    copy.write(
      'comments.xml',
      copy
        .part('comments.xml')
        .replace(/<w:p(?: w14:paraId="[^"]*")?>/, '<w:p w14:paraId="AA000001">')
        .replace(
          '</w:comments>',
          `${comment(8, 'AA000002', '0000-00-00T00:00:00Z', 'Done.')}</w:comments>`,
        ),
    );
    copy.write(
      'commentsExtended.xml',
      '<w15:commentsEx xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"><w15:commentEx w15:paraId="AA000001"/><w15:commentEx w15:paraId="AA000002" w15:paraIdParent="AA000001"/></w15:commentsEx>',
    );
    // The way Word in a browser names the main part.
    copy.files['word/document2.xml'] = copy.files['word/document.xml']!;
    copy.files['word/_rels/document2.xml.rels'] = copy.files['word/_rels/document.xml.rels']!;
    delete copy.files['word/document.xml'];
    const rels = strFromU8(copy.files['_rels/.rels']!);
    copy.files['_rels/.rels'] = strToU8(rels.replace('word/document.xml', 'word/document2.xml'));
    expect((await copy.back()).summary).toMatchObject({ newThreads: 0, replies: 1 });
    expect(doc.threads.get(open)!.comments).toHaveLength(2);
    expect(doc.threads.get(old)!.comments).toHaveLength(1);
    expect((await copy.back()).summary).toMatchObject({ newThreads: 0, replies: 0 });
  });

  it('refuses a file that nests without end', async () => {
    const app = await make({ [path]: DOC });
    const copy = await Copy.of(app);
    copy.write('document.xml', '<a>/>'.repeat(200_000));
    await expect(copy.back()).rejects.toThrow('not a Word document');
  });

  it('sees no change in any kind of block, also after another program saved it', async () => {
    const app = await make({ [path]: EVERYTHING });
    const copy = await Copy.of(app, { anyway: true });
    // Word draws the first chart itself, and the one with a note is a picture.
    const charts = Object.keys(copy.files).filter((name) => /charts\/chart\d+\.xml$/.test(name));
    expect(charts).toEqual(['word/charts/chart1.xml']);
    expect(strFromU8(copy.files[charts[0]!]!)).toContain('Goal: 4');
    expect((await copy.back()).text).toContain('Nothing in it was changed.');
    if (!(await hasOffice())) return;
    await office(app, 'back.docx');
    const r = await app.tools.importReview({ path, file: 'saved/back.docx' });
    expect(r.text).toContain('Nothing in it was changed.');
  }, 120_000);

  it('tells the rows of a chart that somebody changed in Word', async () => {
    const app = await make({ [path]: EVERYTHING });
    const copy = await Copy.of(app, { anyway: true });
    const part = 'word/charts/chart1.xml';
    const chart = strFromU8(copy.files[part]!);
    const own = '<c:pt idx="1"><c:v>2</c:v></c:pt>';
    expect(chart).toContain(own);
    copy.files[part] = strToU8(chart.replace(own, own.replace('>2<', '>21.5<')));
    const { text } = await copy.back();
    expect(text).toContain('changed the rows of the chart "Sales" in Word');
    expect(text).toContain('\n,sales,Goal: 4\nJan,1,4\nFeb,21.5,4');
    expect(text).not.toContain('Nothing in it was changed');
  });

  it('comes back whole after another program saved it', async (ctx) => {
    if (!(await hasOffice())) ctx.skip();
    const app = await make({ [path]: DOC });
    const copy = await Copy.of(app);
    copy.swap('Friday', del('Friday') + ins('Monday'));
    copy.gone('Tell the support desk');
    copy
      .end('We ship on', 'ins')
      .para('We ship on', (xml) => `${xml}<w:p>${ins('Nobody works that weekend.')}</w:p>`);
    await writeFile(join(app.root, 'sent.docx'), zipSync(copy.files));
    await office(app, 'sent.docx');
    const r = await app.tools.importReview({ path, file: 'saved/sent.docx' });
    expect(r.summary).toMatchObject({ suggestions: 3, notPlaced: 0 });
    expect(await settled(app, 'accept')).toBe(
      DOC.replace('Friday', 'Monday')
        .replace('review**.\n', 'review**.\n\nNobody works that weekend.\n')
        .replace('- Tell the support desk\n', ''),
    );
  }, 120_000);
});
