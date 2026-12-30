import { expect, test } from './studio';

// R7: an embedded HTML page runs in a sandboxed frame on the frame origin. It can run its own
// scripts, but cannot reach the canvas, its cookie or the network.
const PROBE = `<!doctype html>
<html><body><h1>Probe</h1>
<script type="module" src="module.js"></script>
<script src="probe.js"></script>
</body></html>`;

const PROBE_JS = `
(async () => {
  const out = { ownScript: true };
  // The module script (a CORS request from the opaque origin) runs before this one finishes.
  for (let i = 0; i < 100 && !window.moduleRan; i++) await new Promise((r) => setTimeout(r, 20));
  out.module = window.moduleRan === true;
  try { out.cookie = document.cookie; } catch { out.cookie = 'blocked'; }
  try { out.parent = String(window.parent.document.title); } catch { out.parent = 'blocked'; }
  try { await fetch(${JSON.stringify('CANVAS')} + '/api/doc/workspace'); out.canvasApi = 'reached'; }
  catch { out.canvasApi = 'blocked'; }
  try { await fetch('https://blocked.invalid/'); out.network = 'reached'; } catch { out.network = 'blocked'; }
  out.origin = self.origin;
  parent.postMessage({ probe: out }, '*');
})();
`;

test('an embedded page runs sandboxed on the frame origin', async ({ page, studio }) => {
  await studio.write('docs/host.md', '# Host\n\nText.\n');
  const { summary } = await studio.call('open_doc', { path: 'docs/host.md' });
  await page.goto(String(summary.url));
  await expect(page.getByText('Text.')).toBeVisible();
  const canvas = new URL(page.url()).origin;
  await studio.write('docs/probe/index.html', PROBE);
  await studio.write('docs/probe/module.js', 'window.moduleRan = true;\nexport {};\n');
  await studio.write('docs/probe/probe.js', PROBE_JS.replace('"CANVAS"', JSON.stringify(canvas)));

  const frame = await page.evaluate(
    async () => (await (await fetch('/api/doc/workspace')).json()).frame,
  );
  expect(frame).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[\w-]+$/);
  expect(new URL(frame).origin).not.toBe(canvas);

  const result = await page.evaluate(
    (src) =>
      new Promise<Record<string, unknown>>((resolve) => {
        addEventListener('message', (e) => {
          if (e.data?.probe) resolve(e.data.probe);
        });
        const iframe = document.createElement('iframe');
        iframe.setAttribute('sandbox', 'allow-scripts');
        iframe.src = src;
        document.body.append(iframe);
      }),
    `${frame}/repo/docs/probe/index.html`,
  );
  expect(result).toEqual({
    ownScript: true,
    module: true,
    cookie: 'blocked',
    parent: 'blocked',
    canvasApi: 'blocked',
    network: 'blocked',
    origin: 'null',
  });
});

test('the canvas refuses to frame any other origin', async ({ page, studio }) => {
  await studio.write('docs/host.md', '# Host\n\nText.\n');
  const { summary } = await studio.call('open_doc', { path: 'docs/host.md' });
  await page.goto(String(summary.url));
  const violations: string[] = [];
  page.on('console', (m) => {
    if (m.text().startsWith('frame-blocked')) violations.push(m.text());
  });
  await page.evaluate(() => {
    document.addEventListener('securitypolicyviolation', (e) =>
      console.warn(`frame-blocked ${e.violatedDirective}`),
    );
    const iframe = document.createElement('iframe');
    iframe.src = 'https://blocked.invalid/';
    document.body.append(iframe);
  });
  await expect.poll(() => violations).toEqual(['frame-blocked frame-src']);
});

test('a part of another file keeps what it shows when it is cut and pasted', async ({
  page,
  studio,
}) => {
  const part = ':::embed{src=../costs.sheet kind=sheet view="Unit costs!A1:B9" height=320}\n:::';
  await studio.write('docs/host.md', `# Host\n\n${part}\n\nLast.\n`);
  const { summary } = await studio.call('open_doc', { path: 'docs/host.md' });
  await page.goto(String(summary.url));
  const block = page.locator('.dc-live');
  // There is no such workbook here, which the block says.
  await expect(block.getByRole('button', { name: 'Try again' })).toBeVisible();
  await block.locator('b').click();
  await expect(block).toHaveAttribute('data-selected', 'true');
  await page.keyboard.press('ControlOrMeta+x');
  await expect(block).toHaveCount(0);
  await page.getByText('Last.').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.press('ControlOrMeta+v');
  await expect(block).toHaveCount(1);
  await expect.poll(() => studio.file('docs/host.md')).toContain(`Last.\n\n${part}`);
});
