import { describe, expect, it } from 'vitest';
import { parseMarkdown, type CommentThread, type PMNode } from '@doc-canvas/core';
import { check, findSecrets, headingSlugs, redactText, type CheckInput } from '../src/index.js';

const files = new Set([
  'docs/prd.md',
  'docs/other.md',
  'docs/img/flow.png',
  'README.md',
  'data/q.csv',
]);
const anchors: Record<string, string[]> = { 'docs/other.md': ['risks', 'open-questions'] };

function run(md: string, extra: Partial<CheckInput> = {}) {
  const { doc, frontmatter } = parseMarkdown(md);
  return check({
    doc,
    frontmatter,
    path: 'docs/prd.md',
    exists: (p) => files.has(p),
    anchorsOf: (p) => anchors[p],
    ...extra,
  });
}

const rules = (md: string, extra?: Partial<CheckInput>) =>
  run(md, extra).findings.map((f) => `${f.rule}:${f.target ?? f.quote}`);

describe('check: links', () => {
  it('passes a clean doc', () => {
    const r = run(
      '# PRD\n\n## Risks\n\nSee [other](other.md#risks), [readme](../README.md), [top](#prd), ' +
        '[site](https://example.com) and ![Flow](img/flow.png).\n',
    );
    expect(r.findings).toEqual([]);
    expect(r).toMatchObject({ ok: true, summary: 'No problems found' });
  });

  it('reports missing files, missing anchors and links that leave the repo', () => {
    expect(
      rules(
        '# PRD\n\n[a](missing.md) [b](other.md#nope) [c](#nowhere) [d](../../etc/passwd) [e](/README.md)\n',
      ),
    ).toEqual([
      'broken-link:missing.md',
      'broken-link:other.md#nope',
      'broken-link:#nowhere',
      'broken-link:../../etc/passwd',
    ]);
  });

  it('decodes escapes and ignores query strings', () => {
    files.add('docs/my file.md');
    expect(rules('[a](my%20file.md?plain=1)\n')).toEqual([]);
  });

  it('checks a link split by other marks once, with its whole text', () => {
    const r = run('[**bold** and plain](gone.md)\n');
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ quote: 'bold and plain', at: [0] });
  });

  it('skips existence when no file lookup is given', () => {
    const { doc } = parseMarkdown('[a](missing.md)\n');
    expect(check({ doc, path: 'docs/prd.md' }).findings).toEqual([]);
  });

  it('checks chart sources and raw inline images', () => {
    expect(
      rules(
        ':::chart{type=bar x=a y=b src=../data/none.csv}\n:::\n\nAn inline ![](pic.png) image.\n',
      ),
    ).toEqual(['broken-link:../data/none.csv', 'broken-link:pic.png', 'missing-alt:pic.png']);
  });

  it('flags links to files on this computer', () => {
    expect(rules('[log](file:///Users/ana/log.txt)\n')).toEqual([
      'local-path:file:///Users/ana/log.txt',
    ]);
  });
});

describe('check: alt text', () => {
  it('flags images and diagrams without alt text', () => {
    const r = run(
      '![](img/flow.png)\n\n:::diagram{id=flow}\n![](prd.canvas/diagrams/flow.svg)\n:::\n',
    );
    expect(r.findings.map((f) => f.rule)).toEqual(['broken-link', 'missing-alt', 'missing-alt']);
    expect(r.findings[1]!.message).toMatch(/no alt text/);
  });
});

describe('check: suggestions and comments', () => {
  const doc: PMNode = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Ship in ' },
          {
            type: 'text',
            text: 'March',
            marks: [
              { type: 'suggestionInsert', attrs: { id: 's1', reason: 'Matches the roadmap' } },
            ],
          },
          {
            type: 'text',
            text: 'May',
            marks: [
              { type: 'suggestionDelete', attrs: { id: 's1', reason: 'Matches the roadmap' } },
            ],
          },
        ],
      },
    ],
  };
  const thread = (status: 'open' | 'resolved'): CommentThread => ({
    id: 'c1',
    status,
    anchor: { quote: 'Ship', prefix: '', suffix: ' in' },
    comments: [
      {
        id: 'c1',
        threadId: 'c1',
        author: { kind: 'person', name: 'Ana' },
        body: 'Sure?',
        createdAt: '2026-12-20T00:00:00Z',
      },
    ],
  });

  it('counts each open suggestion once, from marks or metadata', () => {
    const r = check({
      doc,
      path: 'a.md',
      suggestions: [
        { id: 's1', author: { kind: 'claude', name: 'Claude' }, reason: '', createdAt: '' },
        { id: 's2', author: { kind: 'claude', name: 'Claude' }, reason: 'Tighter', createdAt: '' },
      ],
      threads: [thread('open'), { ...thread('resolved'), id: 'c2' }],
    });
    expect(r.findings.map((f) => f.rule)).toEqual([
      'open-suggestion',
      'open-suggestion',
      'open-comment',
    ]);
    expect(r.findings[1]!.message).toContain('(Matches the roadmap)');
    expect(r.findings[0]!.message).toContain('(Tighter)');
    expect(r.findings[2]).toMatchObject({ severity: 'info', quote: 'Ship' });
    expect(r).toMatchObject({ ok: true, summary: '2 warnings and 1 note' });
  });
});

describe('check: sources of facts', () => {
  const fact = { quote: '120 visits', prefix: '', suffix: '' };
  const { doc } = parseMarkdown('We had 120 visits.\n');

  it('warns of a source that changed, and mentions a fact without one', () => {
    const r = check({
      doc,
      path: 'a.md',
      facts: [
        { ...fact, id: 'f1', state: 'changed', source: { at: 'data/a.csv:3', words: 'May,120' } },
        { ...fact, id: 'f2', state: 'none' },
        { ...fact, id: 'f3', state: 'holds', source: { at: 'data/a.csv:3', words: 'May,120' } },
      ],
    });
    expect(r.findings.map((f) => [f.rule, f.severity, f.ref])).toEqual([
      ['changed-source', 'warning', 'f1'],
      ['no-source', 'info', 'f2'],
    ]);
  });

  it('finds a secret in the words of a source', () => {
    const words = 'postgres://app:hunter2secret@db.example/app';
    const r = check({
      doc,
      path: 'a.md',
      facts: [{ ...fact, id: 'f1', state: 'told', source: { at: 'the brief', words } }],
    });
    const at = 'https://app:hunter2secret@reports.example/q2';
    const address = check({
      doc,
      path: 'a.md',
      facts: [{ ...fact, id: 'f1', state: 'changed', source: { at } }],
    });
    expect(address.findings.map((f) => f.rule)).toEqual(['secret', 'changed-source']);
    expect(JSON.stringify(address)).not.toContain('hunter2secret');
    expect(r.findings.map((f) => f.rule)).toEqual(['secret']);
    expect(JSON.stringify(r)).not.toContain('hunter2secret');
  });
});

describe('check: secrets and local paths', () => {
  const samples: Record<string, string> = {
    'AWS access key': 'AKIAIOSFODNN7EXAMPL3',
    'GitHub token': 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8',
    'Anthropic API key': 'sk-ant-api03-' + 'AbCdEfGhIjKlMnOpQrStUv',
    'Slack token': 'xoxb-1234567890-abcdefghij',
    'Google API key': 'AIza' + 'SyA1234567890abcdefghijklmnopqrstuv',
    'Stripe key': 'sk_live_' + '4eC39HqLyjWDarjtT1zdp7dc',
    'JSON Web Token':
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
  };

  for (const [name, value] of Object.entries(samples)) {
    it(`finds a ${name}`, () => {
      const hits = findSecrets(`token: ${value} here`);
      expect(hits[0]).toMatchObject({ name, severity: 'error' });
      expect(hits[0]!.redacted).not.toContain(value.slice(6));
    });
  }

  it('finds private keys, passwords in URLs and credential assignments', () => {
    const r = run(
      '```\n-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ\n```\n\n' +
        'Connect to `postgres://app:s3cretPassw0rd@db.internal/app`.\n\n' +
        'Set `API_KEY=9f8e7d6c5b4a39281706`.\n',
    );
    expect(r.findings.map((f) => `${f.severity}: ${f.message}`)).toEqual([
      'error: This looks like a private key. Remove it before sharing the document.',
      'warning: This may be a password in a URL. Check it before sharing the document.',
      'warning: This may be a credential. Check it before sharing the document.',
    ]);
    expect(r.ok).toBe(false);
  });

  it('leaves placeholders and ordinary prose alone', () => {
    expect(
      rules(
        'Set `API_KEY=<your-key-here>` or `password: xxxxxxxxxxxxxx`. A sky-blue task list, ' +
          'the sk-learn docs and postgres://localhost/db are fine.\n',
      ),
    ).toEqual([]);
  });

  it('finds secrets in frontmatter, link targets, chart data and raw HTML', () => {
    const key = 'AKIAIOSFODNN7EXAMPL3';
    const r = run(
      `---\nkey: ${key}\n---\n\n[x](https://h.io/?k=${key})\n\n<div>${key}</div>\n\n` +
        `:::chart{type=bar x=a y=b}\n\`\`\`csv\na,b\n${key},1\n\`\`\`\n:::\n`,
    );
    expect(r.findings.filter((f) => f.rule === 'secret').map((f) => f.at)).toEqual([
      [],
      [0],
      [1],
      [2],
    ]);
    expect(r.findings.every((f) => !f.quote.includes(key))).toBe(true);
  });

  it('warns about absolute local paths in text and code', () => {
    expect(
      rules(
        'Logs are in /Users/ana/proj/log.txt, C:\\Users\\ana\\x.txt and `/home/dev/.cache`.\n\n' +
          'Relative docs/home/x and ~/notes are fine.\n',
      ),
    ).toEqual([
      'local-path:/Users/ana/proj/log.txt',
      'local-path:C:\\Users\\ana\\x.txt',
      'local-path:/home/dev/.cache',
    ]);
  });
});

describe('heading slugs', () => {
  it('match the git host, numbering repeats', () => {
    const { doc } = parseMarkdown('# Hello, World!\n\n## Hello, world\n\n## Q&A — 2027 plan\n');
    expect(headingSlugs(doc)).toEqual(['hello-world', 'hello-world-1', 'qa--2027-plan']);
  });
});

describe('check: review fixes', () => {
  it('redacts secrets in every field of every finding', () => {
    const token = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
    const r = run(`[setup](missing.md?token=${token}) and ![](gone/${token}.png)\n`);
    expect(r.findings.length).toBeGreaterThan(2);
    expect(JSON.stringify(r.findings)).not.toContain(token.slice(4));
  });

  it('keeps separate findings that look alike', () => {
    const t1 = 'ghp_' + 'a'.repeat(36);
    const t2 = 'ghp_' + 'b'.repeat(36);
    const { doc } = parseMarkdown(`${t1} ${t2}\n`);
    const meta = (id: string) => ({
      id,
      author: { kind: 'claude' as const, name: 'Claude' },
      reason: '',
      createdAt: '',
    });
    const thread = (id: string): CommentThread => ({
      id,
      status: 'open',
      anchor: { quote: 'x', prefix: '', suffix: '' },
      comments: [],
    });
    const r = check({
      doc,
      path: 'a.md',
      suggestions: [meta('s2'), meta('s3')],
      threads: [thread('c1'), thread('c2')],
    });
    expect(r.findings.map((f) => f.ref ?? f.rule)).toEqual([
      'secret',
      'secret',
      's2',
      's3',
      'c1',
      'c2',
    ]);
  });

  it('treats documented example keys as placeholders', () => {
    expect(findSecrets('AKIAIOSFODNN7EXAMPLE and AKIAXXXXXXXXXXXXXXXX')).toEqual([]);
  });

  it('finds keys that end in punctuation characters', () => {
    const aws = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYzzzzzzzKE+';
    expect(findSecrets(`aws_secret_access_key = ${aws}\n`)[0]).toMatchObject({
      name: 'AWS secret key',
    });
    expect(findSecrets(`key AIza${'a'.repeat(34)}-\n`)[0]).toMatchObject({
      name: 'Google API key',
    });
  });

  it('checks images and links written as HTML or raw Markdown', () => {
    expect(
      rules(
        '<p><img src="missing.png"></p>\n\n<p><img alt="" src="img/flow.png"> <a href="nope.md">x</a></p>\n\n' +
          'A [ref link][r] and ![alt](img/flow.png).\n\n[r]: gone.md\n',
      ),
    ).toEqual([
      'broken-link:missing.png',
      'broken-link:nope.md',
      'broken-link:gone.md',
      'missing-alt:missing.png',
    ]);
  });

  it('scans alt text, titles and math for secrets', () => {
    const key = 'AKIAIOSFODNN7EXAMPL3';
    const r = run(`![key ${key}](img/flow.png)\n\n$$\n${key}\n$$\n\n[x](other.md "t ${key}")\n`);
    expect(r.findings.filter((f) => f.rule === 'secret').map((f) => f.at)).toEqual([[0], [1], [2]]);
  });

  it('flags Windows links written with forward slashes', () => {
    expect(rules('[log](C:/Users/ana/log.txt)\n')).toEqual(['local-path:C:/Users/ana/log.txt']);
  });

  it('slugs headings with raw HTML and numbered repeats as the git host does', () => {
    const { doc } = parseMarkdown('## H<sub>2</sub>O\n\n## Foo\n\n## Foo\n\n## Foo 1\n');
    expect(headingSlugs(doc)).toEqual(['h2o', 'foo', 'foo-1', 'foo-1-1']);
    expect(rules('## H<sub>2</sub>O\n\n[x](#h2o)\n')).toEqual([]);
  });
});

describe('check: second review', () => {
  it('redacts a URL password that repeats the user name', () => {
    expect(redactText('see postgres://postgres:postgres@db/app')).toBe(
      'see postgres://postgres:…@db/app',
    );
  });

  it('finds environment-style credential names', () => {
    const hits = findSecrets(
      'DB_PASSWORD=Zq8vR2mT9wLx4kPa\nOPENAI_API_KEY=abcd1234efgh5678ijkl\nCLIENT_SECRET=Zq8vR2mT9wLx4kPa',
    );
    expect(hits.map((h) => h.name)).toEqual(['credential', 'credential', 'credential']);
  });

  it('accepts anchors written as HTML ids, in either GitHub form', () => {
    expect(
      rules('<a id="appendix"></a>\n\n[see](#appendix) [also](#user-content-appendix)\n'),
    ).toEqual([]);
  });

  it('reports every kind of local path in a link as local', () => {
    expect(rules('![x](/var/folders/ab/x.png)\n')).toEqual(['local-path:/var/folders/ab/x.png']);
  });

  it('reads the real attribute, not a data- one', () => {
    expect(rules('<img data-src="gone.png" src="img/flow.png" alt="a">\n')).toEqual([]);
    expect(rules('<img data-alt="x" src="img/flow.png">\n')).toEqual(['missing-alt:img/flow.png']);
  });

  it('includes footnote labels in heading anchors', () => {
    const md = '## Risks[^1]\n\n[x](#risks1)\n\n[^1]: Note.\n';
    expect(rules(md)).toEqual([]);
  });
});

describe('check: third review', () => {
  it('redacts before clipping long quotes', () => {
    const token = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
    const thread: CommentThread = {
      id: 'c1',
      status: 'open',
      anchor: { quote: `Use this token for the deploy: ${token}`, prefix: '', suffix: '' },
      comments: [],
    };
    const { doc } = parseMarkdown('x\n');
    const r = check({ doc, path: 'a.md', threads: [thread] });
    expect(r.findings[0]!.quote).not.toContain('a1B2c3D4e5F6');
  });

  it('ignores script code and in-page anchors in embedded pages', () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        {
          type: 'embed',
          attrs: { html: '<script>handlers[name](event)</script><a href="#top">Top</a>', src: '' },
        },
      ],
    };
    expect(check({ doc, path: 'docs/prd.md', exists: () => false }).findings).toEqual([]);
  });

  it('uses the live headings for links to the doc itself', () => {
    expect(
      rules('## Open risks\n\n[x](prd.md#open-risks)\n', { anchorsOf: () => ['risks'] }),
    ).toEqual([]);
  });

  it('slugs reference links and images in headings by their rendered text', () => {
    const { doc } = parseMarkdown(
      '## See [docs][r] now\n\n## Logo ![l](img/flow.png)\n\n[r]: x.md\n',
    );
    expect(headingSlugs(doc)).toEqual(['see-docs-now', 'logo-']);
  });
});

describe('check: fourth review', () => {
  it('masks a secret in quotes cut away from its context', () => {
    const value = 'Zq8vR2mT9wLx4kPaQ7';
    const doc: PMNode = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'API_KEY=' },
            {
              type: 'text',
              text: value,
              marks: [{ type: 'suggestionInsert', attrs: { id: 's1' } }],
            },
          ],
        },
      ],
    };
    const r = check({ doc, path: 'a.md' });
    expect(r.findings.map((f) => f.rule)).toEqual(['secret', 'open-suggestion']);
    expect(JSON.stringify(r.findings)).not.toContain('R2mT9w');
  });

  it('hides the body of a private key', () => {
    const key =
      '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----';
    expect(redactText(`a ${key} b`)).toBe('a -----BEGIN PRIVATE KEY-----… b');
  });

  it('reports one secret once even when a link or math repeats it', () => {
    expect(rules('Use https://user:hunter2hunter2@host/x now\n')).toEqual(['secret:hunt…']);
    expect(rules('Key $AKIAIOSFODNN7EXAMPL3$ here\n')).toEqual(['secret:AKIA…']);
  });

  it('checks links to headings in a doc that is not saved yet', () => {
    const { doc } = parseMarkdown('## A\n\n[x](new.md#a) [y](new.md#b)\n');
    const r = check({ doc, path: 'docs/new.md', exists: () => false });
    expect(r.findings.map((f) => f.target)).toEqual(['new.md#b']);
  });

  it('treats a repo-root folder called home as a repo path', () => {
    files.add('home/index.md');
    expect(rules('[x](/home/index.md)\n')).toEqual([]);
    expect(rules('[x](/home/ana/notes.md)\n')).toEqual(['local-path:/home/ana/notes.md']);
  });
});

describe('check: fifth review', () => {
  it('reads a private key body only for being empty', () => {
    const key =
      '-----BEGIN RSA PRIVATE KEY-----\nMIIEyourAAKCAQEAxxxxdummy0123\n-----END RSA PRIVATE KEY-----';
    expect(findSecrets(key).map((h) => h.name)).toEqual(['private key']);
    expect(findSecrets('-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----')).toEqual([]);
  });

  it('finds environment variables named after keys and tokens', () => {
    const hits = findSecrets(
      'SECRET_KEY_BASE=Zq8vR2mT9wLx4kPaZq8v\nAPI_KEY_ID=Zq8vR2mT9wLx4kPa\nGITHUB_TOKEN=Zq8vR2mT9wLx4kPa\n' +
        'tokenizer = bert-base-uncased-model',
    );
    expect(hits).toHaveLength(3);
  });

  it('treats links to the repo root as present', () => {
    expect(rules('[root](../) [home](/)\n')).toEqual([]);
  });

  it('reports a local path in raw HTML once', () => {
    expect(rules('<p><img src="/Users/ana/x.png" alt="a"></p>\n').length).toBe(1);
    expect(rules('![a](/Users/ana/x.png) and [l](/Users/ana/y.md)\n').length).toBe(2);
  });

  it('masks only long runs of a secret, so other text stays readable', () => {
    const r = run(
      'Use postgres://admin:postgres-prod@db/app and [setup](postgres-setup-guide.md).\n',
    );
    const link = r.findings.find((f) => f.rule === 'broken-link')!;
    expect(link.target).toBe('postgres-setup-guide.md');
  });

  it('reads destinations in angle brackets whole', () => {
    files.add('docs/my file.md');
    expect(rules('[a][r] and [b](<my file.md>)\n\n[r]: <my file.md>\n')).toEqual([]);
  });
});

describe('check: sixth review', () => {
  it('masks a short URL password where it is, and leaves other words alone', () => {
    const r = run('Use postgres://u:pw12@db/x or [s](missing.md).\n');
    expect(r.findings.find((f) => f.rule === 'secret')!.quote).toBe('…');
    expect(r.findings.find((f) => f.target === 'missing.md')!.message).toBe(
      'The link points at docs/missing.md, which does not exist.',
    );
    const one = run('postgres://u:a@db/x [s](a.md) [g](postgres-setup.md)\n');
    expect(one.findings.map((f) => f.target)).toEqual(['a.md', 'postgres-setup.md', undefined]);
  });

  it('keeps a path in prose when a link elsewhere repeats it', () => {
    expect(rules('Paths: /home/ana/a.txt\n\nAgain [l](/home/ana/a.txt)\n')).toEqual([
      'local-path:/home/ana/a.txt',
      'local-path:/home/ana/a.txt',
    ]);
  });

  it('accepts links to folders when the lookup knows them', () => {
    files.add('docs');
    expect(rules('## Risks\n\n[y](./#risks) [z](../docs/)\n')).toEqual([]);
  });
});

describe('check: seventh review', () => {
  it('masks a piece of a secret held in its own text node', () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/' },
            {
              type: 'text',
              text: 'bPxRfiCYzzzzzzzKE+',
              marks: [{ type: 'suggestionInsert', attrs: { id: 's1' } }],
            },
          ],
        },
      ],
    };
    const r = check({ doc, path: 'a.md' });
    expect(JSON.stringify(r.findings)).not.toContain('bPxRfi');
  });

  it('does not garble the wording when the password is a common word', () => {
    const r = run('Use postgres://user:password@db/app\n');
    expect(r.findings[0]!.message).toBe(
      'This may be a password in a URL. Check it before sharing the document.',
    );
  });

  it('reports a frontmatter path even when a link repeats it', () => {
    expect(rules('---\nlogs: /home/ana/a.txt\n---\n\n[l](/home/ana/a.txt)\n')).toEqual([
      'local-path:/home/ana/a.txt',
      'local-path:/home/ana/a.txt',
    ]);
  });

  it('reports a Windows file URL once', () => {
    expect(rules('see file:///C:/Users/ana/x.txt\n')).toEqual([
      'local-path:file:///C:/Users/ana/x.txt',
    ]);
  });

  it('ignores markup inside HTML comments', () => {
    expect(rules('<!-- TODO: <img src="later.png"> -->\n')).toEqual([]);
  });
});

describe('check: eighth review', () => {
  it('masks a comment quote taken from inside a long key', () => {
    const body = Array.from(
      { length: 20 },
      (_, i) => `MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSj${i}`,
    ).join('\n');
    const { doc } = parseMarkdown(
      `\`\`\`\n-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----\n\`\`\`\n`,
    );
    const thread: CommentThread = {
      id: 'c1',
      status: 'open',
      anchor: { quote: body.slice(200, 300), prefix: '', suffix: '' },
      comments: [],
    };
    const r = check({ doc, path: 'a.md', threads: [thread] });
    const quote = r.findings.find((f) => f.rule === 'open-comment')!.quote;
    expect(quote).not.toMatch(/[A-Za-z0-9]{16}/);
  });

  it('names the drawing that a comment is on', () => {
    const part = { diagram: '', name: 'diagram', text: 'The new bed' };
    const thread: CommentThread = {
      id: 'c1',
      status: 'open',
      anchor: { quote: '\uFFFC', prefix: '', suffix: '', part },
      comments: [],
    };
    const { doc } = parseMarkdown('Text.\n');
    const r = check({ doc, path: 'a.md', threads: [thread] });
    expect(r.findings.find((f) => f.rule === 'open-comment')!.quote).toBe('The new bed');
  });

  it('leaves relative links in embedded pages to that page', () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        {
          type: 'embed',
          attrs: {
            html: '<a href="details.html">More</a><img src="file:///Users/a/x.png" alt="x">',
          },
        },
      ],
    };
    expect(
      check({ doc, path: 'docs/prd.md', exists: () => false }).findings.map((f) => f.rule),
    ).toEqual(['local-path']);
  });

  it('catches file links in any case', () => {
    expect(rules('[x](FILE:///Users/ana/x.txt)\n')).toEqual(['local-path:FILE:///Users/ana/x.txt']);
  });
});

describe('check: ninth review', () => {
  it('counts block suggestions held on the node', () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        {
          type: 'image',
          attrs: { src: 'x.png', alt: 'a', suggestion: { id: 's9', kind: 'insert' } },
        },
      ],
    };
    expect(check({ doc, path: 'a.md' }).findings.map((f) => f.ref)).toEqual(['s9']);
  });

  it('finds a URL password with no user name and skips template variables', () => {
    expect(findSecrets('redis://:p4ssw0rd123@cache.internal:6379')[0]).toMatchObject({
      name: 'password in a URL',
    });
    expect(findSecrets('postgres://user:${DB_PASS}@host/db')).toEqual([]);
  });
});

describe('check: tenth review', () => {
  it('treats sample tokens in setup guides as placeholders', () => {
    expect(
      findSecrets(
        'xoxb-your-bot-token-here sk-ant-your-api-key-goes-here glpat-your-personal-token-here',
      ),
    ).toEqual([]);
  });

  it('finds secrets in comment bodies, resolved threads too', () => {
    const token = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
    const { doc } = parseMarkdown('x\n');
    const r = check({
      doc,
      path: 'a.md',
      threads: [
        {
          id: 'c1',
          status: 'resolved',
          anchor: { quote: 'x', prefix: '', suffix: '' },
          comments: [
            {
              id: 'c1',
              threadId: 'c1',
              author: { kind: 'person', name: 'Ana' },
              body: `Use ${token}`,
              createdAt: '',
            },
          ],
        },
      ],
    });
    expect(r.findings).toMatchObject([
      { rule: 'secret', severity: 'error', ref: 'c1', quote: 'ghp_…' },
    ]);
  });

  it('reports links to any Windows drive or share as local', () => {
    expect(
      rules('[a](D:/work/spec.md) [b](\\\\\\\\server\\\\share\\\\x.md)\n').map(
        (r) => r.split(':')[0],
      ),
    ).toEqual(['local-path', 'local-path']);
  });

  it('numbers named footnotes in heading anchors as the git host does', () => {
    expect(rules('## Risks[^note]\n\n[x](#risks1)\n\n[^note]: Text.\n')).toEqual([]);
  });
});

describe('check: eleventh review', () => {
  it('masks any part of a secret that a comment quotes', () => {
    const md = 'aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYzzzzzzzKE+\n';
    const { doc } = parseMarkdown(md);
    const r = check({
      doc,
      path: 'a.md',
      threads: [
        {
          id: 'c1',
          status: 'open',
          anchor: { quote: 'MDENG/bPxRfiCYz', prefix: 'wJalrXUtnFEMI/K7', suffix: 'zzzzzzKE+' },
          comments: [],
        },
      ],
    });
    expect(r.findings.find((f) => f.rule === 'open-comment')!.quote).toBe('…');
  });

  it('checks the link around a linked image', () => {
    files.add('docs/b.svg');
    const doc: PMNode = {
      type: 'doc',
      content: [
        { type: 'rawBlock', attrs: { source: '[![b](b.svg)](gone.md)', format: 'markdown' } },
      ],
    };
    const r = check({ doc, path: 'docs/prd.md', exists: (p) => files.has(p) });
    expect(r.findings.map((f) => `${f.rule}:${f.target}`)).toEqual(['broken-link:gone.md']);
  });

  it('does not report a key header named in prose', () => {
    expect(
      rules(
        'A PEM file starts with `-----BEGIN RSA PRIVATE KEY-----` and ends with the matching END line.\n',
      ),
    ).toEqual([]);
    expect(
      findSecrets('-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n'),
    ).toHaveLength(1);
  });
});

describe('check: twelfth review', () => {
  it('keeps the key header in the quote', () => {
    const r = run(
      '```\n-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ\n-----END OPENSSH PRIVATE KEY-----\n```\n',
    );
    expect(r.findings[0]!.quote).toBe('-----BEGIN OPENSSH PRIVATE KEY-----…');
  });

  it('leaves unrelated targets readable', () => {
    const r = run('SECRET_FILE=docs/secrets/key2024.pem and [guide](secrets/setup-guide.md)\n');
    expect(r.findings.find((f) => f.rule === 'broken-link')!.target).toBe('secrets/setup-guide.md');
  });

  it('finds secrets kept in a comment anchor', () => {
    const token = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
    const { doc } = parseMarkdown('x\n');
    const r = check({
      doc,
      path: 'a.md',
      threads: [
        {
          id: 'c1',
          status: 'resolved',
          anchor: { quote: token, prefix: '', suffix: '' },
          comments: [],
        },
      ],
    });
    expect(r.findings).toMatchObject([{ rule: 'secret', ref: 'c1' }]);
  });

  it('finds passwords with symbols', () => {
    expect(findSecrets('password: Tr0ub4dor&3xyzabc')).toHaveLength(1);
    expect(findSecrets('DB_PASSWORD="p@55w0rd!Secure#2024"')).toHaveLength(1);
  });
});

describe('check: thirteenth review', () => {
  it('ignores code in raw Markdown', () => {
    expect(
      rules(':::weird\nCall `handlers[name](event)` here.\n\n```\nx[a](b)\n```\n:::\n'),
    ).toEqual([]);
  });

  it('finds a token split across a comment anchor and its context', () => {
    const { doc } = parseMarkdown('x\n');
    const r = check({
      doc,
      path: 'a.md',
      threads: [
        {
          id: 'c1',
          status: 'resolved',
          anchor: {
            prefix: 'deploy ghp_a1B2c3D4e5F6g7H8',
            quote: 'i9J0k1L2m3N4o5P6q7R8',
            suffix: '',
          },
          comments: [],
        },
      ],
    });
    expect(r.findings.map((f) => f.rule)).toEqual(['secret']);
  });

  it('redacts a token hidden behind a percent escape in a target', () => {
    const r = run(`[a](gone%2Fghp_${'a'.repeat(36)}.md)\n`);
    expect(JSON.stringify(r.findings)).not.toContain('a'.repeat(20));
  });

  it('finds camelCase credentials', () => {
    expect(
      findSecrets('accessToken: "Zq8vR2mT9wLx4kPa" clientSecret=Zq8vR2mT9wLx4kPa'),
    ).toHaveLength(2);
  });

  it('finds secrets in suggestion reasons', () => {
    const { doc } = parseMarkdown('x\n');
    const r = check({
      doc,
      path: 'a.md',
      suggestions: [
        {
          id: 's1',
          author: { kind: 'claude', name: 'Claude' },
          reason: `use token ghp_${'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'}`,
          createdAt: '',
        },
      ],
    });
    expect(r.ok).toBe(false);
  });
});

describe('check: fourteenth review', () => {
  it('masks a moved comment quote by its saved context', () => {
    const { doc } = parseMarkdown('x\n');
    const r = check({
      doc,
      path: 'a.md',
      threads: [
        {
          id: 'c1',
          status: 'open',
          anchor: { prefix: 'ghp_a1B2c3', quote: 'D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8', suffix: '' },
          comments: [],
        },
      ],
    });
    expect(JSON.stringify(r.findings)).not.toContain('D4e5F6g7');
  });

  it('finds and redacts tokens percent-encoded in queries and fragments', () => {
    const enc = 'ghp%5Fa1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
    const a = run(`[x](missing.md#${enc})\n`);
    expect(JSON.stringify(a.findings)).not.toContain('a1B2c3D4');
    const b = run(`[x](other.md?k=${enc})\n`);
    expect(b.ok).toBe(false);
  });
});

describe('check: fifteenth review', () => {
  it('finds encoded tokens in image sources and raw HTML links', () => {
    const enc = 'ghp%5Fa1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
    expect(run(`![x](https://h.io/?k=${enc})\n`).ok).toBe(false);
    expect(run(`<p><a href="https://h.io/?k=${enc}">x</a></p>\n`).ok).toBe(false);
  });

  it('does not take random token text for a placeholder', () => {
    expect(findSecrets('ghp_abcYOURdefghijklmnopqrstuvwxyz0123456789')).toHaveLength(1);
  });

  it('flags reference images without alt text', () => {
    expect(rules('![][r]\n\n[r]: img/flow.png\n')).toEqual(['missing-alt:r']);
  });

  it('finds Windows paths in lower case', () => {
    expect(rules('See c:\\users\\ana\\x.txt\n')).toEqual(['local-path:c:\\users\\ana\\x.txt']);
  });
});

describe('check: sixteenth review', () => {
  it('redacts encoded tokens in quotes as well as targets', () => {
    const enc = 'ghp%5FA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';
    for (const md of [`![](img/a.png?t=${enc})\n`, `<p><a href="gone.md?t=${enc}">x</a></p>\n`]) {
      expect(JSON.stringify(run(md).findings)).not.toContain('A1b2C3d4');
    }
  });
});

describe('check: seventeenth review', () => {
  it('reads OpenAI keys by their real shapes', () => {
    expect(findSecrets('sk-learn-learn-learn-learn-learn-learn-')).toEqual([]);
    expect(findSecrets('sk-proj-' + 'Ab3dEf6hIj9lMn2pQr5tUv8xYz1bCd4fGh7j')).toHaveLength(1);
    expect(findSecrets('sk-' + 'Ab3dEf6hIj9lMn2pQr5tUv8xYz1bCd4fGh7jKl0')).toHaveLength(1);
  });

  it('does not read dates after a word ending in token as credentials', () => {
    expect(
      findSecrets('The token: 2026-12-20-release is fine. Mytoken = abcdefgh12345678'),
    ).toHaveLength(1);
  });
});

describe('check: eighteenth review', () => {
  it('skips only whole dates and versions', () => {
    expect(findSecrets('password: 1.2Zq8vR2mT9wLx4kPa')).toHaveLength(1);
    expect(findSecrets('DB_PASSWORD=2026-01-01Zq8vR2mT9wLx4kPa')).toHaveLength(1);
    expect(findSecrets('token: v1.20.3-rc1 and token: 2026-12-20-release')).toEqual([]);
  });

  it('reads balanced parentheses in raw link targets', () => {
    files.add('docs/foo_(v2).md');
    const doc: PMNode = {
      type: 'doc',
      content: [{ type: 'rawBlock', attrs: { source: '[spec](foo_(v2).md)', format: 'markdown' } }],
    };
    expect(check({ doc, path: 'docs/prd.md', exists: (p) => files.has(p) }).findings).toEqual([]);
  });

  it('reads tags whose quoted attributes hold >', () => {
    expect(
      rules('<p><img alt="a > b" src="missing.png"> <a title="x>y" href="gone.md">x</a></p>\n'),
    ).toEqual(['broken-link:missing.png', 'broken-link:gone.md']);
  });
});

describe('check: nineteenth review', () => {
  it('decodes valid escapes beside a stray percent sign', () => {
    const enc = 'ghp%5Fa1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
    expect(run(`[x](https://h.io/?a=100%&k=${enc})\n`).ok).toBe(false);
    expect(JSON.stringify(run(`[x](gone.md?a=100%&k=${enc})\n`).findings)).not.toContain(
      'a1B2c3D4',
    );
  });

  it('hides a moved quote cut from the middle of a key', () => {
    const { doc } = parseMarkdown('x\n');
    const r = check({
      doc,
      path: 'a.md',
      threads: [
        {
          id: 'c1',
          status: 'open',
          anchor: {
            prefix: 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC',
            quote: 'BKcwggSjAgEAAoIBAQC7MIIEvQIBADANBgkqhkiG9w0B',
            suffix: '',
          },
          comments: [],
        },
      ],
    });
    expect(r.findings[0]!.quote).toBe('…');
  });
});

describe('check: twentieth review', () => {
  it('redacts encoded tokens in messages next to a malformed escape', () => {
    const enc = 'ghp%5Fa1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
    for (const md of [`[x](gone/${enc}%ZZ.md)\n`, `[x](#${enc}%ZZ)\n`]) {
      expect(JSON.stringify(run(md).findings)).not.toContain('a1B2c3D4');
    }
  });
});

describe('check: twenty-first review', () => {
  it('treats HTML inside code in raw Markdown as text', () => {
    expect(
      rules(':::foo\n```html\n<img src="x.png">\n```\n\n    <img src="y.png">\n:::\n'),
    ).toEqual([]);
  });

  it('keeps passwords that merely contain a common word', () => {
    expect(findSecrets('password=Sample2024Pa55word token: Yourself9876543210')).toHaveLength(2);
    expect(findSecrets('password=your-password-1234')).toEqual([]);
  });
});

describe('check: twenty-second review', () => {
  it('accepts links to headings written as HTML', () => {
    expect(rules('<h2>Foo</h2>\n\n## Foo\n\n[x](#foo) [y](#foo-1)\n')).toEqual([]);
  });
});

describe('check: HTML copy review', () => {
  it('reads past a script tag written in a code span of raw Markdown', () => {
    expect(
      rules(
        ':::foo\nAvoid a bare `<script>` tag. See [guide](missing.md) and ![](img/flow.png).\n:::\n',
      ),
    ).toEqual(['broken-link:missing.md', 'missing-alt:img/flow.png']);
  });

  it('lets a backtick in a comment or script open no code span', () => {
    const tail = 'See [guide](missing.md) and ![](img/flow.png) `code`\n';
    for (const hidden of ["<!-- don't use ` here -->", '<script>let a = `x;</script>']) {
      expect(rules(`:::foo\n${hidden}\n${tail}:::\n`)).toEqual([
        'broken-link:missing.md',
        'missing-alt:img/flow.png',
      ]);
    }
    // A comment opened inside a code span hides nothing after the span.
    expect(rules(':::foo\n`<!--` See [guide](missing.md) -->\n:::\n')).toEqual([
      'broken-link:missing.md',
    ]);
  });

  it('reads fences, comments and scripts in the order they start', () => {
    const raw = (source: string) =>
      check({
        doc: {
          type: 'doc',
          content: [{ type: 'rawBlock', attrs: { format: 'markdown', source } }],
        },
        path: 'docs/prd.md',
        exists: (p) => files.has(p),
      }).findings.map((f) => `${f.rule}:${f.target ?? f.quote}`);
    const broken = ['broken-link:missing.md'];
    // A fence line inside a comment or a script opens no code block.
    expect(raw('<!--\n```\n-->\n[spec](missing.md)')).toEqual(broken);
    expect(raw('<script>\nconst t = `\n```\n`;\n</script>\n[spec](missing.md)')).toEqual(broken);
    // A comment opened inside a fence or indented code hides nothing after it.
    expect(raw('```\n<!--\n```\n[spec](missing.md)')).toEqual(broken);
    expect(raw('Intro.\n\n    <!-- code\n\n[spec](missing.md)')).toEqual(broken);
    // An indented line inside a paragraph is not code.
    expect(raw('Intro\n    [spec](missing.md)')).toEqual(broken);
    // Code itself still hides its links.
    expect(raw('```\n[spec](missing.md)\n```\n\n    [x](missing.md)\n')).toEqual([]);
  });

  it('blanks fences in linear time', () => {
    const source = '```\n<!--\n```\n`a` ~~~\n'.repeat(20000);
    const doc: PMNode = {
      type: 'doc',
      content: [{ type: 'rawBlock', attrs: { format: 'markdown', source } }],
    };
    const t = performance.now();
    check({ doc, path: 'docs/prd.md' });
    expect(performance.now() - t).toBeLessThan(500);
  });

  it('blanks hidden markup in linear time', () => {
    // The doc is built directly: only `check` is timed here, not the Markdown parser.
    const source = '`a` <!-- ` <script>`'.repeat(20000);
    const doc: PMNode = {
      type: 'doc',
      content: [{ type: 'rawBlock', attrs: { format: 'markdown', source } }],
    };
    const t = performance.now();
    check({ doc, path: 'docs/prd.md' });
    expect(performance.now() - t).toBeLessThan(500);
  });
});

describe('check: HTML copy, twentieth review', () => {
  const raw = (source: string, format = 'markdown') =>
    check({
      doc: { type: 'doc', content: [{ type: 'rawBlock', attrs: { format, source } }] },
      path: 'docs/prd.md',
      exists: (p) => files.has(p),
    }).findings.map((f) => `${f.rule}:${f.target ?? f.quote}`);

  it('keeps a code span inside its paragraph', () => {
    expect(
      raw('Press the ` key.\n\n```js\nconst x = `[a](missing.md)`;\n```\n\n[b](gone.md)'),
    ).toEqual(['broken-link:gone.md']);
    // A span still runs over a soft line break inside its paragraph.
    expect(raw('A `code\n[a](missing.md)` span.\n\n[b](gone.md)')).toEqual(['broken-link:gone.md']);
    // A heading line ends the paragraph too.
    expect(raw('A ` tick\n# Head `[a](missing.md)`\n')).toEqual([]);
  });

  it('reads script and style only by their exact names', () => {
    for (const tag of ['style-guide', 'script-loader']) {
      expect(raw(`<${tag}>\n[x](missing.md) ![](img/flow.png)\n</${tag}>`)).toEqual([
        'broken-link:missing.md',
        'missing-alt:img/flow.png',
      ]);
      expect(raw(`<${tag}><img src="img/flow.png"></${tag}>`, 'html')).toEqual([
        'missing-alt:img/flow.png',
      ]);
    }
    // A script with no closing tag runs to the end, as CommonMark's HTML block of that kind does.
    expect(raw('<script>\nlet a = 1;\n\n[x](missing.md)')).toEqual([]);
    // A custom element named like a link tag is not one.
    expect(raw('<a-frame href="missing.md"></a-frame>', 'html')).toEqual([]);
  });

  it('hides a script body up to its closing tag, past blank lines', () => {
    const js = `<script>\nconst a = 1;\n\nel.innerHTML = '<a href="missing.html">x</a><img src="nope.png">';\n</script>`;
    const embed = check({
      doc: { type: 'doc', content: [{ type: 'embed', attrs: { html: js } }] },
      path: 'docs/prd.md',
      exists: (p) => files.has(p),
    });
    expect(embed.findings.map((f) => f.rule)).toEqual([]);
    expect(raw(js, 'html')).toEqual([]);
    expect(raw(`${js}\n\n[x](missing.md)`)).toEqual(['broken-link:missing.md']);
    expect(raw(js.replace('</script>', '') + '\n', 'html')).toEqual([]);
  });
});

describe('check: long credential names', () => {
  it('finds a credential however long its name', () => {
    for (const s of [
      'MY_COMPANY_PROD_EU_WEST_SERVICE_ACCOUNT_TOKEN_VALUE_FOR_CI_RUNNER_PRIMARY_A_B_C_D=abc123def456ghi',
      'averyveryverylongprefixwithoutanyseparatorsatallherepassword=abc123def456ghi',
    ]) {
      expect(findSecrets(s).map((h) => h.name)).toEqual(['credential']);
    }
    // A credential word must end the name, up to `_` parts.
    expect(findSecrets('secretary_count=abc123def456ghi')).toEqual([]);
    expect(findSecrets('token__x=abc123def456ghi token_=abc123def456ghi')).toEqual([]);
  });

  it('finds a credential assigned inside another value or after a very long name', () => {
    const cases: [string, string][] = [
      ['url=https://x.example/?token=abcdef1234567890', 'abcdef1234567890'],
      ['conn=Server=db;Password=hunter2hunter22', 'hunter2hunter22'],
      ['a'.repeat(300) + '_token=abcdef1234567890', 'abcdef1234567890'],
    ];
    for (const [s, value] of cases) {
      const hits = findSecrets(s);
      expect(hits.map((h) => h.name)).toEqual(['credential']);
      expect(s.slice(hits[0]!.index, hits[0]!.end)).toBe(value);
    }
  });
});

describe('check: twenty-second HTML copy review', () => {
  it('pairs a code span across the lines of one quoted paragraph', () => {
    expect(
      rules(':::foo\n> a `code [x](bad.md)\n> more` [y](other.md) [z](gone.md)\n:::\n'),
    ).toEqual(['broken-link:gone.md']);
    // A blank quote line still ends the paragraph.
    expect(rules(':::foo\n> a `code\n>\n> [x](bad.md)`\n:::\n')).toEqual(['broken-link:bad.md']);
  });

  it('reads past a script tag written in prose', () => {
    expect(rules(':::foo\nUse the <script> tag and [x](missing.md) here.\n:::\n')).toEqual([
      'broken-link:missing.md',
    ]);
    expect(
      rules(':::foo\nInline <script>[z](gone.md)</script> then [x](missing.md).\n:::\n'),
    ).toEqual(['broken-link:missing.md']);
  });
});

describe('check: triple-backtick code spans', () => {
  it('reads a line that opens with an inline ``` span as text, not a fence', () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        {
          type: 'rawBlock',
          attrs: {
            format: 'markdown',
            source: '```npm i``` installs it.\n\n[guide](missing.md)\n\n<img src=x>',
          },
        },
      ],
    };
    const r = check({ doc, path: 'docs/prd.md', exists: (p) => files.has(p) });
    const found = r.findings.map((f) => `${f.rule}:${f.target ?? f.quote}`);
    expect(found).toContain('broken-link:missing.md');
    expect(found).toContain('missing-alt:x');
  });
});

describe('check: HTML copy, twenty-fifth review', () => {
  const raw = (source: string) =>
    check({
      doc: { type: 'doc', content: [{ type: 'rawBlock', attrs: { format: 'markdown', source } }] },
      path: 'docs/prd.md',
      exists: (p) => files.has(p),
    }).findings.map((f) => `${f.rule}:${f.target ?? f.quote}`);

  it('reads indented code after a fence, a heading or a rule, but not after a paragraph', () => {
    expect(raw('```\nx\n```\n    [demo](missing.md)\n')).toEqual([]);
    expect(raw('## Title\n    [demo](missing.md)\n')).toEqual([]);
    expect(raw('***\n    [demo](missing.md)\n')).toEqual([]);
    expect(raw('Some text\n    [demo](missing.md)\n')).toEqual(['broken-link:missing.md']);
  });
});

describe('check: HTML copy, thirtieth review', () => {
  it('reads past an abrupt empty comment', () => {
    for (const c of ['<!-->', '<!--->']) {
      const r = check({
        doc: {
          type: 'doc',
          content: [
            {
              type: 'rawBlock',
              attrs: { format: 'html', source: `${c}<a href="missing.md">x</a>` },
            },
          ],
        },
        path: 'docs/prd.md',
        exists: (p) => files.has(p),
      });
      expect(r.findings.map((f) => `${f.rule}:${f.target ?? f.quote}`)).toEqual([
        'broken-link:missing.md',
      ]);
    }
  });
});

describe('check: HTML copy, thirty-first review', () => {
  const raw = (source: string) =>
    check({
      doc: { type: 'doc', content: [{ type: 'rawBlock', attrs: { format: 'markdown', source } }] },
      path: 'docs/prd.md',
      exists: (p) => files.has(p),
    }).findings.map((f) => `${f.rule}:${f.target ?? f.quote}`);

  it('reads fenced and indented code inside a quote as code', () => {
    expect(raw('> [!NOTE]\n> ```html\n> <img src="missing.png">\n> ```\n\n[b](gone.md)\n')).toEqual(
      ['broken-link:gone.md'],
    );
    expect(raw('> > ~~~\n> > [a](missing.md)\n> > ~~~\n')).toEqual([]);
    expect(raw('> Text\n>\n>     [a](missing.md)\n')).toEqual([]);
    // Two spaces after the marker are not code.
    expect(raw('> Text\n>\n>   [a](missing.md)\n')).toEqual(['broken-link:missing.md']);
  });

  it('hides an unclosed style block to the end, past blank lines', () => {
    expect(raw('<style>\n.a{}\n\n[x](./missing.md)')).toEqual([]);
    // In prose the tag hides only itself.
    expect(raw('Use <style> here and [x](missing.md).')).toEqual(['broken-link:missing.md']);
  });
});

describe('check: HTML copy, thirty-second review', () => {
  const raw = (source: string) =>
    check({
      doc: { type: 'doc', content: [{ type: 'rawBlock', attrs: { format: 'markdown', source } }] },
      path: 'docs/prd.md',
      exists: (p) => files.has(p),
    }).findings.map((f) => `${f.rule}:${f.target ?? f.quote}`);

  it('ends a fence opened in a quote where the quote ends', () => {
    expect(raw('> ```js\n> x\n\nSee [guide](missing.md)')).toEqual(['broken-link:missing.md']);
    expect(raw('> ```js\n> [a](gone.md)\n> ```\n\n[b](missing.md)')).toEqual([
      'broken-link:missing.md',
    ]);
    expect(raw('```\n[a](gone.md)\n\n[b](gone.md)')).toEqual([]);
  });
});

describe('check: raw anchors as the HTML copy writes them', () => {
  it('accepts ids the copy writes and refuses ids it drops', () => {
    expect(rules('<section id="intro">\n\nHello.\n\n</section>\n\n[see](#intro)\n')).toEqual([]);
    expect(rules('## Setup\n\n<div id="setup">x</div>\n\n[x](#setup)\n')).toEqual([]);
    expect(rules('<div id="dc:x">x</div>\n\n[x](#dc:x)\n')).toEqual(['broken-link:#dc:x']);
    expect(rules('<div id="a b">x</div>\n\n[x](<#a b>)\n')).toContainEqual(
      expect.stringMatching(/^broken-link:/),
    );
    // A tag the copy shows as text writes no id.
    expect(rules('<marquee id="old">x</marquee>\n\n[x](#old)\n')).toEqual(['broken-link:#old']);
  });
});

describe('check: HTML copy, thirty-sixth review', () => {
  it('leaves an inline comment out of a heading slug', () => {
    // The space before the comment stays, as text before inline HTML does on the git host.
    expect(headingSlugs(parseMarkdown('## Setup <!-- todo -->\n').doc)).toEqual(['setup-']);
    expect(headingSlugs(parseMarkdown('## Set<!-- todo -->up\n').doc)).toEqual(['setup']);
  });
});

describe('check: review import, second review', () => {
  const raw = (source: string, format = 'html') =>
    check({
      doc: { type: 'doc', content: [{ type: 'rawBlock', attrs: { format, source } }] },
      path: 'docs/prd.md',
      exists: (p) => files.has(p),
    }).findings.map((f) => `${f.rule}:${f.target ?? f.quote}`);

  it('opens no comment or script inside an attribute value', () => {
    const src =
      '<p title="see <!-- note">Visible paragraph</p>\n<p>More <a href="gone.md">text</a></p>';
    expect(raw(src)).toEqual(['broken-link:gone.md']);
    expect(raw('<p title="<script>">x</p>\n<a href="gone.md">y</a>')).toEqual([
      'broken-link:gone.md',
    ]);
    expect(raw(src, 'markdown')).toEqual(['broken-link:gone.md']);
  });
});

describe('check: HTML copy, third export review', () => {
  const raw = (format: 'html' | 'markdown', source: string) =>
    check({
      doc: { type: 'doc', content: [{ type: 'rawBlock', attrs: { format, source } }] },
      path: 'docs/prd.md',
      exists: (p) => files.has(p),
    }).findings.map((f) => `${f.rule}:${f.target ?? f.quote}`);

  it('checks the tags after one with a quote that never closes', () => {
    const img = '<img src="/Users/me/secret.png">';
    const found = ['local-path:/Users/me/secret.png', 'missing-alt:/Users/me/secret.png'];
    // In Markdown the open quote ends with its paragraph.
    expect(rules(`<a title="oops>x</a>\n\nLater.\n\n${img}\n`)).toEqual(found);
    expect(raw('markdown', `<a title="oops>x</a>\n\nLater.\n${img}`)).toEqual(found);
    // In HTML a quote runs to the next one, as a browser reads it; one that never closes spoils
    // only its own tag.
    expect(raw('html', `<a title='oops>x</a>\n<p>Later.</p>\n${img}`)).toEqual(found);
  });

  it('keeps a broken Markdown tag to its paragraph', () => {
    // The quote opened in the first paragraph cannot swallow the tag in the second.
    expect(raw('markdown', 'See <a title="x>y\n\nthen <img src="pic.png" title="z">')).toEqual([
      'broken-link:pic.png',
      'missing-alt:pic.png',
    ]);
  });

  it('ends a comment at --!> as the HTML parser does', () => {
    expect(raw('html', '<!-- a --!><p>Visible <a href="/Users/me/x">x</a></p>')).toEqual([
      'local-path:/Users/me/x',
    ]);
    expect(rules('<!-- a --!> see <a href="missing.md">x</a>\n')).toEqual([
      'broken-link:missing.md',
    ]);
  });
});
