// Development server for the canvas: Vite for the page, plus the parts of the studio the page talks
// to (the y-websocket endpoint and the JSON routes in core's ROUTES), backed by Markdown fixtures in
// dev/docs. End-to-end tests run against it until the studio lands.
//
//   node dev/server.mjs [--port 4517]
//
// Test hooks (development only):
//   POST /__dev/seed     { path, markdown }  replace a doc's live content
//   GET  /__dev/markdown ?doc=               the Markdown the studio would write now
//   POST /__dev/drop     ?doc=               close every connection to a doc (studio restart)
//   POST /__dev/pause    ?doc=&paused=1|0    stop answering for a doc (studio gone)
//   POST /__dev/claude/presence, /__dev/claude/insert: Claude as its own client (dev/claude-client.ts)
//   POST /__dev/claude/reply { doc, threadId, body }  append a comment by Claude to a thread
//   GET  /__dev/threads  ?doc=               the doc's threads map as JSON
//   POST /__dev/claude/suggest { doc, find, replace, reason }  Claude proposes an edit
//   POST /__dev/conflict { path, text }       put a doc in git conflict; POST /api/doc/conflict resolves it
//   POST /__dev/frontmatter { path, frontmatter }  change a doc's front matter, as the studio does
//   POST /__dev/file { path, content }        write a repo file that embeds can show
//   /__frame/repo/<path>, /__frame/block?doc=&bid=  the frame origin, at http://localhost:<port>
//   GET  /__dev/suggestions ?doc=             the doc's suggestion metadata (Y_KEYS.SUGGESTIONS)
//   POST /__dev/history { doc, markdown, message?, author?, date?, kind? }  add a version
//   GET /api/doc/history, /api/doc/history/version, POST /api/doc/history/restore, /api/doc/claude/undo: as the studio
//   GET/POST /api/doc/kits, GET /api/doc/kits/<id>/<file>  brand kits from dev/kits (see dev/kits.ts)
//   POST /__dev/diagram, GET /api/doc/diagram, POST /api/doc/diagram/label: diagrams (see dev/diagrams.mjs)
import http from 'node:http';
import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { createServer as createVite } from 'vite';
import { Room } from './yws.mjs';
import { findBacklinks } from './backlinks.mjs';
import { diagramRoutes } from './diagrams.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const docsDir = path.join(here, 'docs');
const assetsDir = path.join(tmpdir(), 'doc-canvas-dev-assets');
mkdirSync(assetsDir, { recursive: true });

const portArg = process.argv.indexOf('--port');
const port = Number(portArg > 0 ? process.argv[portArg + 1] : process.env.PORT || 4517);

const server = http.createServer();
const vite = await createVite({
  root: path.join(here, '..'),
  server: { middlewareMode: true, ws: { server } },
  appType: 'spa',
});
const { seed, toMarkdown, embedHtml, seedConflict, resolveDevConflict, mermaidText } =
  await vite.ssrLoadModule('/dev/seed.ts');
const { claudeFor, releaseClaude } = await vite.ssrLoadModule('/dev/claude-client.ts');
const { threadsOf, claudeReply } = await vite.ssrLoadModule('/dev/comments.ts');
const claude = await vite.ssrLoadModule('/dev/claude.ts');
const { devKits } = await vite.ssrLoadModule('/dev/kits.ts');
const { devExport } = await vite.ssrLoadModule('/dev/export.ts');
const kits = devKits(path.join(here, 'kits'));
const kitOwner = (req) => /(?:^|;\s*)dc-dev-kits=([^;]+)/.exec(req.headers.cookie ?? '')?.[1] ?? '';

/** @type {Map<string, { id: string, kind: string, date: string, author: string, message: string, markdown: string }[]>} */
const histories = new Map();
const versionsOf = (doc) => {
  if (!histories.has(doc)) histories.set(doc, []);
  return histories.get(doc);
};

const started = Date.now();
/** Docs that cannot be opened, and those that were deleted, for the home page. */
const damaged = new Map();
const deleted = new Map();
let deletions = 0;
/** @type {Map<string, Room>} */
const rooms = new Map();
function room(doc) {
  let r = rooms.get(doc);
  if (!r) {
    r = new Room(doc);
    const file = path.join(docsDir, doc);
    if (file.startsWith(docsDir + path.sep) && existsSync(file))
      seed(r.doc, readFileSync(file, 'utf8'));
    rooms.set(doc, r);
  }
  return r;
}

const templatesDir = path.join(here, '..', '..', '..', 'templates');
function devTemplates() {
  if (!existsSync(templatesDir)) return [];
  return readdirSync(templatesDir)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => {
      const text = readFileSync(path.join(templatesDir, f), 'utf8');
      const fm = /^---\n([\s\S]*?)\n---\n+/.exec(text);
      const field = (k) => fm && new RegExp(`^${k}:\\s*(.+)$`, 'm').exec(fm[1])?.[1]?.trim();
      return {
        name: f.replace(/\.md$/, ''),
        title: field('title') ?? f,
        description: field('description') ?? '',
        order: Number(field('order') ?? Infinity),
        body: fm ? text.slice(fm[0].length) : text,
      };
    })
    .sort((a, b) => (a.order === b.order ? 0 : a.order - b.order));
}

function titleOf(markdown, fallback) {
  return (
    /^#\s+(.+)$/m
      .exec(markdown)?.[1]
      ?.trim()
      .replace(/\\(\W)/g, '$1') ?? fallback
  );
}

const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

async function body(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks);
}

/** Every doc the dev server knows: the fixtures in dev/docs and any open or seeded room. */
function allDocs() {
  const names = new Set([
    ...readdirSync(docsDir).filter((f) => f.endsWith('.md')),
    ...rooms.keys(),
  ]);
  return [...names].sort().map((p) => {
    const markdown = rooms.has(p)
      ? toMarkdown(rooms.get(p).doc)
      : readFileSync(path.join(docsDir, p), 'utf8');
    return { path: p, markdown, title: titleOf(markdown, p) };
  });
}

// Repo files for embeds, written by tests (POST /__dev/file) and read back through the frame origin.
const repoDir = path.join(tmpdir(), 'doc-canvas-dev-repo');
mkdirSync(repoDir, { recursive: true });
const FRAME_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; sandbox allow-scripts";

/** Serves the frame origin's two routes like the studio: a repo file, or an inline block's HTML. */
function serveFrame(req, res, url) {
  const host = (req.headers.host ?? '').split(':')[0];
  const send = (status, html) => {
    res.writeHead(status, {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': FRAME_CSP,
    });
    res.end(html);
  };
  // Only the frame's own host name serves frames, never the canvas origin.
  if (host !== 'localhost') return send(404, 'Not here.');
  const rest = url.pathname.slice('/__frame'.length);
  if (rest.startsWith('/repo/')) {
    const file = path.resolve(repoDir, decodeURIComponent(rest.slice('/repo/'.length)));
    if (!file.startsWith(repoDir + path.sep) || !existsSync(file))
      return send(404, 'No such file.');
    return send(200, readFileSync(file));
  }
  if (rest === '/block') {
    const doc = url.searchParams.get('doc');
    const bid = url.searchParams.get('bid');
    const html = doc && bid ? embedHtml(room(doc).doc, bid) : null;
    return html === null ? send(404, 'No such block.') : send(200, html);
  }
  return send(404, 'Not here.');
}

const routes = {
  ...diagramRoutes((doc) => room(doc).doc, body, mermaidText),
  'POST /__dev/conflict': async (_url, req) => {
    const { path: doc, text } = JSON.parse(String(await body(req)));
    seedConflict(room(doc).doc, text);
    return [200, { ok: true }];
  },
  'POST /api/doc/conflict': async (_url, req) => {
    const { path: doc, choices, expected } = JSON.parse(String(await body(req)));
    return resolveDevConflict(room(doc).doc, choices, expected);
  },
  'POST /__dev/frontmatter': async (_url, req) => {
    const { path: doc, frontmatter } = JSON.parse(String(await body(req)));
    room(doc).doc.getMap('meta').set('frontmatter', frontmatter);
    return [200, { ok: true }];
  },
  'POST /__dev/file': async (_url, req) => {
    const { path: rel, content } = JSON.parse(String(await body(req)));
    const file = path.resolve(repoDir, rel);
    if (!file.startsWith(repoDir + path.sep)) return [400, { error: 'Outside the repo.' }];
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
    return [200, { ok: true }];
  },
  'GET /api/doc/workspace': () => {
    const docs = allDocs().map(({ path: p, markdown: md }) => {
      return {
        path: p,
        title: titleOf(md, p),
        reviewState: rooms.get(p)?.doc.getMap('meta').get('reviewState') ?? 'draft',
        updatedAt: new Date().toISOString(),
        openThreads: 0,
        openSuggestions: 0,
      };
    });
    // The frame origin: the same server under another host name, so it is a different origin.
    return [
      200,
      { root: 'dev', docs, frame: `http://localhost:${port}/__frame`, person: 'Robin Vale' },
    ];
  },
  'GET /api/doc/home': () => {
    const docs = allDocs().map(({ path: p, markdown: md }) => ({
      path: p,
      title: titleOf(md, p),
      reviewState: rooms.get(p)?.doc.getMap('meta').get('reviewState') ?? 'draft',
      updatedAt: new Date(rooms.get(p)?.changedAt ?? started).toISOString(),
      words: md.match(/[\p{L}\p{N}]+/gu)?.length ?? 0,
      start: md.slice(0, 2000),
    }));
    docs.push(...damaged.values());
    docs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const gone = [...deleted].reverse().map(([id, [p, what, deletedAt]]) => ({
      id,
      path: p,
      title: what instanceof Room ? titleOf(toMarkdown(what.doc), p) : p,
      deletedAt,
    }));
    return [200, { docs, deleted: gone }];
  },
  'POST /api/doc/copy': async (_url, req) => {
    const { path: from } = JSON.parse(String(await body(req)));
    let to = '';
    for (let n = 1; !to || rooms.has(to); n++)
      to = from.replace(/\.md$/, `-copy${n > 1 ? `-${n}` : ''}.md`);
    seed(room(to).doc, toMarkdown(room(from).doc));
    return [200, { path: to }];
  },
  'POST /api/doc/delete': async (_url, req) => {
    const { path: doc } = JSON.parse(String(await body(req)));
    for (let n = 0; rooms.get(doc)?.conns.size && n < 20; n++)
      await new Promise((done) => setTimeout(done, 50));
    if (rooms.get(doc)?.conns.size)
      return [
        409,
        {
          error:
            'This document is open in another tab or window. Close it there, and then delete it.',
        },
      ];
    const id = `gone${++deletions}`;
    deleted.set(id, [doc, rooms.get(doc) ?? damaged.get(doc), new Date().toISOString()]);
    rooms.delete(doc);
    damaged.delete(doc);
    return [200, { id }];
  },
  'POST /api/doc/undelete': async (_url, req) => {
    const { id } = JSON.parse(String(await body(req)));
    const [doc, what] = deleted.get(id);
    deleted.delete(id);
    if (what instanceof Room) rooms.set(doc, what);
    else damaged.set(doc, what);
    return [200, {}];
  },
  // A doc that cannot be opened: { path, problem, ask }.
  'POST /__dev/damaged': async (_url, req) => {
    const doc = JSON.parse(String(await body(req)));
    damaged.set(doc.path, {
      title: doc.path,
      reviewState: 'draft',
      updatedAt: new Date().toISOString(),
      words: 0,
      ...doc,
    });
    return [200, { ok: true }];
  },
  // Any other path opens here: rooms are made on demand.
  'GET /api/doc/exists': (url) => {
    const problem = damaged.get(url.searchParams.get('doc'))?.problem;
    return [200, { exists: true, ...(problem && { problem }) }];
  },
  // Templates: the built-in ones the plugin ships (templates/ at the repo root), as the studio lists
  // them; creating a doc seeds its room from the template like the studio's templateText.
  'GET /api/doc/templates': () => [
    200,
    {
      templates: devTemplates().map(({ name, title, description, body: text }) => ({
        name,
        title,
        description,
        text,
      })),
    },
  ],
  'POST /api/doc/docs': async (_url, req) => {
    const { path: doc, template, exclusive, title: typed } = JSON.parse(String(await body(req)));
    if (!doc) return [400, { error: 'A path is required.' }];
    if (exclusive && (rooms.has(doc) || existsSync(path.join(docsDir, doc))))
      return [409, { error: `There is already a document at ${doc}.` }];
    if (!rooms.has(doc)) {
      let text = typed ? `# ${typed}\n` : '';
      if (template && template !== 'blank') {
        const t = devTemplates().find((x) => x.name === template);
        if (!t) return [500, { error: `No template named "${template}"` }];
        const title =
          typed ||
          path.posix
            .basename(doc)
            .replace(/\.md$/i, '')
            .replace(/[-_]+/g, ' ')
            .replace(/^\w/, (c) => c.toUpperCase());
        text = t.body.replace(/\{\{\s*title\s*\}\}/g, title);
      }
      seed(room(doc).doc, text);
    }
    return [200, { path: doc }];
  },
  'GET /api/doc/search': (url) => {
    const q = (url.searchParams.get('q') ?? '').toLowerCase();
    const results = [];
    if (q) {
      for (const [p, r] of rooms) {
        const lines = toMarkdown(r.doc).split('\n');
        const i = lines.findIndex((text) => text.toLowerCase().includes(q));
        if (i >= 0) results.push({ path: p, title: p, line: i + 1, text: lines[i] });
      }
    }
    return [200, { results }];
  },
  'GET /api/doc/backlinks': (url) => [
    200,
    { backlinks: findBacklinks(url.searchParams.get('doc') ?? '', allDocs()) },
  ],
  'POST /api/doc/assets': async (url, req) => {
    const name = path
      .basename(url.searchParams.get('name') ?? 'image.png')
      .replace(/[^\w.-]/g, '-');
    const docDir = path.posix.dirname(url.searchParams.get('doc') ?? '');
    const dir = path.resolve(assetsDir, docDir, 'assets');
    if (!dir.startsWith(assetsDir + path.sep)) return [400, { error: 'Bad doc path' }];
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, name), await body(req));
    // Relative to the doc, as ROUTES.assets promises.
    return [200, { src: `assets/${name}` }];
  },
  'POST /__dev/seed': async (_url, req) => {
    const { path: doc, markdown } = JSON.parse(String(await body(req)));
    // Replace the content inside the live room, so pages already open see the new text instead of
    // pushing their old copy back into a fresh room.
    releaseClaude(rooms.get(doc));
    const r = room(doc);
    seed(r.doc, markdown);
    return [200, { ok: true }];
  },
  'GET /__dev/markdown': (url) => [
    200,
    { markdown: toMarkdown(room(url.searchParams.get('doc')).doc) },
  ],
  'POST /__dev/drop': (url) => {
    room(url.searchParams.get('doc')).drop();
    return [200, { ok: true }];
  },
  'POST /__dev/claude/suggest': async (_url, req) => {
    const { doc, find, replace, reason } = JSON.parse(String(await body(req)));
    const meta = claude.claudeSuggest(room(doc).doc, { find, replace: replace ?? '', reason });
    return [200, { id: meta.id }];
  },
  'GET /__dev/suggestions': (url) => [
    200,
    room(url.searchParams.get('doc')).doc.getMap('suggestions').toJSON(),
  ],
  'POST /__dev/pause': (url) => {
    const r = room(url.searchParams.get('doc'));
    r.paused = url.searchParams.get('paused') !== '0';
    if (r.paused) r.drop();
    return [200, { ok: true }];
  },
  'POST /__dev/claude/presence': async (_url, req) => {
    const { doc, ...opts } = JSON.parse(String(await body(req)));
    claudeFor(room(doc)).presence(opts);
    return [200, { ok: true }];
  },
  'POST /__dev/claude/insert': async (_url, req) => {
    const { doc, ...opts } = JSON.parse(String(await body(req)));
    await claudeFor(room(doc)).insert(opts);
    return [200, { ok: true }];
  },
  'POST /__dev/claude/reply': async (_url, req) => {
    const { doc, threadId, body: text } = JSON.parse(String(await body(req)));
    const comment = claudeReply(room(doc).doc, threadId, text);
    return comment ? [200, { comment }] : [404, { error: `No thread ${threadId}` }];
  },
  'POST /api/doc/claude/undo': async (_url, req) => {
    const { path: doc, redo } = JSON.parse(String(await body(req)));
    const claude = claudeFor(room(doc));
    return [200, redo ? claude.redoLast() : claude.undoLast()];
  },
  // Version history: versions added by tests, newest first, and snapshots taken on restore.
  'POST /__dev/history': async (_url, req) => {
    const {
      doc,
      markdown,
      message = 'Commit',
      author = 'Sam',
      date,
      kind = 'git',
    } = JSON.parse(String(await body(req)));
    const id = `${kind === 'git' ? 'git' : 'snap'}:${Math.random().toString(36).slice(2)}`;
    versionsOf(doc).unshift({
      id,
      kind,
      date: date ?? new Date().toISOString(),
      author,
      message,
      markdown,
    });
    return [200, { id }];
  },
  'GET /api/doc/history': (url) => [
    200,
    { versions: versionsOf(url.searchParams.get('doc')).map(({ markdown: _, ...v }) => v) },
  ],
  'GET /api/doc/history/version': (url) => {
    const v = versionsOf(url.searchParams.get('doc')).find(
      (x) => x.id === url.searchParams.get('id'),
    );
    return v ? [200, { markdown: v.markdown }] : [404, { error: 'No such version.' }];
  },
  'POST /api/doc/history/restore': async (_url, req) => {
    const { path: doc, id, mark } = JSON.parse(String(await body(req)));
    const r = room(doc);
    if (r.doc.getMap('meta').get('conflict'))
      return [409, { error: 'Resolve the git conflict in this document first.' }];
    const v = versionsOf(doc).find((x) => x.id === id);
    if (!v) return [404, { error: 'No such version.' }];
    const snapshot = `snap:${Math.random().toString(36).slice(2)}`;
    versionsOf(doc).unshift({
      id: snapshot,
      kind: 'snapshot',
      date: new Date().toISOString(),
      author: 'doc-canvas',
      message: 'Before restoring a version',
      markdown: toMarkdown(r.doc),
    });
    releaseClaude(r);
    r.doc.transact(() => {
      r.doc.getMap('meta').set('restored', mark);
      seed(r.doc, v.markdown);
    });
    return [200, { restored: true, snapshot }];
  },
  'GET /api/doc/kits': (_url, req) => [200, kits.state(kitOwner(req))],
  'POST /api/doc/kits': async (_url, req) => {
    const { active = null } = JSON.parse(String(await body(req)));
    if (!kits.setActive(active, kitOwner(req))) return [404, { error: `No kit ${active}` }];
    return [200, kits.state(kitOwner(req))];
  },
  // What the studio says about reaching Claude: {listening, seen, queued}, the last two comment ids.
  'POST /__dev/claude-link': async (url, req) => {
    const { listening, deaf, seen, queued } = JSON.parse(String(await body(req)));
    const meta = room(url.searchParams.get('doc')).doc.getMap('meta');
    if (listening !== undefined) meta.set('claudeListening', listening);
    if (deaf !== undefined) meta.set('claudeDeaf', deaf);
    if (seen) meta.set('claudeSeen', seen);
    if (queued) meta.set('claudeQueued', queued);
    return [200, { ok: true }];
  },
  'GET /__dev/threads': (url) => [
    200,
    { threads: threadsOf(room(url.searchParams.get('doc')).doc) },
  ],
};

server.on('request', async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const route = routes[`${req.method} ${url.pathname}`];
  try {
    if (route) {
      const [status, out] = await route(url, req);
      return json(res, status, out);
    }
    if (req.method === 'POST' && url.pathname === '/api/doc/export') {
      await body(req); // The page's snapshot: rooms live in this process, so nothing to wait for.
      const doc = url.searchParams.get('doc');
      const format = url.searchParams.get('format');
      const suggestions = url.searchParams.get('suggestions') ?? undefined;
      if (!doc || !['docx', 'html'].includes(format ?? ''))
        return json(res, 400, { error: 'format is docx or html.' });
      const r = room(doc);
      if (r.doc.getMap('meta').get('conflict'))
        return json(res, 409, {
          error: 'This document has conflict markers. Resolve them before exporting.',
        });
      const out = await devExport(
        r.doc,
        doc,
        format,
        suggestions,
        url.searchParams.get('anyway') === '1',
      );
      if ('blockers' in out)
        return json(res, 409, {
          error: 'The checks found problems to fix before sharing.',
          blockers: out.blockers,
        });
      res.writeHead(200, {
        'content-type': out.type,
        'content-disposition': `attachment; filename="${out.name}"`,
      });
      return res.end(out.bytes);
    }
    if (url.pathname.startsWith('/api/doc/kits/')) {
      const [id, ...rest] = url.pathname
        .slice('/api/doc/kits/'.length)
        .split('/')
        .map(decodeURIComponent);
      const file = id ? kits.file(id, rest.join('/')) : null;
      if (!file) {
        res.writeHead(404);
        return res.end();
      }
      const type = rest.at(-1)?.endsWith('.json') ? 'application/json' : 'application/octet-stream';
      res.writeHead(200, { 'content-type': type });
      return res.end(file);
    }
    if (url.pathname.startsWith('/__frame/')) return serveFrame(req, res, url);
    if (url.pathname.startsWith('/api/doc/files/')) {
      const file = path.resolve(
        assetsDir,
        decodeURIComponent(url.pathname.slice('/api/doc/files/'.length)),
      );
      if (file.startsWith(assetsDir + path.sep) && existsSync(file))
        return res.end(readFileSync(file));
      res.writeHead(404);
      return res.end();
    }
  } catch (err) {
    return json(res, 500, { error: String(err) });
  }
  vite.middlewares(req, res);
});

const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (url.pathname !== '/ws') return; // Vite's HMR socket handles its own upgrades.
  const doc = url.searchParams.get('doc')?.replace(/^doc:/, '');
  if (!doc || damaged.has(doc)) return socket.destroy();
  const r = room(doc);
  if (r.paused) return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => r.join(ws));
});

server.listen(port, '127.0.0.1', () => {
  process.stdout.write(`doc-canvas dev server on http://127.0.0.1:${port}/?doc=welcome.md\n`);
});
