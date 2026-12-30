import type { Page } from '@playwright/test';
import { expect, expectMarkdown, openDoc, test } from './fixtures';

const doc = 'Alpha block.\n\nBravo block.\n\nCharlie block.\n';
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

test('a grip appears beside the hovered block and dragging it moves the block', async ({
  page,
}) => {
  const path = await openDoc(page, doc);
  await page.getByText('Alpha block.').hover();
  const grip = page.getByRole('button', { name: 'Block actions' });
  await expect(grip).toBeVisible();
  const alphaBox = (await page.getByText('Alpha block.').boundingBox())!;
  const gripBox = (await grip.boundingBox())!;
  expect(gripBox.x + gripBox.width).toBeLessThanOrEqual(alphaBox.x + 1);
  expect(
    Math.abs(gripBox.y + gripBox.height / 2 - (alphaBox.y + alphaBox.height / 2)),
  ).toBeLessThan(8);

  const charlie = page.getByText('Charlie block.');
  const box = (await charlie.boundingBox())!;
  await grip.dragTo(charlie, { targetPosition: { x: box.width - 2, y: box.height - 2 } });
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('Bravo block.\n\nCharlie block.\n\nAlpha block.\n'),
  );
  // The cursor is at the end of its words, so typing goes on there and replaces nothing.
  await page.keyboard.type(' More.');
  await expectMarkdown(page, path, (md) => expect(md).toContain('Alpha block. More.\n'));
  // Let go where it is already, it is not left selected either.
  await page.getByText('Bravo block.').hover();
  await grip.dragTo(page.getByText('Bravo block.'));
  await page.keyboard.type('!');
  await expectMarkdown(page, path, (md) => expect(md).toContain('Bravo block.!\n'));
});

test('Mod-Shift-Arrow keys move the block with the cursor in it', async ({ page }) => {
  const path = await openDoc(page, doc);
  await page.getByText('Charlie block.').click();
  await page.keyboard.press(`${mod}+Shift+ArrowUp`);
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('Alpha block.\n\nCharlie block.\n\nBravo block.\n'),
  );
  await page.keyboard.press(`${mod}+Shift+ArrowUp`);
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('Charlie block.\n\nAlpha block.\n\nBravo block.\n'),
  );
  // The cursor came along: typing still lands in Charlie.
  await page.keyboard.press('End');
  await page.keyboard.type(' Moved.');
  await page.keyboard.press(`${mod}+Shift+ArrowDown`);
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('Alpha block.\n\nCharlie block. Moved.\n\nBravo block.\n'),
  );
});

test('the block menu duplicates, moves and deletes', async ({ page }) => {
  const path = await openDoc(page, doc);
  const open = async (text: string) => {
    await page.getByText(text, { exact: true }).first().hover();
    await page.getByRole('button', { name: 'Block actions' }).click();
    return page.getByRole('menu', { name: 'Block actions' });
  };
  let menu = await open('Bravo block.');
  await expect(menu.getByRole('menuitem', { name: 'Move up' })).toBeVisible();
  await menu.getByRole('menuitem', { name: 'Duplicate' }).click();
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('Alpha block.\n\nBravo block.\n\nBravo block.\n\nCharlie block.\n'),
  );
  menu = await open('Alpha block.');
  await expect(menu.getByRole('menuitem', { name: 'Move up' })).toBeDisabled();
  await menu.getByRole('menuitem', { name: 'Move down' }).click();
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('Bravo block.\n\nAlpha block.\n\nBravo block.\n\nCharlie block.\n'),
  );
  menu = await open('Charlie block.');
  await menu.getByRole('menuitem', { name: 'Delete' }).click();
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('Bravo block.\n\nAlpha block.\n\nBravo block.\n'),
  );
  // Keyboard: the menu opens from the grip with Enter and runs items with Enter.
  await page.getByText('Alpha block.').hover();
  await page.getByRole('button', { name: 'Block actions' }).focus();
  await page.keyboard.press('Enter');
  menu = page.getByRole('menu', { name: 'Block actions' });
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
});

test('dragging a picture asks for nothing at the address in the file', async ({ page }) => {
  await openDoc(page, 'Before.\n\n![A bike](assets/bike.png)\n\nAfter.\n');
  const stray: string[] = [];
  page.on('request', (r) => {
    if (new URL(r.url()).pathname.startsWith('/assets/')) stray.push(r.url());
  });
  await page.locator('.dc-image').hover();
  const after = page.getByText('After.');
  const box = (await after.boundingBox())!;
  await page
    .getByRole('button', { name: 'Block actions' })
    .dragTo(after, { targetPosition: { x: box.width - 2, y: box.height - 2 } });
  await page.waitForTimeout(300);
  expect(stray).toEqual([]);
});

const LIST = 'Before.\n\n- One\n- Two\n  - Inner a\n  - Inner b\n- Three\n\nAfter.\n';

test('one item of a list moves with the keys, in its list and out of it', async ({ page }) => {
  const path = await openDoc(page, LIST);
  const up = `${mod}+Shift+ArrowUp`;
  const down = `${mod}+Shift+ArrowDown`;
  await page.getByText('Two').click();
  await page.keyboard.press(up);
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('Before.\n\n- Two\n  - Inner a\n  - Inner b\n- One\n- Three\n\nAfter.\n'),
  );
  // An inner item stays among its own.
  await page.getByText('Inner a').click();
  await page.keyboard.press(down);
  await page.keyboard.press(down);
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('Before.\n\n- Two\n  - Inner b\n  - Inner a\n- One\n- Three\n\nAfter.\n'),
  );
  // Past the end of the list it goes on, and comes back into it.
  await page.getByText('Three').click();
  await page.keyboard.press(down);
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('Before.\n\n- Two\n  - Inner b\n  - Inner a\n- One\n\nAfter.\n\n- Three\n'),
  );
  await page.keyboard.press(up);
  await page.keyboard.press('End');
  await page.keyboard.type('!');
  await expectMarkdown(page, path, (md) => expect(md).toContain('- Three!\n\nAfter.'));
});

test('the grip is of the item under the pointer, and drags it', async ({ page }) => {
  const path = await openDoc(page, LIST);
  const grip = page.getByRole('button', { name: 'Block actions' });
  const middle = async (text: string) => {
    const box = (await page.getByText(text, { exact: true }).boundingBox())!;
    return box.y + box.height / 2;
  };
  for (const text of ['One', 'Two', 'Inner b', 'Three']) {
    await page.getByText(text, { exact: true }).hover();
    await expect
      .poll(async () => {
        const box = (await grip.boundingBox())!;
        return Math.abs(box.y + box.height / 2 - (await middle(text)));
      })
      .toBeLessThan(8);
  }
  const one = page.getByText('One', { exact: true });
  await grip.dragTo(one, { targetPosition: { x: 2, y: 2 } });
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('Before.\n\n- Three\n- One\n- Two\n  - Inner a\n  - Inner b\n\nAfter.\n'),
  );
  await one.hover();
  await grip.click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('Before.\n\n- Three\n- Two\n  - Inner a\n  - Inner b\n\nAfter.\n'),
  );
});

test('an item of a numbered list that is dragged out of it keeps its number', async ({ page }) => {
  const path = await openDoc(page, '1. A\n2. B\n3. C\n\nPara one.\n\nPara two.\n');
  await page.getByText('A', { exact: true }).hover();
  const one = page.getByText('Para one.');
  const { width, height } = (await one.boundingBox())!;
  await page
    .getByRole('button', { name: 'Block actions' })
    .dragTo(one, { targetPosition: { x: width - 2, y: height - 2 } });
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('1. B\n2. C\n\nPara one.\n\n1. A\n\nPara two.\n'),
  );
});

/** Drags the block with these words by its handle to a height in the block with the others. */
async function dragBlock(page: Page, words: string, to: string, height: number) {
  await page.getByText(words, { exact: true }).hover();
  const handle = page.getByRole('button', { name: 'Block actions' });
  const from = (await page.getByText(words, { exact: true }).boundingBox())!;
  await expect.poll(async () => Math.abs((await handle.boundingBox())!.y - from.y)).toBeLessThan(8);
  const grip = (await handle.boundingBox())!;
  const box = (await page.getByText(to, { exact: true }).boundingBox())!;
  const x = grip.x + grip.width / 2;
  await page.mouse.move(x, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, grip.y + grip.height / 2 + 8, { steps: 3 });
  await page.mouse.move(x, box.y + box.height * height, { steps: 5 });
  await expect(page.locator('.dc-drop-line')).toBeVisible();
  await expect(page.locator('.prosemirror-dropcursor-block:visible')).toHaveCount(0);
  await page.mouse.up();
  await expect(page.locator('.dc-drop-line')).toBeHidden();
}

test('an item dragged to the end of its list stays in the list', async ({ page }) => {
  const path = await openDoc(page, '1. A\n2. B\n3. C\n\nAfter.\n');
  await dragBlock(page, 'A', 'C', 0.8);
  await expectMarkdown(page, path, (md) => expect(md).toBe('1. B\n2. C\n3. A\n\nAfter.\n'));
  await dragBlock(page, 'B', 'After.', 0.1);
  await expectMarkdown(page, path, (md) => expect(md).toBe('1. C\n2. A\n3. B\n\nAfter.\n'));
  await dragBlock(page, 'B', 'C', 0.1);
  await expectMarkdown(page, path, (md) => expect(md).toBe('1. B\n2. C\n3. A\n\nAfter.\n'));
});

test('a paragraph dropped between two items stays one, and leaves one list', async ({ page }) => {
  const list = '- Alpha\n- Beta\n- Gamma\n\nPara.\n';
  const path = await openDoc(page, list);
  await dragBlock(page, 'Para.', 'Beta', 0.1);
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('- Alpha\n\nPara.\n\n- Beta\n- Gamma\n'),
  );
  await dragBlock(page, 'Para.', 'Gamma', 0.9);
  await expectMarkdown(page, path, (md) => expect(md).toBe(list));
  await dragBlock(page, 'Para.', 'Alpha', 0.1);
  await expectMarkdown(page, path, (md) => expect(md).toBe('Para.\n\n- Alpha\n- Beta\n- Gamma\n'));
  for (let i = 0; i < 3; i++) await page.keyboard.press(`${mod}+z`);
  await expectMarkdown(page, path, (md) => expect(md).toBe(list));
});

test('items are dragged into and out of a list in a list', async ({ page }) => {
  const path = await openDoc(page, LIST);
  await dragBlock(page, 'One', 'Inner a', 0.9);
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('Before.\n\n- Two\n  - Inner a\n  - One\n  - Inner b\n- Three\n\nAfter.\n'),
  );
  await dragBlock(page, 'Inner b', 'Two', 0.2);
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('Before.\n\n- Inner b\n- Two\n  - Inner a\n  - One\n- Three\n\nAfter.\n'),
  );
  // After the last inner item, by how far left the pointer is: here it is under the outer handle.
  await dragBlock(page, 'Inner b', 'One', 0.95);
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('Before.\n\n- Two\n  - Inner a\n  - One\n- Inner b\n- Three\n\nAfter.\n'),
  );
});

test('a table is dragged by its handle, and typing goes on in it', async ({ page }) => {
  const table = '| A | B |\n| --- | --- |\n| one | two |\n';
  const path = await openDoc(page, `${table}\nAlpha block.\n\nBravo block.\n`);
  await page.getByText('one').hover();
  const grip = page.getByRole('button', { name: 'Block actions' });
  const bravo = (await page.getByText('Bravo block.').boundingBox())!;
  const from = (await grip.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(bravo.x + bravo.width - 4, bravo.y + 4, { steps: 5 });
  await page.mouse.move(bravo.x + bravo.width - 4, bravo.y + bravo.height - 3, { steps: 3 });
  await expect(page.locator('.dc-drop-line')).toBeVisible();
  await page.mouse.up();
  await expect(page.locator('.dc-prose > *').last()).toContainText('two');
  await page.keyboard.type('!');
  await expectMarkdown(page, path, (md) =>
    expect(md.replace(/ +/g, ' ').replace(/-+/g, '---')).toBe(
      'Alpha block.\n\nBravo block.\n\n| A | B |\n| --- | --- |\n| one | two! |\n',
    ),
  );
});

test('while suggesting, typing goes on in a block that was dragged', async ({ page }) => {
  await openDoc(page, `# Title\n\n${doc}`);
  await page.getByRole('radio', { name: 'Suggesting' }).click();
  await dragBlock(page, 'Alpha block.', 'Charlie block.', 0.9);
  await expect(page.locator('.dc-prose ins')).toHaveText('Alpha block.');
  await page.keyboard.type(' More.');
  await expect(page.locator('.dc-prose ins')).toHaveText('Alpha block. More.');
  await expect(page.locator('.dc-prose h1')).toHaveText('Title');
  // Up again, before all the others.
  await dragBlock(page, 'Charlie block.', 'Title', 0.1);
  await page.keyboard.type('!');
  await expect(page.locator('.dc-prose ins').first()).toHaveText('Charlie block.!');
});
