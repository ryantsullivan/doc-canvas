import { expect, openDoc, test } from './fixtures';
import { selectText } from './menus-helpers';

const DOC =
  '# Checkout redesign\n\nWe will cut the checkout from four steps to two by the end of the quarter.\n';

for (const width of [360, 390, 560, 700, 1024]) {
  test(`fits a ${width} px window without scrolling sideways`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const path = await openDoc(page, DOC);
    // Two-digit counts are the widest the review bar gets.
    for (const word of [
      'We',
      'will',
      'cut',
      'the',
      'checkout',
      'from',
      'four',
      'steps',
      'to',
      'two',
    ])
      await page.request.post('/__dev/claude/suggest', {
        data: { doc: path, find: word, replace: word.toUpperCase(), reason: 'Louder.' },
      });
    await expect(page.locator('.dc-review-bar')).toBeVisible();
    // The widest the bar gets, with the studio gone.
    await page.request.post('/__dev/claude/insert', {
      data: { doc: path, after: 'quarter.', text: ' Soon.' },
    });
    await expect(page.locator('.dc-prose')).toContainText('Soon.');
    await page.request.post(`/__dev/pause?doc=${encodeURIComponent(path)}&paused=1`);
    await expect(page.locator('.dc-connection')).toHaveAttribute('data-status', 'offline');
    await expect(page.locator('.dc-connection')).toBeVisible();

    const layout = await page.evaluate(() => {
      const box = (el: Element | null) => el?.getBoundingClientRect() ?? null;
      const controls = [...document.querySelectorAll('.dc-topbar-actions button')]
        .filter((b) => b.getClientRects().length)
        .map((b) => {
          const r = b.getBoundingClientRect();
          return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
        });
      const home = document.querySelector('.dc-breadcrumb-home') as HTMLElement;
      return {
        scroll: document.documentElement.scrollWidth,
        inner: innerWidth,
        controls,
        barOverflow: (() => {
          const bar = document.querySelector('.dc-topbar')!;
          return bar.scrollWidth - bar.clientWidth;
        })(),
        offlineShown: (() => {
          const r = document.querySelector('.dc-connection')!.getBoundingClientRect();
          return r.width > 20;
        })(),
        homeCut:
          home.scrollWidth > home.clientWidth + 1 ||
          [...document.querySelectorAll('.dc-topbar-actions > *')].some((el) => {
            const a = box(home)!;
            const b = el.getBoundingClientRect();
            return a.right > b.left && b.right > a.left && a.bottom > b.top && b.bottom > a.top;
          }),
        bar: box(document.querySelector('.dc-review-bar')),
        toggle: box(document.querySelector('.dc-panel-toggle')),
      };
    });
    expect(layout.scroll).toBe(layout.inner);
    for (const c of layout.controls) expect(c.right).toBeLessThanOrEqual(layout.inner);
    const { controls } = layout;
    for (const [i, a] of controls.entries())
      for (const b of controls.slice(i + 1)) {
        const apart =
          a.right <= b.left + 0.5 ||
          b.right <= a.left + 0.5 ||
          a.bottom <= b.top + 0.5 ||
          b.bottom <= a.top + 0.5;
        expect(apart, 'top bar controls never overlap').toBe(true);
      }
    expect(layout.barOverflow, 'the top bar holds its controls').toBeLessThanOrEqual(0);
    expect(layout.offlineShown, 'offline is said in words, not only a colour').toBe(true);
    expect(layout.homeCut, 'the link home is shown whole').toBe(false);
    const { bar, toggle } = layout;
    expect(bar!.right, 'the review bar stays inside the window').toBeLessThanOrEqual(layout.inner);
    if (bar && toggle) {
      const apart =
        bar.right <= toggle.left || toggle.right <= bar.left || bar.bottom <= toggle.top;
      expect(apart, 'the review bar and the comments button do not overlap').toBe(true);
    }
  });
}

test('the find bar sits right below the top bar', async ({ page }) => {
  for (const width of [360, 600, 1024]) {
    await page.setViewportSize({ width, height: 800 });
    const path = await openDoc(page, DOC);
    await page.request.post('/__dev/claude/insert', {
      data: { doc: path, after: 'quarter.', text: ' Soon.' },
    });
    await expect(page.locator('.dc-prose')).toContainText('Soon.');
    await page.locator('.dc-prose p').click();
    await page.keyboard.press('ControlOrMeta+f');
    const find = page.locator('.dc-find');
    await expect(find).toBeVisible();
    const [bar, box] = await Promise.all([
      page.locator('.dc-topbar').boundingBox(),
      find.boundingBox(),
    ]);
    expect(box!.y, `at ${width} px`).toBeGreaterThanOrEqual(bar!.y + bar!.height);
    expect(box!.y - (bar!.y + bar!.height), `at ${width} px`).toBeLessThan(24);
  }
});

test('typing never changes the top bar’s height', async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 800 });
  await openDoc(page, DOC);
  const bar = page.locator('.dc-topbar');
  const before = (await bar.boundingBox())!.height;
  await page.locator('.dc-prose p').click();
  const heights = new Set<number>();
  for (const ch of 'More words here.') {
    await page.keyboard.type(ch);
    heights.add((await bar.boundingBox())!.height);
  }
  expect([...heights]).toEqual([before]);
});

test('the review bar moves clear of the open comments panel', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 800 });
  const path = await openDoc(page, DOC);
  for (const word of 'We will cut the checkout from four steps to two'.split(' '))
    await page.request.post('/__dev/claude/suggest', {
      data: { doc: path, find: word, replace: word.toUpperCase(), reason: 'Louder.' },
    });
  const bar = page.locator('.dc-review-bar');
  await expect(bar).toBeVisible();
  await page.getByRole('button', { name: /^Comments/ }).click();
  const panel = page.locator('.dc-side-panel[data-mode="panel"]');
  await expect(panel).toBeVisible();
  // A docked suggestion card sits above the bar, whatever the bar's height.
  await page.getByRole('button', { name: 'Next suggestion' }).click();
  const dock = page.locator('.dc-suggestion-dock');
  await expect(dock).toBeVisible();
  // Also with a larger font, where the bar no longer fits on one row.
  for (const font of ['16px', '22px']) {
    await page.evaluate((size) => (document.documentElement.style.fontSize = size), font);
    for (const width of [900, 820, 800, 760]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(async () => {
        const p = (await panel.boundingBox())!;
        const d = (await dock.boundingBox())!;
        expect(d.y + d.height, `${width} px, ${font}`).toBeLessThan((await bar.boundingBox())!.y);
        expect(d.x + d.width, `${width} px, ${font}`).toBeLessThanOrEqual(p.x);
        for (const part of [bar, bar.getByRole('button', { name: 'Reject all' })]) {
          const b = (await part.boundingBox())!;
          expect(b.x + b.width, `${width} px, ${font}`).toBeLessThanOrEqual(p.x);
          expect(b.x, `${width} px, ${font}`).toBeGreaterThan(0);
        }
      }).toPass({ timeout: 3000 });
    }
  }
});

test('the top bar holds its widest labels at every width', async ({ page }) => {
  const path = await openDoc(page, DOC);
  await page.request.post('/__dev/claude/insert', {
    data: { doc: path, after: 'quarter.', text: ' Soon.' },
  });
  await expect(page.locator('.dc-prose')).toContainText('Soon.');
  await page.getByRole('button', { name: 'More for the review' }).click();
  await page.getByRole('menuitemradio', { name: /^In review/ }).click();
  for (const width of [641, 650, 720, 759, 761, 800, 960, 970]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(async () => {
      const { file, link, actions } = await page.evaluate(() => {
        const r = (s: string) => {
          const { left, right, top, bottom } = document.querySelector(s)!.getBoundingClientRect();
          return { left, right, top, bottom };
        };
        return {
          file: r('.dc-title-field'),
          link: r('.dc-breadcrumb-home'),
          actions: r('.dc-topbar-actions'),
        };
      });
      expect(file.right - file.left, `file name at ${width}`).toBeGreaterThan(24);
      for (const el of [file, link])
        expect(
          el.right <= actions.left || el.bottom <= actions.top,
          `the breadcrumb is clear of the controls at ${width}`,
        ).toBe(true);
      expect(actions.right).toBeLessThanOrEqual(width);
    }).toPass({ timeout: 3000 });
  }
});

test('the selection toolbar stays inside a window narrower than itself', async ({ page }) => {
  for (const width of [560, 400, 320]) {
    await page.setViewportSize({ width, height: 700 });
    await openDoc(page, 'Pick a word near the end of this rather long line of words.\n');
    for (const word of ['Pick', 'words']) {
      await selectText(page, word);
      const bar = page.locator('.dc-bubble');
      await expect(bar).toBeVisible();
      await expect(async () => {
        const box = (await bar.boundingBox())!;
        expect(box.x, `${word} at ${width}`).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width, `${word} at ${width}`).toBeLessThanOrEqual(width);
      }).toPass({ timeout: 3000 });
    }
  }
});

test('zoomed in to 400%, the bars scroll away and leave the page to the words', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 225 });
  const lines = Array.from({ length: 30 }, (_, i) => `Line ${i + 1}.`).join('\n\n');
  await openDoc(page, `# Plan\n\n${lines}\n`);
  await page.getByText('Line 15.').scrollIntoViewIfNeeded();
  await expect(page.locator('.dc-topbar')).not.toBeInViewport();
  await expect(page.locator('.dc-statusbar')).not.toBeInViewport();
  await page.evaluate(() => scrollTo(0, 0));
  await expect(page.locator('.dc-topbar')).toBeInViewport();
});

test('zoomed in to 400%, the whole selection toolbar is in the window', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 225 });
  await openDoc(page, `# Plan\n\n${'Many words. '.repeat(80)}\n`);
  const text = page.locator('.dc-prose > p').first();
  for (const top of [40, 90, 140]) {
    await text.evaluate((el, y) => scrollBy(0, el.getBoundingClientRect().top - y), top);
    await text.dblclick({ position: { x: 20, y: 12 } });
    await expect(async () => {
      const box = (await page.locator('.dc-bubble').boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(225);
    }).toPass({ timeout: 5000 });
  }
});

test('the selection toolbar stays clear of the open comments panel', async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 800 });
  await openDoc(page, 'Pick a word near the end of this rather long line of words.\n');
  await page.getByRole('button', { name: /^Comments/ }).click();
  const panel = page.locator('.dc-side-panel[data-mode="panel"]');
  await expect(panel).toBeVisible();
  await selectText(page, 'Pick');
  await expect(async () => {
    const box = (await page.locator('.dc-bubble').boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual((await panel.boundingBox())!.x);
  }).toPass({ timeout: 3000 });
});
