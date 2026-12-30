import AxeBuilder from '@axe-core/playwright';
import { expect, test } from './studio';

const path = 'docs/evenings.md';
const TEXT = `# Two late evenings

The library closes at six. People who work cannot come.

## Why evenings

Visits bunch up on Saturday, and the study tables are full by eleven in the morning.

Two late evenings would spread them over the week, and would cost one more person at the desk.

- Tuesday is quiet
- Thursday is market day

## History

The library opened in 1931. It has moved twice since.

## Next

Ask the board in March.
`;

test('a new draft is read clean, and taken whole or by section', async ({ page, studio }) => {
  await studio.write(path, TEXT);
  const { summary } = await studio.call('open_doc', { path });
  await page.goto(String(summary.url));
  const { text } = await studio.call('read_doc', { path });
  const ids = [...text.matchAll(/\bb[a-z\d]{8}\b/g)].map(([id]) => id);
  const draft = `[${ids[0]}..${ids[1]}]

## Why evenings

Two late evenings would spread the visits over the week.

[${ids.at(-2)}..${ids.at(-1)}]

## Who decides

The board does.
`;
  await studio.call('reshape', { path, draft, reason: 'Cut to half a page' });
  const prose = page.locator('.dc-prose');
  await expect(page.locator('[data-suggestion-card]')).toHaveCount(3);

  await page.getByRole('radio', { name: 'New', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'History' })).toBeHidden();
  await expect(page.getByText('Tuesday is quiet')).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Who decides' })).toBeVisible();
  expect((await prose.innerText()).replace(/\s+/g, ' ')).toContain(
    'Why evenings Two late evenings would spread the visits over the week. Next',
  );
  const { violations } = await new AxeBuilder({ page }).include('.dc-review-bar').analyze();
  expect(violations).toEqual([]);

  await page.getByRole('radio', { name: 'Old', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Who decides' })).toBeHidden();
  await expect(page.getByText('Tuesday is quiet')).toBeVisible();
  // Nobody types into a page that hides words.
  await page.getByText('Ask the board').click();
  await page.keyboard.type('Soon. ');
  await expect(prose).not.toContainText('Soon.');

  // One section stays as it is, and the rest is taken.
  await page.getByRole('button', { name: 'Next suggestion' }).click();
  await expect(page.getByRole('radio', { name: 'Changes' })).toBeChecked();
  await page
    .locator('[data-suggestion-card]', { hasText: 'History' })
    .getByRole('button', { name: /^Reject: / })
    .click();
  await page.getByRole('radio', { name: 'New', exact: true }).click();
  await page.getByRole('button', { name: 'Accept all' }).click();
  await expect(page.locator('.dc-review-bar')).toHaveCount(0);
  await expect(prose).toHaveAttribute('contenteditable', 'true');
  await expect
    .poll(() => studio.file(path))
    .toBe(
      TEXT.replace(
        /Visits bunch[^]*market day/,
        'Two late evenings would spread the visits over the week.',
      ) + '\n## Who decides\n\nThe board does.\n',
    );
});
