import AxeBuilder from '@axe-core/playwright';
import { expect, expectMarkdown, openDoc, test } from './fixtures';

const CONFLICTED = [
  '# Plan',
  '',
  '<<<<<<< HEAD',
  'We launch in January.',
  '=======',
  'We launch in February.',
  '>>>>>>> origin/main',
  '',
  'Middle text.',
  '',
  '<<<<<<< HEAD',
  'Risks: time.',
  '=======',
  'Risks: people.',
  '>>>>>>> origin/main',
  '',
].join('\n');

test('git conflicts: keep yours, theirs or both, then resolve (L4)', async ({ page }) => {
  const path = await openDoc(page, '# Plan\n\nBefore.\n');
  await page.request.post('/__dev/conflict', { data: { path, text: CONFLICTED } });

  const view = page.getByRole('region', { name: 'This file has git conflicts' });
  await expect(view).toBeVisible();
  await expect(page.locator('.dc-main > .dc-page')).toBeHidden();
  const first = view.getByRole('group', { name: 'Conflict 1 of 2' });
  await expect(first).toContainText('Yours');
  await expect(first).toContainText('Theirs (origin/main)');
  await expect(first).toContainText('We launch in January.');
  await expect(first).toContainText('We launch in February.');

  const resolve = view.getByRole('button', { name: 'Resolve and save' });
  await expect(resolve).toBeDisabled();
  await first.getByRole('radio', { name: 'Keep theirs' }).check();
  await expect(view).toContainText('1 of 2 chosen');
  await expect(resolve).toBeDisabled();
  await view
    .getByRole('group', { name: 'Conflict 2 of 2' })
    .getByRole('radio', { name: 'Keep both' })
    .check();
  await expect(resolve).toBeEnabled();

  const axe = await new AxeBuilder({ page })
    .include('.dc-conflict')
    .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
    .analyze();
  expect(axe.violations).toEqual([]);

  await resolve.click();
  await expect(view).toBeHidden();
  await expect(page.locator('.dc-prose')).toContainText('We launch in February.');
  // The keys are in the page again, where the first conflict was.
  await expect(page.locator('.dc-prose')).toBeFocused();
  await expectMarkdown(page, path, (md) => {
    expect(md).toMatch(
      /^# Plan\n\nWe launch in February\.\n\nMiddle text\.\n\nRisks: time\.\n+Risks: people\.\n$/,
    );
    expect(md).not.toContain('January');
  });
  await page.keyboard.type('Now ');
  await expectMarkdown(page, path, (md) => expect(md).toContain('Now We launch in February.'));
});

test('choices made on a file that changed since are refused and start over', async ({ page }) => {
  const path = await openDoc(page, 'Before.\n');
  const one = '<<<<<<< HEAD\nA\n=======\nB\n>>>>>>> other\n';
  await page.request.post('/__dev/conflict', { data: { path, text: one } });
  const view = page.getByRole('region', { name: 'This file has git conflicts' });
  await view.getByRole('radio', { name: 'Keep yours' }).check();

  // The file changes on disk again before the person resolves.
  await page.request.post('/__dev/conflict', {
    data: { path, text: '<<<<<<< HEAD\nA2\n=======\nB2\n>>>>>>> other\n' },
  });
  await expect(view).toContainText('A2');
  // The view starts over, so the stale choice is never sent.
  await expect(view.getByRole('radio', { name: 'Keep yours' })).not.toBeChecked();
  await expect(view.getByRole('button', { name: 'Resolve and save' })).toBeDisabled();
});
