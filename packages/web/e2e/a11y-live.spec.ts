import { expect, openDoc, test } from './fixtures';
import { claudeInsert, claudePresence } from './claude-client';

const DOC = '# Plan\n\n## Goals\n\nShip the canvas.\n\n## Risks\n\nThe studio may stop.\n';

test('announces Claude’s edit once, naming the section', async ({ page }) => {
  const path = await openDoc(page, DOC);
  const region = page.locator('.dc-shell > [aria-live="polite"]');
  await region.evaluate((el) => {
    const said: string[] = [];
    (window as unknown as { said: string[] }).said = said;
    new MutationObserver(() => {
      if (el.textContent) said.push(el.textContent);
    }).observe(el, { childList: true, characterData: true, subtree: true });
  });
  await claudePresence(page, path, { status: 'Drafting Risks', from: 'may stop.' });
  await claudeInsert(page, path, {
    after: 'may stop.',
    text: ' The page keeps the text and syncs on return.',
    stream: true,
  });
  await expect(region).toHaveText('The AI edited “Risks”.');
  await page.waitForTimeout(1500);
  expect(await page.evaluate(() => (window as unknown as { said: string[] }).said)).toEqual([
    'The AI edited “Risks”.',
  ]);
});

test('the person’s own typing is not announced as Claude’s', async ({ page }) => {
  await openDoc(page, DOC);
  const region = page.locator('.dc-shell > [aria-live="polite"]');
  await page.getByText('Ship the canvas.').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Soon.');
  await page.waitForTimeout(2000);
  await expect(region).toHaveText('');
});

test('edits in two sections close together make one calm announcement', async ({ page }) => {
  const path = await openDoc(page, DOC);
  const region = page.locator('.dc-shell > [aria-live="polite"]');
  await claudePresence(page, path, { status: 'Editing' });
  await claudeInsert(page, path, { after: 'Ship the canvas.', text: ' This month.' });
  await claudeInsert(page, path, { after: 'may stop.', text: ' Rarely.' });
  await expect(region).toHaveText('The AI edited “Goals” and “Risks”.');
});

test('Claude’s first edit is announced even when its presence arrives just after', async ({
  page,
}) => {
  const path = await openDoc(page, DOC);
  const region = page.locator('.dc-shell > [aria-live="polite"]');
  // No presence first: the dev client sends the edit, then its awareness state.
  await claudeInsert(page, path, { after: 'Ship the canvas.', text: ' This month.' });
  await expect(region).toHaveText('The AI edited “Goals”.');
});
