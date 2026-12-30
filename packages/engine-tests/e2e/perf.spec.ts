import type { Page } from '@playwright/test';
import { expect, test } from './studio';

// Q4: once the studio runs, a doc opens in under a second, from following the link to the text
// being on screen and editable.
const LONG = [
  '# Handbook',
  '',
  ...Array.from({ length: 120 }, (_, i) => [
    `## Section ${i + 1}`,
    '',
    `Paragraph ${i + 1} explains one part of the process in a few plain sentences, with **bold**, a [link](https://example.com) and \`code\`.`,
    '',
    '- One point',
    '- Another point',
    '',
  ]).flat(),
].join('\n');

/**
 * Milliseconds from the start of navigation until the doc's last heading is on the page and the
 * editor takes input, measured in the page itself: Playwright's polling would add up to half a
 * second of its own.
 */
async function openTime(page: Page, url: string, last: string): Promise<number> {
  await page.goto(url, { waitUntil: 'commit' });
  return page.evaluate(
    (text) =>
      new Promise<number>((resolve) => {
        const ready = () => {
          const prose = document.querySelector('.dc-prose');
          if (prose?.getAttribute('contenteditable') !== 'true') return false;
          return [...prose.querySelectorAll('h2')].some((h) => h.textContent === text);
        };
        if (ready()) return resolve(performance.now());
        const observer = new MutationObserver(() => {
          if (!ready()) return;
          observer.disconnect();
          resolve(performance.now());
        });
        observer.observe(document, { subtree: true, childList: true, attributes: true });
      }),
    last,
  );
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

test('a doc opens in under a second', async ({ page, studio }, testInfo) => {
  await studio.write('docs/warm.md', '# Warm\n\nWarm-up.\n');
  await studio.write('docs/handbook.md', LONG);
  // Warm the browser cache and the studio the way a session does: one doc already opened.
  const warm = await studio.call('open_doc', { path: 'docs/warm.md' });
  await page.goto(String(warm.summary.url));
  await expect(page.getByText('Warm-up.')).toBeVisible();

  const { summary } = await studio.call('open_doc', { path: 'docs/handbook.md' });
  // The median of three opens, so one slow moment on a shared runner does not decide it.
  const times: number[] = [];
  for (let i = 0; i < 3; i++) times.push(await openTime(page, String(summary.url), 'Section 120'));
  testInfo.annotations.push({ type: 'open-ms', description: times.map(Math.round).join(', ') });
  expect(median(times)).toBeLessThan(1000);
});

test('a first open, with a cold cache, is still quick', async ({ page, studio }) => {
  await studio.write('docs/cold.md', LONG);
  const { summary } = await studio.call('open_doc', { path: 'docs/cold.md' });
  expect(await openTime(page, String(summary.url), 'Section 120')).toBeLessThan(2500);
});

const SAID =
  'the team moves each part of the process to a new place where people can see what changed and why it matters'.split(
    ' ',
  );
/** About 125,000 words, as a handbook has them: headings, paragraphs, lists and some tables. */
function veryLong(): string {
  let at = 0;
  const words = (n: number) =>
    Array.from({ length: n }, () => SAID[(at = (at * 7 + 5) % 1009) % SAID.length]).join(' ');
  return Array.from({ length: 450 }, (_, i) => [
    `## Section ${i + 1}`,
    '',
    ...Array.from({ length: 3 }, () => [
      `${words(35)} **${words(3)}** and [${words(2)}](https://a.example) ${words(30)}.`,
      '',
    ]).flat(),
    ...Array.from({ length: 4 }, () => `- ${words(12)}`),
    '',
    ...(i % 4
      ? []
      : ['| A | B |', '| --- | --- |', ...Array(6).fill(`| ${words(6)} | ${words(6)} |`), '']),
  ])
    .flat()
    .join('\n');
}

test('125,000 words open in under two seconds, and a key does not wait', async ({
  page,
  studio,
}, testInfo) => {
  await studio.write('docs/warm.md', '# Warm\n\nWarm-up.\n');
  await studio.write('docs/long.md', veryLong());
  const warm = await studio.call('open_doc', { path: 'docs/warm.md' });
  await page.goto(String(warm.summary.url));
  await expect(page.getByText('Warm-up.')).toBeVisible();
  const { summary } = await studio.call('open_doc', { path: 'docs/long.md' });
  const url = String(summary.url);
  const opened: number[] = [];
  for (let i = 0; i < 3; i++) opened.push(await openTime(page, url, 'Section 450'));

  await page.locator('.dc-prose > p').nth(40).click();
  // The first key also loads what typing needs.
  await page.keyboard.type('a');
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    const keys: number[] = [];
    Object.assign(window, { keys });
    const key = () => {
      const pressed = performance.now();
      // Until the page has been drawn with it.
      requestAnimationFrame(() => setTimeout(() => keys.push(performance.now() - pressed)));
    };
    document.addEventListener('keydown', key, true);
  });
  for (let i = 0; i < 15; i++) {
    await page.keyboard.type('b');
    await page.waitForTimeout(60);
  }
  const keys = await page.evaluate(() => (window as unknown as { keys: number[] }).keys);
  const said = `${opened.map(Math.round).join(', ')}; a key ${Math.round(median(keys))}`;
  testInfo.annotations.push({ type: 'very-long-ms', description: said });
  expect(median(opened)).toBeLessThan(2000);
  expect(median(keys)).toBeLessThan(100);
});
