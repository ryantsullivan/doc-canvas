import AxeBuilder from '@axe-core/playwright';
import { expect, test } from './studio';

test('what is rejected reaches Claude, and a rule needs a yes', async ({ page, studio }) => {
  const path = 'docs/a.md';
  await studio.write(path, '# Visits\n\nWe had about 120 visits in May.\n');
  const { summary } = await studio.call('open_doc', { path });
  await page.goto(String(summary.url));
  await studio.call('propose_edit', {
    path,
    find: 'about',
    replace: 'approximately',
    reason: 'More formal',
  });
  await page.getByRole('button', { name: /^Reject: / }).click();
  await expect
    .poll(async () => (await studio.call('read_doc', { path })).text)
    .toContain('- "approximately" for "about" (More formal)');

  await studio.call('offer_rule', {
    path,
    rule: 'Write about, not approximately.',
    why: 'You rejected "approximately".',
  });
  const card = page.getByRole('region', { name: 'Should the AI write by this rule?' });
  await expect(card).toContainText('You rejected');
  const { violations } = await new AxeBuilder({ page }).include('.dc-rule').analyze();
  expect(violations).toEqual([]);
  await card.getByRole('textbox').fill('Prefer about to approximately.');
  await card.getByRole('button', { name: 'Yes, in every document' }).click();
  await expect(card).toHaveCount(0);
  await expect.poll(() => studio.file('writing-style.md')).toContain('\n- Prefer about to');
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Writing style' })).toBeVisible();
});
