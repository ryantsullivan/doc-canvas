import { expect, test } from './studio';

// Q5: nothing is fetched from the network at run time. Fonts and icons ship in the bundle, and the
// page's Content-Security-Policy only allows the studio's own origin.
test('the canvas loads everything from the studio itself', async ({ page, studio }) => {
  await studio.write(
    'docs/offline.md',
    '# Offline\n\nSerif body, **bold**, *italic* and `mono` text.\n\n```js\nconst x = 1;\n```\n',
  );
  const { summary } = await studio.call('open_doc', { path: 'docs/offline.md' });
  const origin = new URL(String(summary.url)).origin;
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  const violations: string[] = [];
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) =>
      console.error(`csp-violation ${e.violatedDirective} ${e.blockedURI}`),
    );
  });
  page.on('console', (m) => {
    if (m.text().startsWith('csp-violation')) violations.push(m.text());
  });

  const response = await page.goto(String(summary.url));
  await expect(page.getByRole('heading', { name: 'Offline' })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.waitForLoadState('networkidle');

  const csp = response!.headers()['content-security-policy'] ?? '';
  expect(csp).toContain("default-src 'self'");
  expect(csp).toContain("connect-src 'self'");
  expect(csp).toContain("font-src 'self'");
  expect(csp).not.toMatch(/https?:\/\/(?!127\.0\.0\.1|localhost)/);

  const outside = requests.filter((u) => {
    if (u.startsWith('data:') || u.startsWith('blob:')) return false;
    return new URL(u).origin !== origin;
  });
  expect(outside).toEqual([]);

  // Other canvases can share the port, so the page asks only for what is this canvas's own.
  const shared = requests
    .filter((u) => /^https?:/.test(u))
    .map((u) => new URL(u).pathname)
    // The way to the page of every file is asked of whoever serves it.
    .filter((p) => !/^\/(k\/doc|api\/doc|api\/home)\//.test(p));
  expect(shared).toEqual([]);
  expect(violations).toEqual([]);

  // The bundled faces are what the page renders with.
  const fonts = await page.evaluate(() =>
    [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replace(/"/g, '')),
  );
  expect(fonts).toEqual(expect.arrayContaining(['Source Serif 4 Variable', 'Inter Variable']));
  const fontRequests = requests.filter((u) => u.endsWith('.woff2'));
  expect(fontRequests.length).toBeGreaterThan(0);
  expect(fontRequests.every((u) => u.startsWith(origin))).toBe(true);
});

test('a script in the page cannot reach another site', async ({ page, studio }) => {
  await studio.write('docs/embed.md', '# Embed\n\nText.\n');
  const { summary } = await studio.call('open_doc', { path: 'docs/embed.md' });
  await page.goto(String(summary.url));
  await expect(page.getByText('Text.')).toBeVisible();
  // A script that tries to reach the network from the page is blocked by connect-src.
  // The policy, not the network, stops it: a violation names connect-src.
  const directive = await page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        document.addEventListener('securitypolicyviolation', (e) => resolve(e.violatedDirective));
        fetch('https://blocked.invalid/').catch(() => {});
      }),
  );
  expect(directive).toBe('connect-src');
});

test('a saved theme applies before first paint, under the policy', async ({ page, studio }) => {
  await studio.write('docs/theme.md', '# Theme\n\nText.\n');
  const { summary } = await studio.call('open_doc', { path: 'docs/theme.md' });
  await page.addInitScript(() => localStorage.setItem('doc-canvas:theme', 'dark'));
  await page.goto(String(summary.url), { waitUntil: 'commit' });
  // Set by theme.js in <head>, before the app's module script runs.
  await page.waitForFunction(() => document.readyState !== 'loading');
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');
});
