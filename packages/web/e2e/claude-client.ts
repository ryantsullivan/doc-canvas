import { expect, type Page } from '@playwright/test';

/** Sets Claude's presence through the dev server's Claude client (dev/claude-client.ts). */
export async function claudePresence(
  page: Page,
  doc: string,
  opts: { status?: string; from?: string; to?: string; clear?: boolean },
): Promise<void> {
  const res = await page.request.post('/__dev/claude/presence', { data: { doc, ...opts } });
  expect(res.ok(), await res.text()).toBeTruthy();
}

/** Claude types `text` right after the quoted string `after`. */
export async function claudeInsert(
  page: Page,
  doc: string,
  opts: { after: string; text: string; stream?: boolean },
): Promise<void> {
  const res = await page.request.post('/__dev/claude/insert', { data: { doc, ...opts } });
  expect(res.ok(), await res.text()).toBeTruthy();
}
