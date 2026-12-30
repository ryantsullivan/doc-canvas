import type { Page } from '@playwright/test';
import { expect, openDoc, runCommand, test } from './fixtures';
import { selectText } from './menus-helpers';

/**
 * WCAG 2.2 AA across the canvas (PARITY Q1): axe over the whole page in each state a person meets
 * (the page with every kind of block, menus, toolbars, panels and dialogs, review and comments), in
 * both themes; and reduced motion (Q3).
 */

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

async function expectNoViolations(page: Page, state: string, skipRules: string[] = []) {
  const { default: AxeBuilder } = await import('@axe-core/playwright');
  // The top and status bars fade while the person types and come back when the pointer moves; they
  // are checked as they are when shown (see docs/DECISIONS.md).
  await page.waitForTimeout(350);
  await page.mouse.move(2, 2);
  await page.mouse.move(4, 4);
  await expect(page.locator('.dc-shell')).not.toHaveAttribute('data-typing', /.*/);
  await page.waitForTimeout(400);
  const results = await new AxeBuilder({ page }).withTags(TAGS).disableRules(skipRules).analyze();
  expect(
    results.violations.map(
      (v) =>
        `${state}: ${v.id} (${v.help}) at ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
    ),
  ).toEqual([]);
}

const RICH = [
  '# Launch plan',
  '',
  'A paragraph with **bold**, *italic*, `code`, ==highlight==, a [link](https://docs.example) and a note.[^1]',
  '',
  '## Scope',
  '',
  '> [!NOTE]',
  '> A note callout.',
  '',
  '- One',
  '- Two',
  '  - Nested',
  '',
  '1. First',
  '2. Second',
  '',
  '- [ ] Open task',
  '- [x] Done task',
  '',
  '| Area | Owner | Due |',
  '| :--- | :---- | --: |',
  '| Canvas | Sam | 3 |',
  '',
  '```ts',
  'const answer: number = 42; // the answer',
  '```',
  '',
  'Inline math $a^2 + b^2$.',
  '',
  '$$',
  'E = mc^2',
  '$$',
  '',
  '<details>',
  '<summary>More detail</summary>',
  '',
  'Inside the toggle.',
  '',
  '</details>',
  '',
  '---',
  '',
  ':::embed{title="Status page" height="120"}',
  '```html',
  '<p>Status</p>',
  '```',
  ':::',
  '',
  ':::chart{type=line x=quarter y=revenue title="Revenue by quarter"}',
  '```csv',
  'quarter,revenue',
  'Q1,10',
  'Q2,12',
  '```',
  ':::',
  '',
  '[^1]: The note.',
  '',
].join('\n');

const DIAGRAM = `import { Frame, Box, Arrow, route } from '@doc-canvas/diagram/kit';

export const width = 720;

const a = { x: 40, y: 40, w: 160, h: 64 };
const b = { x: 480, y: 40, w: 160, h: 64 };

export default function Flow() {
  return (
    <Frame height={150} title="Request flow">
      <Box id="tools" {...a} label="MCP tools" note="Claude's edits" tone="accent" />
      <Box id="file" {...b} label="Markdown file" />
      <Arrow id="writes" points={route(a, b)} label="writes" />
    </Frame>
  );
}
`;

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`${scheme} theme`, () => {
    test.beforeEach(async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
    });

    test('the page with every kind of block', async ({ page }) => {
      await openDoc(page, RICH);
      await expect(page.locator('.katex').first()).toBeVisible();
      await expectNoViolations(page, 'page');
    });

    test('slash menu, selection toolbar and command menu', async ({ page }) => {
      await openDoc(page, '# Menus\n\nSome text to select.\n\nA [link](https://plan.example).\n');
      await page.locator('.dc-prose a').click();
      await expect(page.getByRole('toolbar', { name: 'Link' })).toBeVisible();
      await expectNoViolations(page, 'link card');
      await selectText(page, 'text to select');
      await expect(page.locator('.dc-bubble-bar').first()).toBeVisible();
      await expectNoViolations(page, 'selection toolbar');

      await page.getByText('Some text to select').click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Turn into' }).click();
      await expect(page.getByRole('menu', { name: 'Turn into' })).toBeVisible();
      await expectNoViolations(page, 'right-click menu');
      await page.keyboard.press('Escape');

      await page.locator('.dc-prose p').first().click();
      await page.keyboard.press('End');
      await page.keyboard.press('Enter');
      await page.keyboard.type('/');
      await expect(page.getByRole('listbox').first()).toBeVisible();
      // The list is the popup of the editor, which keeps focus and moves through it with the arrow
      // keys (aria-activedescendant, the ARIA combobox pattern); axe looks only for focusable
      // content inside a scrolling region, so that one rule is checked by hand here instead.
      await expectNoViolations(page, 'slash menu', ['scrollable-region-focusable']);
      const list = page.getByRole('listbox', { name: 'Blocks' });
      await expect(page.locator('.dc-prose')).toHaveAttribute(
        'aria-controls',
        (await list.getAttribute('id'))!,
      );
      await page.keyboard.press('End');
      await expect(list.getByRole('option').last()).toBeInViewport();
      await page.keyboard.press('Escape');

      await page.keyboard.press('ControlOrMeta+k');
      await expect(page.getByRole('dialog').first()).toBeVisible();
      await expectNoViolations(page, 'command menu');
    });

    test('menu bar menus, find and the shortcuts dialog', async ({ page }) => {
      const doc = await openDoc(page, '# Menus\n\nFind me here and find me there.\n');
      await page.request.post(`/__dev/claude-link?doc=${encodeURIComponent(doc)}`, {
        data: { listening: false },
      });
      await page.getByRole('button', { name: /^AI/ }).click();
      await expect(page.getByText('The AI is not listening right now')).toBeVisible();
      await expectNoViolations(page, 'Claude menu');
      await page.request.post(`/__dev/claude-link?doc=${encodeURIComponent(doc)}`, {
        data: { deaf: 'no-hook' },
      });
      await expect(page.getByText('The AI is not getting comments yet')).toBeVisible();
      await expectNoViolations(page, 'Claude menu where comments cannot wake it');
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'View', exact: true }).click();
      await expect(page.getByRole('menu').first()).toBeVisible();
      await expectNoViolations(page, 'View menu');
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Export', exact: true }).click();
      await expect(page.getByRole('menu').first()).toBeVisible();
      await expectNoViolations(page, 'Export menu');
      await page.keyboard.press('Escape');

      await page.locator('.dc-prose p').click();
      await runCommand(page, 'find.open');
      await page.keyboard.type('find');
      await expectNoViolations(page, 'find bar');
      await page.keyboard.press('Escape');

      await runCommand(page, 'view.shortcuts');
      await expect(page.getByRole('dialog').first()).toBeVisible();
      await expectNoViolations(page, 'shortcuts dialog');
    });

    test('the chart editor', async ({ page }) => {
      await openDoc(page, '# Chart\n');
      await page.getByRole('button', { name: 'Insert', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Chart', exact: true }).click();
      await expect(page.getByRole('dialog', { name: 'New chart' })).toBeVisible();
      await expectNoViolations(page, 'chart editor');
    });

    test('the export checks dialog', async ({ page }) => {
      await openDoc(page, '# Share\n\nSee [notes](/Users/someone/notes.md).\n');
      await runCommand(page, 'export.downloadReviewCopy');
      await expect(page.getByRole('dialog', { name: 'Fix these before sharing?' })).toBeVisible();
      await expectNoViolations(page, 'export checks dialog');
    });

    test('comments: composer, a posted thread and a resolved one', async ({ page }) => {
      await openDoc(page, '# Comments\n\nFirst passage here.\n\nSecond passage here.\n');
      await selectText(page, 'First passage');
      await page.keyboard.press('Control+Alt+m');
      await expect(page.getByRole('textbox', { name: 'Comment' })).toBeFocused();
      await expectNoViolations(page, 'comment composer');
      await page.keyboard.type('Is this right?');
      await page.keyboard.press('Control+Enter');
      await selectText(page, 'Second passage');
      await page.keyboard.press('Control+Alt+m');
      await page.keyboard.type('Resolve me');
      await page.keyboard.press('Control+Enter');
      await page
        .locator('[data-thread]')
        .last()
        .getByRole('button', { name: /Resolve/ })
        .click();
      await page.getByRole('button', { name: /Show resolved/ }).click();
      await expectNoViolations(page, 'comment threads');
    });

    test('a suggestion from Claude with its card and the review bar', async ({ page }) => {
      const path = await openDoc(page, '# Review\n\nThe plan ships in March.\n');
      await page.request.post('/__dev/claude/suggest', {
        data: { doc: path, find: 'March', replace: 'April', reason: 'The date moved.' },
      });
      await expect(page.locator('.dc-suggestion-card').first()).toBeVisible();
      await page.locator('.dc-prose').getByText('April').click();
      await expectNoViolations(page, 'suggestion');
    });

    test('version history panel and a preview', async ({ page }) => {
      const path = await openDoc(page, '# History\n\nNow.\n');
      await page.request.post('/__dev/history', {
        data: { doc: path, markdown: '# History\n\nBefore.\n', message: 'Earlier draft' },
      });
      await runCommand(page, 'view.history');
      const version = page.getByRole('button', { name: /Earlier draft/ });
      await expect(version).toBeVisible();
      await expectNoViolations(page, 'history panel');
      await version.click();
      await expect(page.getByRole('button', { name: 'Back to current' })).toBeVisible();
      await expectNoViolations(page, 'history preview');
    });

    test('a diagram: its parts, a label being edited and a comment on a part', async ({ page }) => {
      const path = await openDoc(
        page,
        '# Flow\n\n:::diagram{id=flow}\n![Request flow](plan.canvas/diagrams/flow.svg)\n:::\n',
      );
      await page.request.post('/__dev/diagram', {
        data: { doc: path, file: 'flow', source: DIAGRAM },
      });
      const part = page.locator('svg.dc-diagram-svg [data-anchor="file"]');
      await expect(part).toBeVisible();
      await expectNoViolations(page, 'diagram');
      const box = (await part.boundingBox())!;
      await page.mouse.click(box.x + 8, box.y + 8);
      await expect(page.getByRole('toolbar', { name: 'Diagram part' })).toBeVisible();
      await expectNoViolations(page, 'diagram part toolbar');
      await page.getByRole('button', { name: 'Comment' }).click();
      await page.keyboard.type('Which file?');
      await page.keyboard.press('Control+Enter');
      await page.locator('svg.dc-diagram-svg text[data-label="tools"]').click();
      await expect(page.getByRole('textbox', { name: 'Label' })).toBeFocused();
      await expectNoViolations(page, 'diagram label edit');
    });

    test('a git conflict', async ({ page }) => {
      const path = await openDoc(page, '# Conflict\n');
      await page.request.post('/__dev/conflict', {
        data: {
          path,
          text: '# Conflict\n\n<<<<<<< ours\nOur line.\n=======\nTheir line.\n>>>>>>> theirs\n',
        },
      });
      await expect(page.locator('.dc-conflict')).toBeVisible();
      await expectNoViolations(page, 'conflict');
    });

    test('narrow screen: comments panel and outline', async ({ page }) => {
      await page.setViewportSize({ width: 820, height: 900 });
      await openDoc(page, '# Narrow\n\n## Part one\n\nSome text.\n\n## Part two\n\nMore.\n');
      await runCommand(page, 'comments.panel');
      await expect(page.getByRole('button', { name: 'Close comments' })).toBeVisible();
      await expectNoViolations(page, 'comments panel');
      await page.getByRole('button', { name: 'Close comments' }).click();
      await page.getByRole('button', { name: 'Table of contents' }).click();
      await expectNoViolations(page, 'outline popover');
    });
  });
}

test('reduced motion: nothing animates or slides (Q3)', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const path = await openDoc(page, '# Motion\n\nThe plan ships in March.\n');
  await page.request.post('/__dev/claude/presence', {
    data: { doc: path, status: 'Drafting the plan' },
  });
  await page.request.post('/__dev/claude/suggest', {
    data: { doc: path, find: 'March', replace: 'April', reason: 'The date moved.' },
  });
  await expect(page.locator('.dc-suggestion-card').first()).toBeVisible();
  await page.getByRole('button', { name: 'View', exact: true }).click();
  const moving = await page.evaluate(() => {
    const seconds = (v: string) =>
      Math.max(
        ...v
          .split(',')
          .map((s) => (s.trim().endsWith('ms') ? parseFloat(s) / 1000 : parseFloat(s) || 0)),
      );
    const out: string[] = [];
    for (const el of document.querySelectorAll('*')) {
      const cs = getComputedStyle(el);
      const animated = cs.animationName !== 'none' && seconds(cs.animationDuration) > 0.01;
      const transition = seconds(cs.transitionDuration) > 0.01;
      if (animated || transition)
        out.push(`${el.tagName.toLowerCase()}.${[...el.classList].join('.')}`);
    }
    return out;
  });
  expect(moving).toEqual([]);
  // Smooth scrolling is off too.
  expect(
    await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior),
  ).not.toBe('smooth');
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`home and the ways to begin have no accessibility problems (${colorScheme})`, async ({
    page,
  }) => {
    const { default: AxeBuilder } = await import('@axe-core/playwright');
    const check = async () => {
      // Colors are measured once what opens has come in.
      await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
      const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
      expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(', ')}`)).toEqual(
        [],
      );
    };
    await page.emulateMedia({ colorScheme });
    await page.request.post('/__dev/damaged', {
      data: { path: 'a11y/letter.md', problem: 'It is not text.', ask: 'Please convert it.' },
    });
    await openDoc(page, '# Only a title\n');
    await expect(page.getByRole('region', { name: 'Where to begin' })).toBeVisible();
    await expectNoViolations(page, 'first steps');
    await page.getByRole('button', { name: 'More templates' }).click();
    await check();
    await page.goto('/');
    await expect(page.locator('.dc-file').first()).toBeVisible();
    await check();
  });
}

test('a click outside an open menu only closes it', async ({ page }) => {
  await openDoc(page, '# Menus\n\nText.\n');
  await page.getByRole('button', { name: 'View', exact: true }).click();
  await expect(page.getByRole('menu')).toBeVisible();
  // The page around a menu stays in the accessibility tree.
  await expect(page.locator('header')).not.toHaveAttribute('aria-hidden', 'true');
  const suggesting = page.getByRole('radio', { name: 'Suggesting' });
  await suggesting.click();
  await expect(page.getByRole('menu')).toBeHidden();
  await expect(suggesting).toHaveAttribute('aria-checked', 'false');
  // The next click works as usual.
  await suggesting.click();
  await expect(suggesting).toHaveAttribute('aria-checked', 'true');
});

test('after a right-click outside a menu, the keyboard still presses that control', async ({
  page,
}) => {
  await openDoc(page, '# Menus\n\nText.\n');
  await page.getByRole('button', { name: 'View', exact: true }).click();
  await expect(page.getByRole('menu')).toBeVisible();
  const suggesting = page.getByRole('radio', { name: 'Suggesting' });
  await suggesting.click({ button: 'right' });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toBeHidden();
  await suggesting.focus();
  await page.keyboard.press('Enter');
  await expect(suggesting).toHaveAttribute('aria-checked', 'true');
});

test('what a search found reads well on every kind of text in the dark', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await openDoc(page, '- [x] a word done\n\nA word, a [word](https://a.example) and ~~word~~.\n');
  await page.locator('.dc-prose').click();
  await page.keyboard.press('Control+f');
  await page.keyboard.type('word');
  await expect(page.locator('.dc-find-match')).toHaveCount(4);
  await expectNoViolations(page, 'found words in the dark');
});
