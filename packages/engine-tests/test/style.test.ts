import type { RuleOffer } from '@doc-canvas/core';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { make, until } from './app.js';

const files = { 'docs/a.md': '# Visits\n\nWe had 120 visits in May.\n' };
const path = 'docs/a.md';
const rule = 'Write about, not approximately.';
const why = 'You rejected this three times.';

describe('the rules for how Claude writes', () => {
  it('are kept only when the person agrees, in their words', async () => {
    const app = await make(files);
    const page = await app.open(path);
    const offer = () => page.meta.get('ruleOffer') as RuleOffer | null | undefined;
    await app.tools.offerRule({ path, rule: `- ${rule}`, why });
    await until('the offer', () => !!offer());
    expect(offer()).toMatchObject({ rule, why });
    await expect(app.read('writing-style.md')).rejects.toThrow();
    await expect(app.tools.offerRule({ path, rule: 'Be short.', why })).rejects.toThrow(
      'one rule at a time',
    );

    const { id } = offer()!;
    expect((await app.post('rule', { id, action: 'agree', rule: ' ' })).status).toBe(400);
    const words = 'Write about, never approximately.';
    expect((await app.post('rule', { id, action: 'agree', rule: words })).status).toBe(200);
    await until('the offer to go', () => !offer());
    expect(await app.read('writing-style.md')).toMatch(
      /^# Writing style\n[^]*\n\n- Write about, never/,
    );
    expect((await app.post('rule', { id, action: 'agree', rule })).status).toBe(404);

    // Claude is told when it changed, and whenever it opens a document.
    expect((await app.tools.readDoc({ path })).text).toContain(`- ${words}`);
    expect((await app.tools.readDoc({ path })).text).not.toContain(words);
    expect((await app.tools.openDoc({ path })).text).toContain(`- ${words}`);
    await writeFile(join(app.root, 'writing-style.md'), '# Ours\n\n- Be short.\n');
    expect((await app.tools.readDoc({ path })).text).toContain('- Be short.');
    await expect(app.tools.offerRule({ path, rule: 'be short', why })).rejects.toThrow('already');
  });

  it('are not offered again after a no', async () => {
    const app = await make(files);
    const page = await app.open(path);
    await app.tools.offerRule({ path, rule, why });
    await until('the offer', () => !!page.meta.get('ruleOffer'));
    const { id } = page.meta.get('ruleOffer') as RuleOffer;
    expect((await app.post('rule', { id, action: 'refuse' })).status).toBe(200);
    await expect(app.tools.offerRule({ path, rule, why })).rejects.toThrow('did not want');
    await expect(app.read('writing-style.md')).rejects.toThrow();
  });

  it('come from what was rejected, which Claude hears once', async () => {
    const app = await make(files);
    await app.open(path);
    const reject = (id: string, before: string, after: string) =>
      app.post('rejected', { doc: path, suggestions: [{ id, before, after, reason: 'Clearer' }] });
    expect((await reject('s_1', 'had', 'approximately had')).status).toBe(200);
    const first = (await app.tools.readDoc({ path })).text;
    expect(first).toContain('- "approximately had" for "had" (Clearer)');
    expect(first).not.toContain('offer_rule');
    expect((await app.tools.readDoc({ path })).text).not.toContain('rejected');
    await reject('s_2', '', 'approximately');
    const second = (await app.tools.readDoc({ path })).text;
    expect(second).toContain('- add "approximately" (Clearer)');
    expect(second).toContain('offer_rule');
    expect(second).not.toContain('"approximately had"');
  });
});
