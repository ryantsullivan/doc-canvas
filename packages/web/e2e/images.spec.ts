import { crc32, deflateSync } from 'node:zlib';
import { expect, expectMarkdown, openDoc, test } from './fixtures';

// A 2x2 red PNG.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP4z8DAwMDAwMDAAAANBQEBgcTx2AAAAABJRU5ErkJggg==',
  'base64',
);

test('picks a file, saves it next to the doc and edits its alt text', async ({ page }) => {
  const path = await openDoc(page, 'Intro.\n', 'e2e/images/pick.md');
  await page.getByText('Intro.').click();
  const chooser = page.waitForEvent('filechooser');
  await page.evaluate(() => window.__dcRunCommand?.('insert.image'));
  await (await chooser).setFiles({ name: 'red.png', mimeType: 'image/png', buffer: PNG });
  const img = page.locator('.dc-image img');
  await expect(img).toHaveAttribute('src', '/api/doc/files/e2e/images/assets/red.png');
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(2);
  await expectMarkdown(page, path, (md) => expect(md).toBe('Intro.\n\n![](assets/red.png)\n'));

  await page.getByRole('button', { name: 'Add alt text' }).click();
  const alt = page.getByRole('textbox', { name: 'Alt text' });
  await expect(alt).toBeFocused();
  await alt.fill('A red square');
  await page.keyboard.press('Enter');
  await expect(img).toHaveAttribute('alt', 'A red square');
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('Intro.\n\n![A red square](assets/red.png)\n'),
  );
});

test('pastes and drops image files', async ({ page }) => {
  const path = await openDoc(page, 'First.\n\nSecond.\n');
  await page.getByText('First.').click();
  const bytes = [...PNG];
  await page.evaluate((data) => {
    const file = new File([new Uint8Array(data)], 'pasted.png', { type: 'image/png' });
    const dt = new DataTransfer();
    dt.items.add(file);
    const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
    document.querySelector('.dc-prose')!.dispatchEvent(ev);
  }, bytes);
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('First.\n\n![](assets/pasted.png)\n\nSecond.\n'),
  );

  const box = (await page.getByText('Second.').boundingBox())!;
  await page.evaluate(
    ({ data, x, y }) => {
      const file = new File([new Uint8Array(data)], 'dropped.png', { type: 'image/png' });
      const dt = new DataTransfer();
      dt.items.add(file);
      const target = document.elementFromPoint(x, y)!;
      target.dispatchEvent(
        new DragEvent('drop', {
          dataTransfer: dt,
          clientX: x,
          clientY: y,
          bubbles: true,
          cancelable: true,
        }),
      );
    },
    { data: bytes, x: box.x + 5, y: box.y + box.height / 2 },
  );
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('First.\n\n![](assets/pasted.png)\n\nSecond.\n\n![](assets/dropped.png)\n'),
  );
  await expect(page.locator('.dc-image img')).toHaveCount(2);
});

test('shows a calm placeholder while the image uploads', async ({ page }) => {
  await openDoc(page, 'Text.\n');
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route('**/api/doc/assets**', async (route) => {
    await held;
    await route.continue();
  });
  await page.getByText('Text.').click();
  await page.evaluate(
    (data) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(data)], 'slow.png', { type: 'image/png' }));
      document
        .querySelector('.dc-prose')!
        .dispatchEvent(
          new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }),
        );
    },
    [...PNG],
  );
  await expect(page.getByRole('status').filter({ hasText: 'Adding slow.png' })).toBeVisible();
  release();
  await expect(page.locator('.dc-image img')).toBeVisible();
  await expect(page.locator('.dc-image-uploading')).toHaveCount(0);
});

test('an image whose placeholder was deleted during upload still lands in the doc', async ({
  page,
}) => {
  const path = await openDoc(page, 'Text.\n');
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route('**/api/doc/assets**', async (route) => {
    await held;
    await route.continue();
  });
  await page.getByText('Text.').click();
  await page.evaluate(
    (data) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(data)], 'gone.png', { type: 'image/png' }));
      document
        .querySelector('.dc-prose')!
        .dispatchEvent(
          new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }),
        );
    },
    [...PNG],
  );
  await expect(page.locator('.dc-image-uploading')).toHaveCount(1);
  // Replace everything, placeholder spot included, while the file is still on its way.
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('New.');
  await expect(page.locator('.dc-image-uploading')).toHaveCount(0);
  release();
  await expect(page.locator('.dc-image img')).toBeVisible();
  await expectMarkdown(page, path, (md) => expect(md).toContain('![](assets/gone.png)'));
});

/** A gray PNG of this size, in one bit for each pixel. */
function png(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 1;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(Buffer.alloc((1 + Math.ceil(width / 8)) * height))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

test('an image has a size, from its menu and from its edge, and a comment names it', async ({
  page,
}) => {
  const path = await openDoc(page, 'Intro.\n', 'e2e/images/size.md');
  await page.getByText('Intro.').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  const pick = async (id: string, name: string) => {
    const chooser = page.waitForEvent('filechooser');
    await page.evaluate((command) => window.__dcRunCommand?.(command), id);
    await (await chooser).setFiles({ name, mimeType: 'image/png', buffer: png(600, 300) });
  };
  await pick('insert.image', 'wide.png');
  const img = page.locator('.dc-image img');
  await expect(img).toBeVisible();
  // It took the empty line's place, and writing goes on below it.
  await page.keyboard.type('After.');
  await expectMarkdown(page, path, (md) =>
    expect(md).toBe('Intro.\n\n![](assets/wide.png)\n\nAfter.\n'),
  );

  await img.click();
  const bar = page.getByRole('toolbar', { name: 'Image' });
  await bar.getByRole('button', { name: 'Size' }).click();
  await expect(page.getByRole('menuitemradio', { name: 'Original size' })).toBeChecked();
  await page.getByRole('menuitemradio', { name: 'Small' }).click();
  await expect.poll(async () => (await img.boundingBox())!.width).toBeLessThan(250);
  await expectMarkdown(page, path, (md) =>
    expect(md).toMatch(
      /^Intro\.\n\n<img src="assets\/wide\.png" alt="" width="\d+">\n\nAfter\.\n$/,
    ),
  );

  const before = (await img.boundingBox())!;
  await page.mouse.move(before.x + before.width - 4, before.y + before.height / 2);
  await page.mouse.down();
  await page.mouse.move(before.x + before.width + 46, before.y + before.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect
    .poll(async () => Math.round((await img.boundingBox())!.width))
    .toBe(Math.round(before.width) + 100);
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await img.boundingBox())!.width).toBe(before.width);

  await img.click();
  await pick('image.replace', 'other.png');
  await expect(img).toHaveAttribute('src', /other\.png$/);
  await expect(img).toHaveAttribute('width', String(before.width));

  await img.click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Ask AI about this image' })).toBeVisible();
  await page.getByRole('menuitem', { name: 'Comment on this image' }).click();
  const comment = page.getByRole('textbox', { name: 'Comment', exact: true });
  await expect(comment).toHaveValue('');
});

test('a comment on a picture is on the picture, also first in the document', async ({ page }) => {
  const path = await openDoc(page, '![A cat](cat.png)\n\nWords.\n\n![A dog](dog.png)\n');
  const picture = page.locator('.dc-image').first();
  await picture.click();
  await page.keyboard.press('Control+Alt+m');
  const field = page.getByRole('textbox', { name: 'Comment', exact: true });
  await expect(field).toBeFocused();
  await page.keyboard.type('Too dark');
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.dc-thread').getByText('Too dark')).toBeVisible();
  await expect(page.locator('.dc-block-commented')).toHaveCount(1);
  await expect(picture).toBeVisible();
  const saved = await page.request.get(`/__dev/threads?doc=${encodeURIComponent(path)}`);
  const [thread] = Object.values(((await saved.json()) as { threads: object }).threads);
  expect(thread.anchor).toEqual({
    quote: '\uFFFC',
    prefix: '',
    suffix: '\nWords.\n\uFFFC',
    part: { diagram: '', name: 'image', text: 'A cat' },
  });
  // It stays on its picture when text is written above it, and is not handed to the other one.
  await page.locator('.dc-prose p').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' And more.');
  await expect(page.locator('.dc-block-commented')).toHaveCount(1);
  await picture.click();
  await page.keyboard.press('Delete');
  await expect(page.locator('.dc-block-commented')).toHaveCount(0);
  await expect(page.getByText('Too dark')).toBeVisible();
});

test('the bar of a picture covers neither the picture nor the words around it, and asks Claude', async ({
  page,
}) => {
  await openDoc(page, 'Before it.\n\n![A plan](assets/wide.png)\n\nAfter it.\n');
  const img = page.locator('.dc-image img, .dc-image-missing').first();
  await img.click();
  const bar = page.getByRole('toolbar', { name: 'Image' });
  await expect(bar).toBeVisible();
  const box = async (l: typeof bar) => (await l.boundingBox())!;
  const [b, i] = [await box(bar), await box(img)];
  expect(b.y + b.height <= i.y || b.y >= i.y + i.height).toBe(true);
  // Alt text is saved without the page going elsewhere, and the picture stays selected.
  await bar.getByRole('button', { name: /alt text/i }).click();
  await page.getByRole('textbox', { name: 'Alt text' }).fill('The plan');
  const top = await page.evaluate(() => scrollY);
  await page.keyboard.press('Enter');
  await expect(bar).toBeVisible();
  expect(await page.evaluate(() => scrollY)).toBe(top);
  await expect(page.locator('.dc-prose')).toBeFocused();

  await bar.getByRole('button', { name: 'Ask AI' }).click();
  await expect(page.locator('.dc-thread')).toContainText('The image');
});

test('a picture on another website is not asked for, and the page says why and what to do', async ({
  page,
}) => {
  await openDoc(
    page,
    'Before.\n\n![A bike](https://pictures.example/bike.png)\n\n![](assets/none.png)\n',
  );
  const boxes = page.locator('.dc-image-missing');
  await expect(boxes).toHaveCount(2);
  await expect(boxes.first()).toContainText('Pictures from other websites are not loaded');
  await expect(boxes.last()).toContainText('There is no picture at this place in the project.');
  const chooser = page.waitForEvent('filechooser');
  await boxes.first().getByRole('button', { name: 'Add a copy' }).click();
  await chooser;
});

test('a picture put in near the foot of the window comes into view', async ({ page }) => {
  await openDoc(page, `${Array.from({ length: 40 }, (_, i) => `Line ${i}.`).join('\n\n')}\n`);
  const line = page.getByText('Line 20.', { exact: true });
  await line.evaluate((el) => scrollBy(0, el.getBoundingClientRect().bottom - innerHeight + 60));
  await line.click();
  const chooser = page.waitForEvent('filechooser');
  await page.evaluate(() => window.__dcRunCommand?.('insert.image'));
  await (
    await chooser
  ).setFiles({ name: 'tall.png', mimeType: 'image/png', buffer: png(300, 240) });
  await expect(page.locator('.dc-image img')).toBeInViewport({ ratio: 1 });
});
