import { symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ask, make, type App } from './app.js';

// R7 (the side of the program): embedded HTML runs on a second origin with a strict CSP.

const FILES = {
  'docs/page/index.html': '<h1>Embedded</h1><script src="app.js"></script>',
  'docs/page/app.js': 'document.body.dataset.ran = "yes";',
  '.env': 'SECRET=1\n',
  'docs/.private/x.html': 'hidden',
  'docs/a.md': '# A\n\n:::embed{height="200"}\n```html\n<p>Inline embed</p>\n```\n:::\n\nText.\n',
};

/** The address of the frames, as the page learns it. */
const frameOf = async (app: App) => new URL((await app.get('workspace')).frame);

async function setup(env: NodeJS.ProcessEnv = {}) {
  const app = await make(FILES, env);
  const frame = await frameOf(app);
  /** Asks the frames for something under their address with the key. */
  const get = (path: string, headers: Record<string, string> = {}, method = 'GET') =>
    ask(Number(frame.port), frame.pathname + path, headers, method);
  return { app, frame, get };
}

describe('frame origin', () => {
  it('serves an HTML page from the repo, and the files next to it, with a strict policy', async () => {
    const { app, get } = await setup();
    const page = await get('/repo/docs/page/index.html');
    expect(page.status).toBe(200);
    expect(page.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(page.body).toContain('<h1>Embedded</h1>');
    const csp = String(page.headers['content-security-policy']);
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("default-src 'none'");
    expect(csp).toMatch(new RegExp(`frame-ancestors [^;]*${app.url.origin}`));
    expect(csp).toContain('sandbox allow-scripts');
    expect(csp).not.toContain('allow-same-origin');
    const script = await get('/repo/docs/page/app.js');
    expect(script.headers['content-type']).toBe('text/javascript; charset=utf-8');
    // A sandboxed frame's module scripts and fonts are CORS requests from an opaque origin.
    expect(script.headers['access-control-allow-origin']).toBe('*');
  });

  it('is a different origin from the canvas', async () => {
    const { app, frame } = await setup();
    expect(frame.origin).not.toBe(app.url.origin);
    // The canvas may frame only this one, beside other canvases.
    const page = await app.fetch('/k/doc/');
    expect(page.headers.get('content-security-policy')).toMatch(
      new RegExp(`frame-src [^;]*${frame.origin}`),
    );
  });

  it('serves the HTML of an inline embed block, only for an open doc', async () => {
    const { app, get } = await setup();
    const path = (bid: string) => `/block?doc=docs/a.md&bid=${encodeURIComponent(bid)}`;
    // Not open yet: the frame never opens a doc.
    expect((await get(path('x'))).status).toBe(404);
    const doc = await app.open('docs/a.md');
    let bid = '';
    doc.pm().descendants((n) => {
      if (n.type.name === 'embed') bid = String(n.attrs.bid);
    });
    expect(bid).not.toBe('');
    const res = await get(path(bid));
    expect(res.status).toBe(200);
    expect(res.body).toBe('<p>Inline embed</p>');
    expect(String(res.headers['content-security-policy'])).toContain("connect-src 'none'");
    // A block that is not an embed is not served.
    const heading = doc.pm().firstChild!;
    expect((await get(path(String(heading.attrs.bid)))).status).toBe(404);
  });

  it('refuses a wrong token, hidden files, paths outside the repo and writes', async () => {
    const { app, frame, get } = await setup();
    const { root } = app;
    await symlink(tmpdir(), join(root, 'docs', 'out'));
    const status = async (path: string, method = 'GET') => (await get(path, {}, method)).status;
    const wrong = `/${'0'.repeat(48)}/repo/docs/page/index.html`;
    expect((await ask(Number(frame.port), wrong)).status).toBe(404);
    expect(await status('/repo/.env')).toBe(404);
    expect(await status('/repo/docs/.private/x.html')).toBe(404);
    expect(await status('/repo/.git/config')).toBe(404);
    expect(await status('/repo/..%2F..%2Fetc%2Fpasswd')).toBe(404);
    expect(await status('/repo/docs/out/anything')).toBe(404);
    // A symlink inside the repo that points at a hidden file or folder is refused too.
    await symlink(join(root, '.env'), join(root, 'docs', 'cfg'));
    await symlink(join(root, 'docs', '.private'), join(root, 'docs', 'priv'));
    expect(await status('/repo/docs/cfg')).toBe(404);
    expect(await status('/repo/docs/priv/x.html')).toBe(404);
    // A symlink to an ordinary file is fine.
    await symlink(join(root, 'docs', 'page', 'app.js'), join(root, 'docs', 'app-link.js'));
    expect(await status('/repo/docs/app-link.js')).toBe(200);
    expect(await status('/repo/docs/page/index.html', 'POST')).toBe(405);
    expect(await status('/other')).toBe(404);
    // Backslashes are separators to the resolver, so they must not hide a dot folder.
    expect(await status('/repo/docs%5C..%5C.env')).toBe(404);
    expect(await status('/repo/docs%5C.private%5Cx.html')).toBe(404);
    expect(await status('/repo/docs/page/..%2F..%2F.env')).toBe(404);
  });

  it('checks the Host header', async () => {
    const { get } = await setup();
    const res = await get('/repo/docs/page/index.html', {
      Host: 'evil.example',
    });
    expect(res.status).toBe(421);
  });

  it('works behind a port forward: the frame keeps the host name the canvas was reached on', async () => {
    const { app, frame, get } = await setup({ DOC_CANVAS_ALLOWED_HOSTS: 'devbox:4417' });
    const seen = async (headers: Record<string, string>) => {
      const answer = await ask(app.port, '/api/doc/workspace', { ...app.headers, ...headers });
      return JSON.parse(answer.body).frame as string;
    };
    const at = (origin: string) => `${origin}:${frame.port}${frame.pathname}`;
    expect(await seen({ Host: 'devbox:4417' })).toBe(at('http://devbox'));
    const secure = { Host: 'devbox:4417', 'X-Forwarded-Proto': 'https' };
    expect(await seen(secure)).toBe(at('https://devbox'));
    expect(await seen({ Host: `localhost:${app.port}` })).toBe(at('http://localhost'));
    const page = await ask(app.port, '/k/doc/', { ...app.headers, Host: 'devbox:4417' });
    expect(page.headers['content-security-policy']).toContain(`http://devbox:${frame.port}`);
    // The frame answers to the forwarded name.
    const embedded = await get('/repo/docs/page/index.html', { Host: `devbox:${frame.port}` });
    expect(embedded.status).toBe(200);
  });

  it('uses the public frame URL when a forward maps the port elsewhere', async () => {
    const { app, frame } = await setup({ DOC_CANVAS_FRAME_URL: 'https://frame.devbox.example' });
    expect(frame.origin).toBe('https://frame.devbox.example');
    const page = await app.fetch('/k/doc/');
    expect(page.headers.get('content-security-policy')).toContain('https://frame.devbox.example');
  });
});
