import type { Page } from '@playwright/test';
import { expect, expectMarkdown, openDoc, test } from './fixtures';

const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
const id = () => Math.random().toString(36).slice(2, 8);

const card = (page: Page, title: string) =>
  page.locator('.dc-file').filter({ has: page.getByText(title, { exact: true }) });
const newTitle = (page: Page) => page.getByRole('textbox', { name: 'Title of a new document' });

test('home shows each doc with a picture, its words and when it changed, and searches', async ({
  page,
}) => {
  const n = id();
  await page.request.post('/__dev/seed', {
    data: { path: `ws-${n}/roadmap.md`, markdown: `# Roadmap ${n}\n\nThree words here.\n` },
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Documents' })).toBeVisible();
  await expect(page).toHaveTitle('Documents · doc-canvas');
  const file = card(page, `Roadmap ${n}`);
  await expect(file).toContainText(/5 words, changed (just now|.* ago)/);
  await expect(file).toContainText(`ws-${n}/roadmap.md`);
  // The picture is one that a browser can draw.
  await expect
    .poll(() => file.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
  expect(decodeURIComponent((await file.locator('img').getAttribute('src'))!)).toContain(
    '<p>Three words here.</p>',
  );
  await page.request.post('/__dev/seed', {
    data: { path: `ws-${n}/other.md`, markdown: `# Other ${n}\n` },
  });
  // The list finds what others make while it is open.
  await expect(card(page, `Other ${n}`)).toBeVisible({ timeout: 10_000 });
  const search = page.getByRole('searchbox', { name: 'Search documents' });
  if (await search.count()) {
    await search.fill(`roadmap ${n}`);
    await expect(card(page, `Other ${n}`)).toHaveCount(0);
  }
  await page.evaluate(() => ((window as unknown as { __marker: boolean }).__marker = true));
  await file.getByRole('link').click();
  await expect(page).toHaveURL(new RegExp(`doc=ws-${n}`));
  await expect(page.getByRole('heading', { level: 1, name: `Roadmap ${n}` })).toBeVisible();
  // Without loading the page again.
  expect(await page.evaluate(() => '__marker' in window)).toBe(true);
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Documents' })).toBeVisible();
});

test('the picture of a doc can be drawn whatever is in the text', async ({ page }) => {
  const n = id();
  const texts = [
    '',
    'Bell \u0007 and half a \ud83d character & <b>raw</b>\n',
    '<div>\n<p>raw & open\n</div>\n\n> [!NOTE]\n> A note\n\n$$\na < b\n$$\n\n![x & "y"](a.png "t")\n',
    ':::embed{title="A & B"}\n```html\n<b>\n```\n:::\n\nA line\\\nand [a link](https://a.example/?b&c).\n',
  ];
  for (const [i, markdown] of texts.entries())
    await page.request.post('/__dev/seed', { data: { path: `ws-${n}/${i}.md`, markdown } });
  await page.goto('/');
  // The page draws the first ones only, and the tests beside this one add theirs.
  await page.getByRole('searchbox').fill(`ws-${n}`);
  for (const i of texts.keys()) {
    const file = page.locator(`[data-file=":ws-${n}/${i}.md"]`);
    await file.scrollIntoViewIfNeeded();
    // The one that is loading, beside it, makes way for the one that is shown.
    const picture = file.locator('.dc-file-picture > img');
    await expect
      .poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0);
  }
});

test('a new doc starts from its title alone, and never takes the place of another', async ({
  page,
}) => {
  const title = `Spring fair ${id()}`;
  const path = title.toLowerCase().replace(/ /g, '-');
  const refused: string[] = [];
  page.on('response', (r) => {
    if (r.status() === 409) refused.push(r.url());
  });
  for (const file of [`${path}.md`, `${path}-2.md`]) {
    await page.goto('/');
    await newTitle(page).fill(title);
    await page.keyboard.press('Enter');
    await expect(page.locator('.dc-prose h1')).toHaveText(title);
    await expect(page).toHaveURL(new RegExp(`doc=${file.replace('.', '\\.')}$`));
    await expect(page.locator('.dc-prose')).toBeFocused();
  }
  expect(refused).toEqual([]);
});

test('a doc is renamed on the home page, and keeps its comments and formatting', async ({
  page,
}) => {
  const n = id();
  const path = await openDoc(
    page,
    `---\nowner: Sam\ntitle: Plan ${n}\n---\n\n# Plan ${n}\n\nText with **bold**.\n`,
    `ws-${n}/plan.md`,
  );
  await page.goto('/');
  const file = card(page, `Plan ${n}`);
  await file.getByRole('link').focus();
  await page.keyboard.press('F2');
  const field = page.getByRole('textbox', { name: 'Title of the document' });
  await expect(field).toHaveValue(`Plan ${n}`);
  await field.fill(`Plan: *two* ${n}`);
  await page.keyboard.press('Enter');
  await expect(card(page, `Plan: *two* ${n}`)).toBeVisible();
  await expect(card(page, `Plan: *two* ${n}`).getByRole('link')).toBeFocused();
  await expectMarkdown(page, path, (md) => {
    expect(md).toContain(`owner: Sam\ntitle: "Plan: *two* ${n}"`);
    expect(md).toContain(`# Plan: \\*two\\* ${n}\n\nText with **bold**.\n`);
  });
});

test('a doc is duplicated and deleted on the home page, and Undo brings it back', async ({
  page,
}) => {
  const n = id();
  await openDoc(page, `# Trip ${n}\n\nBy the sea.\n`, `ws-${n}/trip.md`);
  await page.goto('/');
  for (const copy of [`Trip ${n} copy`, `Trip ${n} copy 2`]) {
    await card(page, `Trip ${n}`).hover();
    await page.getByRole('button', { name: `More for Trip ${n}`, exact: true }).click();
    await page.getByRole('menuitem', { name: 'Duplicate' }).click();
    await expect(card(page, copy)).toBeVisible();
  }
  await expectMarkdown(page, `ws-${n}/trip-copy.md`, (md) =>
    expect(md).toBe(`# Trip ${n} copy\n\nBy the sea.\n`),
  );
  const second = card(page, `Trip ${n} copy 2`);
  await second.getByRole('link').focus();
  await page.keyboard.press('Delete');
  await expect(second).toHaveCount(0);
  await expect(page.getByText(`“Trip ${n} copy 2” was deleted.`)).toBeVisible();
  await page.keyboard.press(`${mod}+z`);
  await expect(second).toBeVisible();
  // Another day, when Undo no longer knows of it, it is still in the list of deleted documents.
  await second.getByRole('link').focus();
  await page.keyboard.press('Delete');
  await expect(second).toHaveCount(0);
  await page.reload();
  await page.getByRole('button', { name: /^Deleted/ }).click();
  await page.getByRole('button', { name: `Put back Trip ${n} copy 2`, exact: true }).click();
  await expect(second).toBeVisible();
});

test('a doc that is open elsewhere is not deleted, and the page says why', async ({ page }) => {
  const n = id();
  await openDoc(page, `# Busy ${n}\n\nText.\n`, `ws-${n}/busy.md`);
  const home = await page.context().newPage();
  await home.goto('/');
  await card(home, `Busy ${n}`).getByRole('link').focus();
  await home.keyboard.press('Delete');
  await expect(home.getByRole('alert')).toContainText('open in another tab or window');
  await expect(card(home, `Busy ${n}`)).toBeVisible();
});

test('a doc that cannot be opened is listed with the reason, and its link says it too', async ({
  page,
}) => {
  const path = `ws-${id()}/letter.md`;
  const problem = 'It is not saved as UTF-8 text, and opening it could damage it.';
  await page.request.post('/__dev/damaged', { data: { path, problem, ask: 'Please convert it.' } });
  await page.goto('/');
  await page.getByRole('searchbox').fill(path);
  const file = page.locator(`[data-file=":${path}"]`);
  await expect(file).toContainText(`This document cannot be opened. ${problem}`);
  await expect(file.getByRole('link')).toHaveCount(0);
  await expect(file.getByRole('button', { name: 'Copy a message for the AI' })).toBeVisible();
  await page.goto(`/?doc=${encodeURIComponent(path)}`);
  await expect(page.getByRole('heading', { name: 'This document cannot be opened' })).toBeVisible();
  await expect(page.locator('main')).toContainText(problem);
});

test('Mod-P opens the quick switcher; arrows and Enter open a doc without a reload', async ({
  page,
}) => {
  const n = id();
  await page.request.post('/__dev/seed', {
    data: { path: `ws-${n}/alpha.md`, markdown: `# Alpha plan ${n}\n\nA.\n` },
  });
  await page.request.post('/__dev/seed', {
    data: { path: `ws-${n}/beta.md`, markdown: `# Beta notes ${n}\n\nB.\n` },
  });
  await openDoc(page, `# Start ${n}\n\nHere.\n`);
  await page.evaluate(() => ((window as unknown as { __marker: boolean }).__marker = true));
  await page.locator('.dc-prose').click();
  await page.keyboard.press(`${mod}+p`);
  const dialog = page.getByRole('dialog', { name: 'Switch document' });
  await expect(dialog).toBeVisible();
  const input = dialog.getByRole('combobox', { name: 'Find a document' });
  await expect(input).toBeFocused();
  await input.fill(`${n} plan`);
  await expect(dialog.getByRole('option').first()).toContainText(`Alpha plan ${n}`);
  await input.fill(`ws-${n}`);
  await expect(dialog.getByRole('option')).toHaveCount(2);
  await expect(dialog.getByRole('option').nth(0)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowDown');
  await expect(dialog.getByRole('option').nth(1)).toHaveAttribute('aria-selected', 'true');
  const second = (await dialog.getByRole('option').nth(1).textContent()) ?? '';
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  const title = second.includes('Alpha') ? `Alpha plan ${n}` : `Beta notes ${n}`;
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
  // Same page, no reload: the marker set before switching is still there.
  expect(await page.evaluate(() => (window as unknown as { __marker?: boolean }).__marker)).toBe(
    true,
  );
  await page.goBack();
  await expect(page.getByRole('heading', { level: 1, name: `Start ${n}` })).toBeVisible();

  await page.keyboard.press(`${mod}+p`);
  await expect(dialog).toBeVisible();
  await dialog.getByRole('combobox').fill('zzzz-nothing-matches');
  await expect(dialog).toContainText('No documents match.');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('the quick switcher and home also find a doc by the words in it', async ({ page }) => {
  const n = id();
  await page.request.post('/__dev/seed', {
    data: { path: `ws-${n}/gamma.md`, markdown: `# Gamma\n\n- The **harvest-${n}** begins.\n` },
  });
  await openDoc(page, 'Here.\n');
  await page.locator('.dc-prose').click();
  await page.keyboard.press(`${mod}+p`);
  const dialog = page.getByRole('dialog', { name: 'Switch document' });
  await dialog.getByRole('combobox').fill(`harvest-${n}`);
  // With the line that has them, as a reader sees it.
  await expect(dialog.getByRole('option')).toContainText(`The harvest-${n} begins.`);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Gamma' })).toBeVisible();

  await page.goto('/');
  await page.getByRole('searchbox', { name: 'Search documents' }).fill(`harvest-${n}`);
  await expect(card(page, 'Gamma')).toHaveCount(1);
});

test('the quick switcher also works from the workspace list', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Documents' })).toBeVisible();
  await page.keyboard.press(`${mod}+p`);
  const dialog = page.getByRole('dialog', { name: 'Switch document' });
  await dialog.getByRole('combobox').fill('welcome');
  // The list loads from the studio; wait for the doc before choosing it.
  await expect(dialog.getByRole('option').first()).toContainText('Welcome to doc-canvas');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/doc=welcome\.md/);
  await expect(page.locator('.dc-prose')).toBeVisible();
});

test('home says when the documents could not be listed, and keeps trying', async ({ page }) => {
  let broken = true;
  await page.route('**/api/doc/home', (route) =>
    broken ? route.fulfill({ status: 500, json: { error: 'No.' } }) : route.continue(),
  );
  await openDoc(page, '# Found again\n', 'e2e/found-again.md');
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('The canvas has stopped.');
  broken = false;
  await expect(card(page, 'Found again')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('home changes a title at once while the page is set to suggest, and not one with an open suggestion', async ({
  page,
}) => {
  const n = id();
  const path = await openDoc(page, `# Plan ${n}\n\nText.\n`, `ws-${n}/plan.md`);
  await page.getByRole('radio', { name: 'Suggesting' }).click();
  await page.getByRole('link', { name: 'All files' }).click();
  const rename = async (from: string, to: string) => {
    await card(page, from).getByRole('link').focus();
    await page.keyboard.press('F2');
    await page.getByRole('textbox', { name: 'Title of the document' }).fill(to);
    await page.keyboard.press('Enter');
  };
  await rename(`Plan ${n}`, `Budget ${n}`);
  await expect(card(page, `Budget ${n}`)).toBeVisible();
  await expectMarkdown(page, path, (md) => expect(md).toBe(`# Budget ${n}\n\nText.\n`));
  await page.request.post('/__dev/claude/suggest', {
    data: { doc: path, find: 'Budget', replace: 'Costs', reason: 'Plainer' },
  });
  await rename(`Budget ${n}`, `Budget two ${n}`);
  await expect(page.getByText('The title has a suggestion that is still open.')).toBeVisible();
  await expectMarkdown(page, path, (md) => expect(md).toBe(`# Budget ${n}\n\nText.\n`));
});
