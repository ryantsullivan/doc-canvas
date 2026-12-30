import { expect, expectMarkdown, openDoc, test } from './fixtures';
import { openEmpty, selectText } from './menus-helpers';

for (const level of [1, 2, 3, 4, 5, 6]) {
  test(`heading ${level} from its key`, async ({ page }) => {
    const path = await openDoc(page, 'Title\n');
    await page.getByText('Title').click();
    await page.keyboard.press(`ControlOrMeta+Alt+${level}`);
    await expect(page.getByRole('heading', { level, name: 'Title' })).toBeVisible();
    await expectMarkdown(page, path, (md) => expect(md).toBe(`${'#'.repeat(level)} Title\n`));
  });
}

test('paragraphs stay paragraphs', async ({ page }) => {
  const path = await openEmpty(page);
  await page.keyboard.type('One.');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Two.');
  await expectMarkdown(page, path, (md) => expect(md).toBe('One.\n\nTwo.\n'));
});

const marks: [string, string, string][] = [
  ['ControlOrMeta+b', 'bold', 'Make **word** strong.\n'],
  ['ControlOrMeta+i', 'italic', 'Make *word* strong.\n'],
  ['ControlOrMeta+Shift+s', 'strike', 'Make ~~word~~ strong.\n'],
  ['ControlOrMeta+e', 'code', 'Make `word` strong.\n'],
  ['ControlOrMeta+Shift+h', 'highlight', 'Make <mark>word</mark> strong.\n'],
];

for (const [key, name, expected] of marks) {
  test(`${name} on its key, and off again`, async ({ page }) => {
    const path = await openDoc(page, 'Make word strong.\n');
    await selectText(page, 'word');
    await page.keyboard.press(key);
    await expectMarkdown(page, path, (md) => expect(md).toBe(expected));
    await page.keyboard.press(key);
    await expectMarkdown(page, path, (md) => expect(md).toBe('Make word strong.\n'));
  });
}

test('bold and italic as you type, and toggled while typing', async ({ page }) => {
  const path = await openEmpty(page);
  await page.keyboard.type('Plain ');
  await page.keyboard.press('ControlOrMeta+b');
  await page.keyboard.type('strong');
  await page.keyboard.press('ControlOrMeta+b');
  await page.keyboard.type(' and *soft* end');
  await expectMarkdown(page, path, (md) => expect(md).toBe('Plain **strong** and *soft* end\n'));
});

test('a link from the link field, and one typed as a URL', async ({ page }) => {
  const path = await openDoc(page, 'See the docs.\n');
  await selectText(page, 'docs');
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByRole('textbox', { name: 'Link address' }).fill('https://example.com/docs');
  await page.keyboard.press('Enter');
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('See the [docs](https://example.com/docs).\n'),
  );
  await page.keyboard.press('End');
  await page.keyboard.type(' Also https://example.org ok');
  await expect(page.locator('.dc-prose a[href="https://example.org"]')).toBeVisible();
  await expectMarkdown(page, path, (md) => expect(md).toContain('https://example.org'));
});

test('clear formatting removes every mark', async ({ page }) => {
  const path = await openDoc(page, 'A **bold** *it* word.\n');
  await page.getByText('word.').click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+\\');
  await expectMarkdown(page, path, (md) => expect(md).toBe('A bold it word.\n'));
});

test('signs with spaces inside them stay as typed, and signs around words format', async ({
  page,
}) => {
  const path = await openDoc(page, 'Start.\n');
  await page.getByText('Start.').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('5 * 3 * 2 and a == b == c and **strong** words');
  await expect(page.locator('.dc-prose')).toContainText(
    '5 * 3 * 2 and a == b == c and strong words',
  );
  await expect(page.locator('.dc-prose strong')).toHaveText('strong');
  await expect(page.locator('.dc-prose em, .dc-prose mark')).toHaveCount(0);
  await expectMarkdown(page, path, (md) => expect(md).toContain('and **strong** words'));
});

test('the key shown beside each block makes that block', async ({ page }) => {
  await openDoc(page, 'Start.\n');
  for (const [keys, made] of [
    ['Control+Alt+t', 'table'],
    ['Control+Alt+h', 'hr'],
    ['Control+Alt+d', '[data-type="details"], .dc-details'],
    ['Control+Alt+f', '[data-footnote-ref]'],
    ['Control+Shift+b', 'blockquote'],
  ] as const) {
    await page.locator('.dc-prose p').first().click();
    await page.keyboard.press('End');
    await page.keyboard.press(keys);
    await expect(page.locator('.dc-prose').locator(made).first(), keys).toBeVisible();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+z');
  }
});

test('a paragraph in a script from right to left starts at the right', async ({ page }) => {
  await openDoc(page, 'Hello there.\n\nمرحبا بكم\n');
  const gap = (text: string) =>
    page.getByText(text).evaluate((p) => {
      const range = document.createRange();
      range.selectNodeContents(p);
      return p.getBoundingClientRect().right - range.getBoundingClientRect().right;
    });
  expect(await gap('مرحبا بكم')).toBeLessThan(2);
  expect(await gap('Hello there.')).toBeGreaterThan(100);
});

test('a link written as Markdown becomes a link', async ({ page }) => {
  const path = await openDoc(page, 'x\n');
  await page.locator('.dc-prose p').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' see [the plan](https://plan.example/a) and [b](javascript:x) more');
  await expect(page.locator('.dc-prose a')).toHaveText('the plan');
  await expectMarkdown(page, path, (md) =>
    expect(md).toContain('x see [the plan](https://plan.example/a) and '),
  );
  await expect(page.locator('.dc-prose p')).toContainText('and [b](javascript:x) more');
});

test('Control and End goes into a table that ends the document', async ({ page }) => {
  await openDoc(page, 'Words.\n\n| A | B |\n| - | - |\n| c | d |\n');
  await page.locator('.dc-prose p').first().click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('!');
  await expect(page.locator('.dc-prose td').last()).toHaveText('d!');
  await page.keyboard.press('Control+Home');
  await page.keyboard.type('Some ');
  await expect(page.locator('.dc-prose > p').first()).toHaveText('Some Words.');
});
