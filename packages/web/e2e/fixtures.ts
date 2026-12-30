import { test as base, expect, type Page } from '@playwright/test';

/** A fresh doc per test, seeded from Markdown, so tests never share state. */
export async function openDoc(page: Page, markdown: string, name?: string): Promise<string> {
  const path = name ?? `e2e/${Math.random().toString(36).slice(2)}.md`;
  const res = await page.request.post('/__dev/seed', { data: { path, markdown } });
  expect(res.ok()).toBeTruthy();
  await page.goto(`/?doc=${encodeURIComponent(path)}`);
  await expect(page.locator('.dc-prose')).toBeVisible();
  await expect(page.locator('.dc-connection')).toHaveAttribute('data-status', 'connected');
  return path;
}

/** Opens the New document dialog, with its templates and the file's name, on the home page. */
export async function newDocDialog(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { name: 'Documents' })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Alt+n');
  await expect(page.getByRole('dialog', { name: 'New document' })).toBeVisible();
}

/** The Markdown the studio would write for the doc right now. */
export async function markdownOf(page: Page, path: string): Promise<string> {
  const res = await page.request.get(`/__dev/markdown?doc=${encodeURIComponent(path)}`);
  return ((await res.json()) as { markdown: string }).markdown;
}

/** Waits until the doc's Markdown satisfies `check`, since edits reach the server asynchronously. */
export async function expectMarkdown(
  page: Page,
  path: string,
  check: (md: string) => void,
): Promise<void> {
  await expect(async () => check(await markdownOf(page, path))).toPass({ timeout: 5000 });
}

export const test = base;
export { expect };

/** Runs a canvas command by id, as the command menu would (development builds only). */
export async function runCommand(page: Page, id: string): Promise<void> {
  const ran = await page.evaluate(
    (cmd) => (window as unknown as { __dcRunCommand: (id: string) => boolean }).__dcRunCommand(cmd),
    id,
  );
  expect(ran, `command ${id}`).toBe(true);
}
