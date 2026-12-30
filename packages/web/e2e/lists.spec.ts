import { expect, expectMarkdown, openDoc, test } from './fixtures';

test('a mixed list shows plain items as bullets, without a checkbox', async ({ page }) => {
  await openDoc(page, '- Plain item\n- [ ] Open task\n- [x] Done task\n');
  const items = page.locator('ul[data-type="taskList"] > li');
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toHaveAttribute('data-plain', '');
  await expect(items.nth(0).getByRole('checkbox')).toHaveCount(0);
  await expect(items.nth(1).getByRole('checkbox')).not.toBeChecked();
  await expect(items.nth(2).getByRole('checkbox')).toBeChecked();
});

test('Tab and Shift-Tab nest and lift list items', async ({ page }) => {
  const path = await openDoc(page, '- One\n- Two\n');
  await page.getByText('Two').click();
  await page.keyboard.press('Tab');
  await expectMarkdown(page, path, (md) => expect(md).toBe('- One\n  - Two\n'));
  await page.keyboard.press('Shift+Tab');
  await expectMarkdown(page, path, (md) => expect(md).toBe('- One\n- Two\n'));
});

test('nests a numbered list and keeps it numbered', async ({ page }) => {
  const path = await openDoc(page, '1. One\n2. Two\n3. Three\n');
  await page.getByText('Three').click();
  await page.keyboard.press('Tab');
  await expectMarkdown(page, path, (md) => expect(md).toBe('1. One\n2. Two\n   1. Three\n'));
});

test('tasks tick from the keyboard and with a click', async ({ page }) => {
  const path = await openDoc(page, '- [ ] Write the draft\n- [ ] Ask for review\n');
  await page.getByText('Write the draft', { exact: true }).click();
  await page.keyboard.press('ControlOrMeta+Enter');
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('- [x] Write the draft\n- [ ] Ask for review\n'),
  );
  await page.keyboard.press('ControlOrMeta+Enter');
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('- [ ] Write the draft\n- [ ] Ask for review\n'),
  );
  await page.getByRole('checkbox').nth(1).click();
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('- [ ] Write the draft\n- [x] Ask for review\n'),
  );
});

test('plain items in a mixed list nest with Tab too', async ({ page }) => {
  const path = await openDoc(page, '- Plain\n- [ ] Task\n');
  await page.getByText('Task', { exact: true }).click();
  await page.keyboard.press('Tab');
  await expectMarkdown(page, path, (md) => expect(md).toBe('- Plain\n  - [ ] Task\n'));
});

test('a finished task strikes its own words, not the open points under it', async ({ page }) => {
  await openDoc(page, '- [x] Book the review\n  - [ ] Invite the team\n');
  const struck = (text: string) =>
    page.getByText(text, { exact: true }).evaluate((el) => {
      for (let n: Element | null = el; n; n = n.parentElement)
        if (getComputedStyle(n).textDecorationLine.includes('line-through')) return true;
      return false;
    });
  expect(await struck('Book the review')).toBe(true);
  expect(await struck('Invite the team')).toBe(false);
});
