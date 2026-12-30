import type { Page } from '@playwright/test';
import { expect, expectMarkdown, openDoc, test } from './fixtures';

const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
const id = () => Math.random().toString(36).slice(2, 8);

async function seed(page: Page, path: string, markdown: string) {
  const res = await page.request.post('/__dev/seed', { data: { path, markdown } });
  expect(res.ok()).toBeTruthy();
}

test('typing @ opens a doc picker that inserts a relative Markdown link', async ({ page }) => {
  const n = id();
  await seed(page, `links-${n}/specs/target.md`, `# Target spec ${n}\n\nBody.\n`);
  await seed(page, `links-${n}/specs/other.md`, `# Other notes ${n}\n\nBody.\n`);
  const path = await openDoc(page, 'See\n', `links-${n}/plans/source.md`);
  await page.getByText('See').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' @');
  const list = page.getByRole('listbox');
  await expect(list).toBeVisible();
  await expect(page.locator('.dc-prose')).toHaveAttribute('aria-controls', 'dc-doc-picker');
  await page.keyboard.type(`targ${n}`);
  await expect(list.getByRole('option')).toHaveCount(1);
  await expect(list.getByRole('option').first()).toContainText(`Target spec ${n}`);
  await expect(list.getByRole('option').first()).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(list).toHaveCount(0);
  await expect(page.locator('.dc-prose a')).toHaveText(`Target spec ${n}`);
  await page.keyboard.type('today.');
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe(`See [Target spec ${n}](../specs/target.md) today.\n`),
  );
});

test('Escape closes the picker and leaves the @ as text', async ({ page }) => {
  const path = await openDoc(page, 'Mail\n');
  await page.getByText('Mail').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' @');
  await expect(page.getByRole('listbox')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await page.keyboard.type('x');
  await expectMarkdown(page, path, (md) => expect(md).toBe('Mail @x\n'));
});

test('Mod-click on a doc link opens it; the target lists its backlinks', async ({ page }) => {
  const n = id();
  const target = `links-${n}/target.md`;
  await seed(page, target, `# Target ${n}\n\nThe page others link to.\n`);
  await seed(
    page,
    `links-${n}/elsewhere.md`,
    `# Elsewhere ${n}\n\nAlso see [it](./target.md#top) here.\n`,
  );
  await openDoc(
    page,
    `# Source ${n}\n\nRead [the target](target.md) first.\n`,
    `links-${n}/source.md`,
  );
  // A plain click edits the link text; Mod-click follows it.
  await page.getByRole('link', { name: 'the target' }).click();
  await expect(page).toHaveURL(/source\.md/);
  await page
    .getByRole('link', { name: 'the target' })
    .click({ modifiers: [mod === 'Meta' ? 'Meta' : 'Control'] });
  await expect(page).toHaveURL(new RegExp(`doc=${encodeURIComponent(target)}`));
  await expect(page.getByRole('heading', { level: 1, name: `Target ${n}` })).toBeVisible();

  const backlinks = page.getByRole('region', { name: 'Linked from' });
  await expect(backlinks.getByRole('link')).toHaveCount(2);
  await expect(backlinks.getByRole('link', { name: new RegExp(`Source ${n}`) })).toBeVisible();
  await expect(backlinks).toContainText('Also see it here.');
  await backlinks.getByRole('link', { name: new RegExp(`Elsewhere ${n}`) }).click();
  await expect(page.getByRole('heading', { level: 1, name: `Elsewhere ${n}` })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { level: 1, name: `Target ${n}` })).toBeVisible();
});

test('no "Linked from" section when nothing links to the doc', async ({ page }) => {
  await openDoc(page, '# Alone\n\nNobody links here.\n');
  await expect(page.getByRole('heading', { level: 1, name: 'Alone' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Linked from' })).toHaveCount(0);
});

test('the cursor in a link shows where it goes, and opens, copies, edits or removes it', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await context.route('https://plan.example/**', (r) => r.fulfill({ body: 'The plan' }));
  const doc = await openDoc(page, 'See [the plan](https://plan.example/launch "Launch") first.\n');
  const card = page.getByRole('toolbar', { name: 'Link' });
  const link = page.locator('.dc-prose a');
  await link.click();
  await expect(card).toBeVisible();

  const opened = context.waitForEvent('page');
  await card.getByRole('button', { name: 'Open plan.example/launch' }).click();
  const tab = await opened;
  expect(tab.url()).toBe('https://plan.example/launch');
  await tab.close();

  await card.getByRole('button', { name: 'Copy link' }).click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe('https://plan.example/launch');

  // Mod-K edits the whole link, wherever in it the cursor is.
  await expect(page.locator('.dc-prose')).toBeFocused();
  await page.keyboard.press('ControlOrMeta+k');
  const field = page.getByRole('textbox', { name: 'Link address' });
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('https://plan.example/launch');
  await page.keyboard.type('plan.example/next');
  await page.keyboard.press('Enter');
  await expectMarkdown(page, doc, (md) =>
    expect(md).toBe('See [the plan](https://plan.example/next "Launch") first.\n'),
  );

  await link.click();
  await page.keyboard.press('Alt+F10');
  await expect(card.getByRole('button', { name: 'Open plan.example/next' })).toBeFocused();
  await page.keyboard.press('End');
  await expect(card.getByRole('button', { name: 'Remove link' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(card).toBeHidden();
  await expectMarkdown(page, doc, (md) => expect(md).toBe('See the plan first.\n'));

  // Nothing outside a link, and typing there is undisturbed.
  await page.locator('.dc-prose p').click();
  await expect(card).toBeHidden();
});

test('the link card keeps doc links as they are, and acts on the link it shows', async ({
  page,
}) => {
  const doc = await openDoc(
    page,
    '[API](api.md) and [one](https://one.example)[two](https://two.example)\n',
  );
  const field = page.getByRole('textbox', { name: 'Link address' });
  await page.locator('.dc-prose a', { hasText: 'API' }).click();
  await page.keyboard.press('ControlOrMeta+k');
  await expect(field).toHaveValue('api.md');
  await page.keyboard.press('Enter');
  await expect(field).toBeHidden();
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('specs/api.md');
  await page.keyboard.press('Enter');
  await expectMarkdown(page, doc, (md) => expect(md).toContain('[API](specs/api.md)'));

  // An address the page would not follow is refused, and the link stays as it was.
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('file:///tmp/a.pdf');
  await page.keyboard.press('Enter');
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await page.keyboard.press('Escape');
  await expectMarkdown(page, doc, (md) => expect(md).toContain('[API](specs/api.md)'));

  // Clicking into another link leaves the field and goes on in the page.
  await page.keyboard.press('ControlOrMeta+k');
  await expect(field).toBeFocused();
  await page.locator('.dc-prose a', { hasText: 'one' }).click();
  await expect(field).toBeHidden();
  await expect(page.locator('.dc-prose')).toBeFocused();

  // The cursor between two links that touch: the card is for the one before it.
  await page.locator('.dc-prose a', { hasText: 'one' }).click();
  await page.keyboard.press('End');
  for (let i = 0; i < 'two'.length; i++) await page.keyboard.press('ArrowLeft');
  const card = page.getByRole('toolbar', { name: 'Link' });
  await expect(card.getByRole('button', { name: 'Open one.example' })).toBeVisible();
  await card.getByRole('button', { name: 'Remove link' }).click();
  await expectMarkdown(page, doc, (md) =>
    expect(md).toContain('and one[two](https://two.example)'),
  );
});

test('the link card stays inside a narrow window', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 700 });
  await openDoc(page, 'Some words then [end](https://plan.example/a/long/address/for/this).\n');
  await page.locator('.dc-prose a').click();
  const card = page.getByRole('toolbar', { name: 'Link' });
  await expect(card).toBeVisible();
  await expect(async () => {
    const box = (await card.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(420);
  }).toPass({ timeout: 3000 });
});

test('the same address over a longer selection links all of it', async ({ page }) => {
  const doc = await openDoc(page, 'See [the plan](https://plan.example) today.\n');
  await page.locator('.dc-prose p').click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.getByRole('textbox', { name: 'Link address' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expectMarkdown(page, doc, (md) =>
    expect(md).toBe('[See the plan today.](https://plan.example)\n'),
  );

  // Not when it holds two: which one to spread is anyone's guess.
  const two = '[a](https://one.example) and [b](assets/b.pdf)\n';
  const other = await openDoc(page, two);
  await page.locator('.dc-prose p').click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+k');
  const field = page.getByRole('textbox', { name: 'Link address' });
  await expect(field).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(field).toBeHidden();
  await expectMarkdown(page, other, (md) => expect(md).toBe(two));
});

test('removing a link whose words are gone leaves plain typing', async ({ page }) => {
  const doc = await openDoc(
    page,
    'First.\n\nSee [one](https://one.example)[ab](https://plan.example) first.\n',
  );
  const card = page.getByRole('toolbar', { name: 'Link' });
  await page.locator('.dc-prose a').last().click();
  await expect(card).toBeVisible();
  await page.keyboard.press('Home');
  await expect(card).toBeHidden();
  for (let i = 0; i < 'See oneab'.length; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: 'Remove link' }).click();
  await page.keyboard.type('xy');
  await expectMarkdown(page, doc, (md) =>
    expect(md).toBe('First.\n\nSee [one](https://one.example)xy first.\n'),
  );
});

test('a file name that is typed stays text, and an address becomes a link', async ({ page }) => {
  await openDoc(page, 'Alpha\n');
  await page.getByText('Alpha').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' README.md and run.sh, then example.org/a.md and www.read.md now');
  await expect(page.locator('.dc-prose a')).toHaveText(['example.org/a.md', 'www.read.md']);
});
