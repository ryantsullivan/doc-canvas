#!/usr/bin/env node
// @ts-check
/**
 * Takes every screenshot in README.md from the built plugin: the program that releases run and the canvas, on a
 * throwaway repo filled from `sample/`. This script plays both sides: Claude, through the MCP tools,
 * and the person, in a browser. Run it after a change to what a person sees, then look at each image.
 *
 *   pnpm readme:shots [name ...]     all of them, or only those named, such as `canvas right-click`
 *
 * It needs Playwright's Chromium, or a path to one in PW_CHROMIUM_PATH.
 */
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { Engine } from '../../../vendor/canvas-design/plugin/engine-client.mjs';

/** @typedef {import('@playwright/test').Page} Page */

const here = dirname(fileURLToPath(import.meta.url));
const plugin = resolve(here, '../../..');
const suffix = process.platform === 'win32' ? '.exe' : '';
const program =
  process.env.DOC_CANVAS_ENGINE ?? join(plugin, 'dist', 'engine', `doc-canvas${suffix}`);
const sample = join(here, 'sample');
const out = join(plugin, 'assets', 'readme');

const HOURS = 'docs/opening-hours.md';
const VISITS = 'docs/visits.md';
const EVENING = 'docs/late-evening.md';

/** The shots, by file name. Each starts from a fresh repo and a fresh page. */
const SHOTS = {
  /** The page with suggestions and an answered question beside it. */
  async canvas() {
    const page = await open(HOURS);
    await suggestions();
    await ask(page, 'the door counter', 'Which week are these from?', (path, threadId) =>
      call('reply', {
        path,
        threadId,
        body: 'The first week of October, in `data/visits.csv`. Shall I say so in the note?',
      }),
    );
    // Back to the page, so only the thread stays lit.
    await page.locator('.dc-prose span[data-comment]').click();
    await page.evaluate(() => scrollTo(0, 0));
    await shoot(page, 'canvas');
  },

  /** Every document of the repo. */
  async home() {
    // A document has a card there once it was opened.
    await open(VISITS);
    await open(EVENING);
    const page = await open(HOURS, { width: 1360, height: 520 });
    await page.getByRole('link', { name: 'All files' }).click();
    await page.locator('.dc-file img').nth(2).waitFor();
    await shoot(page, 'home');
  },

  /** A new document that has only its title. */
  async start() {
    const page = await open(HOURS, { width: 1360, height: 560 });
    await page.getByRole('link', { name: 'All files' }).click();
    await page
      .getByRole('textbox', { name: 'Title of a new document' })
      .fill('Autumn reading club');
    await page.keyboard.press('Enter');
    await page.getByText('What comes next?').waitFor();
    await shoot(page, 'start');
  },

  async suggestion() {
    const page = await open(HOURS, { width: 1360, height: 560 });
    await suggestions();
    await page.locator('[data-suggestion-card]').first().click();
    await page.getByRole('heading', { name: 'Why evenings' }).evaluate((el) => {
      scrollTo(0, el.getBoundingClientRect().top + scrollY - 110);
    });
    await shoot(page, 'suggestion');
  },

  async 'ask-claude'() {
    const page = await open(HOURS, { width: 1360, height: 560 });
    await page.getByText('Visits bunch up').scrollIntoViewIfNeeded();
    await select(page, 'the study tables are full by eleven');
    await page.getByRole('toolbar', { name: 'Format selection' }).waitFor();
    await shoot(page, 'ask-claude');
  },

  async facts() {
    const page = await open(HOURS, { width: 1360, height: 560 });
    const most = 'Saturday sees more people than Monday, Tuesday and Wednesday put together';
    await call('cite', {
      path: HOURS,
      facts: [
        { find: most, source: 'data/visits.csv:2-4' },
        { find: 'closes at 17:00 on weekdays', source: 'the head librarian' },
        { find: 'later hours came first by a very wide margin' },
      ],
    });
    const fact = page.locator('.dc-fact', { hasText: 'Saturday sees' }).first();
    await fact.evaluate((el) => scrollTo(0, el.getBoundingClientRect().top + scrollY - 200));
    await fact.click();
    await page.getByRole('group', { name: 'Source of this fact' }).waitFor();
    await shoot(page, 'facts');
  },

  async diagram() {
    const page = await open(EVENING, { width: 1360, height: 660 });
    await call('draw', {
      path: EVENING,
      id: 'late-evening',
      module: readFileSync(join(sample, 'late-evening.jsx'), 'utf8'),
      alt: 'A late evening: doors stay open, the desk and the floor are staffed, then a closing round.',
      mode: 'direct',
    });
    await page.locator('.dc-prose svg').getByText('Desk', { exact: true }).dblclick();
    await shoot(page, 'diagram');
  },

  async chart() {
    const page = await open(VISITS, { width: 1360, height: 760 });
    await call('add_block', {
      path: VISITS,
      kind: 'chart',
      src: 'data/visits.csv',
      chartType: 'bar',
      x: 'Day',
      y: 'Visits',
      title: 'Visits by day, first week of October',
      mode: 'direct',
    });
    await page.locator('.dc-prose').getByText('Visits by day, first').last().waitFor();
    await shoot(page, 'chart');
  },

  async 'right-click'() {
    const page = await open(HOURS, { width: 1360, height: 760 });
    const cell = page.locator('.dc-prose td').nth(1);
    await cell.evaluate((el) => scrollTo(0, el.getBoundingClientRect().top + scrollY - 200));
    await cell.click({ button: 'right' });
    await page.getByRole('menu', { name: 'Page actions' }).waitFor();
    await shoot(page, 'right-click');
  },

  async history() {
    const page = await open(HOURS, { width: 1560 });
    await page.getByRole('button', { name: 'View', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Version history' }).click();
    await page.getByText('Add what it takes').first().click();
    await shoot(page, 'history');
  },

  async export() {
    const page = await open(HOURS, { width: 1360, height: 560 });
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    await page.getByRole('menu').waitFor();
    await shoot(page, 'export');
  },

  async dark() {
    const page = await open(EVENING, { width: 1360, height: 620, colorScheme: 'dark' });
    await call('draw', {
      path: EVENING,
      id: 'late-evening',
      module: readFileSync(join(sample, 'late-evening.jsx'), 'utf8'),
      alt: 'A late evening, from open doors to a closing round.',
      mode: 'direct',
    });
    await page.locator('.dc-prose svg').getByText('Closing round').waitFor();
    await shoot(page, 'dark');
  },
};

/** What Claude proposes in the opening-hours doc. */
async function suggestions() {
  await call('propose_edit', {
    path: HOURS,
    find: 'starting with a three-month trial',
    replace: 'starting with a trial from April to June',
    reason: 'Says when, from the dates in the table below',
  });
  await call('propose_edit', {
    path: HOURS,
    find: 'and later hours came first by a very wide margin over everything else that was on the list',
    replace: 'and later hours came first',
    reason: 'Shorter, and the survey gives no margin to quote',
  });
}

/** @type {Engine} */
let claude;
/** @type {import('@playwright/test').Browser} */
let browser;

/** Calls a tool as Claude does. @param {string} name @param {Record<string, unknown>} args */
async function call(name, args) {
  const result = /** @type {{ isError?: boolean, content: { text: string }[] }} */ (
    await claude.ask('tools/call', { name, arguments: args })
  );
  const [summary, body] = result.content.map((c) => c.text);
  if (result.isError) throw new Error(`${name}: ${summary}`);
  return { ...JSON.parse(summary ?? '{}'), text: body ?? '' };
}

/**
 * Opens a doc the way a person does, from the link Claude gives. Claude listens meanwhile, as it does
 * in a session that stays open.
 * @param {string} path
 * @param {{ width?: number, height?: number, colorScheme?: 'light' | 'dark' }} [view]
 */
async function open(path, { width = 1360, height = 860, colorScheme = 'light' } = {}) {
  const { url } = await call('open_doc', { path });
  const page = await browser.newPage({
    viewport: { width, height },
    deviceScaleFactor: 2,
    colorScheme,
    reducedMotion: 'reduce',
  });
  await page.goto(String(url));
  await page.locator('.dc-prose').waitFor();
  await page.locator('.dc-connection[data-status="connected"]').waitFor();
  listen();
  return page;
}

/** Waits for the next request, as the plugin's listener does. @type {Promise<{ text: string }>} */
let heard = Promise.resolve({ text: '' });
function listen() {
  heard = call('await_requests', { timeoutSec: 60 });
  heard.catch(() => {});
}

/**
 * Asks Claude about a passage in the canvas, and has Claude answer once it has heard.
 * @param {Page} page
 * @param {string} quote
 * @param {string} question
 * @param {(path: string, threadId: string) => Promise<unknown>} answer
 */
async function ask(page, quote, question, answer) {
  await select(page, quote);
  await page.keyboard.press('Control+Alt+k');
  await page.getByRole('textbox', { name: 'Question for the AI' }).fill(question);
  await page.getByRole('button', { name: 'Ask AI' }).click();
  const { text } = await heard;
  const threadId = /\bthread[: ]+([\w-]+)/i.exec(text)?.[1];
  if (!threadId) throw new Error(`Claude did not hear the question: ${text}`);
  await answer(HOURS, threadId);
  await page.locator('.dc-comment[data-kind="claude"]').waitFor();
  listen();
}

/** Selects text in the page, as dragging over it does. @param {Page} page @param {string} text */
async function select(page, text) {
  await page.locator('.dc-prose p').first().click();
  await page.evaluate((wanted) => {
    const root = /** @type {Element} */ (document.querySelector('.dc-prose'));
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = (node.textContent ?? '').indexOf(wanted);
      if (at < 0) continue;
      getSelection()?.setBaseAndExtent(node, at, node, at + wanted.length);
      return;
    }
    throw new Error(`The page has no text "${wanted}"`);
  }, text);
  // The editor reads the selection a moment later.
  await page.waitForTimeout(100);
}

/** @param {Page} page @param {string} name */
async function shoot(page, name) {
  await page.evaluate(() => document.fonts.ready);
  // Menus, cards and Claude's presence settle.
  await page.waitForTimeout(1200);
  await page.screenshot({ path: join(out, `${name}.png`) });
  console.log(`assets/readme/${name}.png`);
}

/** A repo with the sample docs and a little history. @param {string} repo */
function fill(repo) {
  // Fixed dates, so the history reads like a real one.
  let day = 1;
  /** @param {string[]} args */
  const git = (...args) =>
    execFileSync('git', ['-C', repo, ...args], {
      stdio: 'ignore',
      env: {
        ...process.env,
        GIT_AUTHOR_DATE: `2026-10-0${day}T09:${day}4:00Z`,
        GIT_COMMITTER_DATE: `2026-10-0${day}T09:${day}4:00Z`,
        GIT_AUTHOR_NAME: 'Sam',
        GIT_AUTHOR_EMAIL: 'sam@library.example',
        GIT_COMMITTER_NAME: 'Sam',
        GIT_COMMITTER_EMAIL: 'sam@library.example',
      },
    });
  mkdirSync(join(repo, 'docs'), { recursive: true });
  git('init', '-q');
  cpSync(join(sample, 'data'), join(repo, 'data'), { recursive: true });
  const text = readFileSync(join(sample, 'opening-hours.md'), 'utf8');
  /** @param {string} body */
  const save = (body) => writeFileSync(join(repo, HOURS), body);
  save(text.slice(0, text.indexOf('\n## What it takes')));
  for (const doc of [VISITS, EVENING]) cpSync(join(sample, doc.slice(5)), join(repo, doc));
  git('add', '.');
  git('commit', '-m', 'Start the opening hours proposal');
  day = 2;
  save(text.slice(0, text.indexOf('\n## How we decide')));
  git('commit', '-am', 'Add what it takes');
  day = 5;
  save(text);
  git('commit', '-am', 'Say how the trial is judged');
}

/** @param {string} name @param {() => Promise<void>} shot */
async function take(name, shot) {
  const repo = mkdtempSync(join(tmpdir(), 'doc-canvas-shots-'));
  fill(repo);
  claude = new Engine(program, repo, {
    env: {
      ...process.env,
      // Nothing of whoever takes the screenshots: no name from Git, no brand kits.
      HOME: `${repo}-data`,
      USERPROFILE: `${repo}-data`,
      XDG_CONFIG_HOME: `${repo}-data`,
      XDG_STATE_HOME: `${repo}-data`,
      CLAUDE_CONFIG_DIR: `${repo}-data`,
      DOC_CANVAS_PLUGIN_ROOT: plugin,
      // Where the program keeps its own notes.
      DOC_CANVAS_DATA: `${repo}-data`,
    },
  });
  try {
    await claude.start();
    await shot();
  } catch (error) {
    throw new Error(`The ${name} screenshot failed`, { cause: error });
  } finally {
    for (const context of browser.contexts()) await context.close();
    // Claude still waits for requests, which it would finish first. Nothing here needs to be saved.
    await claude.crash();
    for (const folder of [repo, `${repo}-data`])
      rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

const all = /** @type {[string, () => Promise<void>][]} */ (Object.entries(SHOTS));
const wanted = process.argv.slice(2);
const unknown = wanted.filter((name) => !(name in SHOTS));
if (unknown.length) {
  console.error(
    `No screenshot named ${unknown.join(', ')}. There are: ${Object.keys(SHOTS).join(', ')}.`,
  );
  process.exit(1);
}
if (!existsSync(program)) {
  console.error('Run `pnpm build` first: the screenshots show what the release runs.');
  process.exit(1);
}
mkdirSync(out, { recursive: true });
browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH || undefined });
try {
  for (const [name, shot] of all)
    if (!wanted.length || wanted.includes(name)) await take(name, shot);
} finally {
  await browser.close();
}
