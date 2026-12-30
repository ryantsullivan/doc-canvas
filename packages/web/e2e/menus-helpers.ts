import type { Page } from '@playwright/test';
import { expect, openDoc } from './fixtures';

/** Opens a fresh empty doc with the caret in its first block. */
export async function openEmpty(page: Page): Promise<string> {
  const path = await openDoc(page, '');
  await page.locator('.dc-prose').click();
  await expect(page.locator('.dc-prose')).toBeFocused();
  return path;
}

/** Registers a command in the running canvas, through the same module the app uses. */
export async function registerTestCommand(
  page: Page,
  command: { id: string; title: string; group: string; shortcut?: string },
): Promise<void> {
  await page.evaluate(async (c) => {
    const url = '/src/lib/commands.ts';
    const mod = (await import(/* @vite-ignore */ url)) as {
      registerCommands: (list: unknown[]) => () => void;
    };
    const w = window as unknown as { __ran?: string[] };
    w.__ran = [];
    mod.registerCommands([{ ...c, run: () => w.__ran!.push(c.id) }]);
  }, command);
}

export async function ranCommands(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __ran?: string[] }).__ran ?? []);
}

/** Selects the text `text` inside the page by dragging the DOM selection over it. */
export async function selectText(page: Page, text: string): Promise<void> {
  await page.evaluate((t) => {
    const root = document.querySelector<HTMLElement>('.dc-prose')!;
    root.focus();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.textContent!.indexOf(t);
      if (i >= 0) {
        const range = document.createRange();
        range.setStart(n, i);
        range.setEnd(n, i + t.length);
        const sel = getSelection()!;
        sel.removeAllRanges();
        sel.addRange(range);
        return;
      }
    }
    throw new Error(`text not found: ${t}`);
  }, text);
  await expect(page.locator('.dc-prose')).toBeFocused();
}

/** The Claude menu of the top bar. */
export const claudeMenu = (page: Page) => page.getByRole('button', { name: /^AI/ });

/** "Undo Claude's last change", in the Claude menu. */
export function claudeUndo(page: Page) {
  const item = page.getByRole('menuitem', { name: 'Undo the AI’s last change' });
  return {
    async click() {
      await claudeMenu(page).click();
      await item.click();
    },
    /** Whether there is a change of Claude's to undo. */
    async expectOn(on: boolean) {
      await claudeMenu(page).click();
      const it = expect(item);
      await (on ? it.not : it).toHaveAttribute('aria-disabled', 'true');
      await page.keyboard.press('Escape');
      await expect(item).toHaveCount(0);
    },
  };
}

/** Opens a submenu of the View menu, such as Theme. */
export async function openView(page: Page, within: string) {
  await page.getByRole('button', { name: 'View', exact: true }).click();
  await page.getByRole('menuitem', { name: within, exact: true }).click();
  return page.getByRole('menu', { name: within });
}
