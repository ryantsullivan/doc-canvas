import { expect, test } from './studio';

// F7: opening and editing a file written by hand in another Markdown style changes only what the
// person edited; nothing is restyled behind their back.
const HAND = [
  'Notes',
  '=====',
  '',
  '* a point',
  '* another point',
  '',
  'Some _emphasis_ and __strong__ words.',
  '',
  '***',
  '',
  'The last line.',
  '',
].join('\n');

test('typing in a hand-written file changes only that line', async ({ page, studio }) => {
  await studio.write('docs/hand.md', HAND);
  const { summary } = await studio.call('open_doc', { path: 'docs/hand.md' });
  await page.goto(String(summary.url));
  await page.getByText('The last line.').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Typed here.');
  await expect
    .poll(() => studio.file('docs/hand.md'))
    .toBe(HAND.replace('The last line.', 'The last line. Typed here.'));
});

test('opening a hand-written file never rewrites it', async ({ page, studio }) => {
  await studio.write('docs/still.md', HAND);
  const { summary } = await studio.call('open_doc', { path: 'docs/still.md' });
  await page.goto(String(summary.url));
  await expect(page.getByText('The last line.')).toBeVisible();
  await page.waitForTimeout(1200);
  expect(await studio.file('docs/still.md')).toBe(HAND);
});
