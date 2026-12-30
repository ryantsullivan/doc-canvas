import AxeBuilder from '@axe-core/playwright';
import { expect, test } from './studio';

const TEXT =
  '# Visits\n\nWe had 120 visits in May, and Dana asked for 20 more.\n\nFew of them came by bus.\n';

test('a fact shows its source, and says when it changed', async ({ page, studio }) => {
  await studio.write('docs/a.md', TEXT);
  await studio.write('data/visits.csv', 'Month,Visits\nApril,95\nMay,120\n');
  const { summary } = await studio.call('open_doc', { path: 'docs/a.md' });
  await page.goto(String(summary.url));
  await studio.call('cite', {
    path: 'docs/a.md',
    facts: [
      { find: '120 visits in May', source: 'data/visits.csv:3' },
      { find: '20 more', source: 'the brief' },
      { find: 'came by bus' },
    ],
  });
  const card = page.getByRole('group', { name: 'Source of this fact' });
  const fact = (words: string) => page.locator('.dc-fact', { hasText: words });

  await fact('120 visits').click();
  await expect(card).toContainText('data/visits.csv, line 3');
  await expect(card).toContainText('May,120');
  await expect(card.getByRole('button', { name: 'Ask AI' })).toHaveCount(0);

  // The status bar leads to the one without a source, which gets one here.
  await page.getByRole('button', { name: '1 fact without a source' }).click();
  await expect(card).toContainText('No source yet');
  const { violations } = await new AxeBuilder({ page }).include('.dc-fact-card').analyze();
  expect(violations).toEqual([]);
  await card.getByRole('button', { name: 'Add a source' }).click();
  await page.keyboard.type('data/none.csv:2');
  await page.keyboard.press('Enter');
  await expect(card.getByRole('alert')).toContainText('no file data/none.csv');
  await card.getByRole('textbox').fill('the driver');
  await page.keyboard.press('Enter');
  await expect(card).toContainText('the driver');
  await expect(page.getByRole('button', { name: 'without a source' })).toHaveCount(0);

  // Another number in the file.
  await studio.write('data/visits.csv', 'Month,Visits\nApril,95\nMay,131\n');
  await page.getByRole('button', { name: '1 fact: the source changed' }).click();
  await expect(card).toContainText('It said: May,120');
  await card.getByRole('button', { name: 'Still right' }).click();
  await expect(card).toContainText('May,131');
  await card.getByRole('button', { name: 'Remove' }).click();
  await expect(fact('120 visits')).toHaveCount(0);

  // The words are as they were, and one that is changed is no fact any more.
  expect(await studio.file('docs/a.md')).toBe(TEXT);
  await page.getByText('20 more').click();
  await page.keyboard.press('Backspace');
  await expect(fact('more')).toHaveCount(0);
});
