/**
 * Accessibility checks of the pages with axe-core: WCAG 2.2 A and AA rules, axe's best practices as
 * warnings, and what axe could not decide (`REVIEW`: a person looks at those).
 *
 *   node --disable-warning=ExperimentalWarning packages/loadtest/src/a11y.ts --url http://localhost:3100 \
 *     [--database apps/web/.data/vimchallenge.db] [--task delete-a-line] [--browser chromium] [--out a11y.json]
 *
 * In Chromium (CHROMIUM_PATH, or the usual paths), or with `--browser firefox` or `webkit` in
 * Playwright's own build (npx playwright-core install firefox webkit), at desktop and phone width,
 * in the light and the dark colour scheme. Pages are checked as they load, and in the states a
 * player brings about: the task page with its hint open, after a few keys and after a failed
 * check, and a room's lobby.
 * With `--database` (the database file of a site on this machine) a signed-in player is made for
 * the pages that need one: the account page and the daily challenge before and after starting.
 *
 * Besides axe, at desktop width in the light scheme: the first Tab reaches the skip link, Esc then
 * Tab leaves the task's editor, and at 320 px no page scrolls sideways (WCAG 1.4.10).
 *
 * axe finds what a program can see: missing names, roles, contrast, structure. How a screen reader
 * announces changes still needs a person with one.
 *
 * Exits with 1 when a WCAG rule fails.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';
import { chromium, firefox, webkit, type Browser, type BrowserContext, type Page } from 'playwright-core';

const { values: args } = parseArgs({
  options: {
    url: { type: 'string' },
    database: { type: 'string' },
    task: { type: 'string', default: 'delete-a-line' },
    browser: { type: 'string', default: 'chromium' },
    out: { type: 'string' },
  },
});
if (!args.url) {
  console.error('usage: a11y.ts --url <site> [--database <file>] [--task <id>] [--out <file>]');
  process.exit(2);
}
const site = new URL(args.url);
const axeSource = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

interface Finding {
  rule: string;
  impact: string;
  help: string;
  /** Where: CSS selectors of the first elements, and how many there are. */
  targets: string[];
  count: number;
  level: 'violation' | 'warning' | 'review';
}
interface PageResult {
  page: string;
  state: string;
  scheme: 'light' | 'dark';
  width: number;
  findings: Finding[];
}

function chromiumPath(): string {
  const found = [process.env.CHROMIUM_PATH, '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'].find(
    (p) => p && existsSync(p),
  );
  if (!found) throw new Error('no Chromium found; set CHROMIUM_PATH');
  return found;
}

/** Runs axe on the page as it is now. */
async function check(page: Page): Promise<Finding[]> {
  // The site's CSP allows its own scripts only; the context bypasses it for axe.
  if (!(await page.evaluate(() => 'axe' in window))) await page.addScriptTag({ content: axeSource });
  const result = (await page.evaluate(async (wcag) => {
    const axe = (window as unknown as { axe: { run: (ctx: Document, o: unknown) => Promise<unknown> } }).axe;
    return axe.run(document, { runOnly: { type: 'tag', values: [...wcag, 'best-practice'] }, resultTypes: ['violations', 'incomplete'] });
  }, WCAG)) as Record<'violations' | 'incomplete', { id: string; impact: string; help: string; tags: string[]; nodes: { target: string[] }[] }[]>;
  const findings = (list: typeof result.violations, undecided: boolean): Finding[] =>
    list.map((v) => ({
      rule: v.id,
      impact: v.impact ?? 'unknown',
      help: v.help,
      targets: v.nodes.slice(0, 3).map((n) => n.target.join(' ')),
      count: v.nodes.length,
      level: undecided ? 'review' : v.tags.some((t) => WCAG.includes(t)) ? 'violation' : 'warning',
    }));
  return [...findings(result.violations, false), ...findings(result.incomplete, true)];
}

/** A signed-in player in the site's own database: its session cookie. */
async function signedIn(database: string): Promise<string> {
  const { Accounts, openDatabase } = await import('@vimchallenge/accounts');
  const accounts = new Accounts(openDatabase(database));
  const email = 'a11y-check@example.test';
  const result = accounts.signIn({ provider: 'email', subject: email, email });
  if (!result.ok) throw new Error(`could not make the signed-in player: ${result.error}`);
  return accounts.createSession(result.user.id);
}

type Step = { page: string; state: string; run: (page: Page) => Promise<void> };
let room: string | undefined;
let joined = 0;

const load = (path: string) => async (page: Page) => {
  await page.goto(new URL(path, site).toString(), { waitUntil: 'networkidle' });
};

function steps(): Step[] {
  const task = `/tasks/${args.task}`;
  const list: Step[] = [
    ...['/', '/lessons', '/lessons/modes-and-typing', '/lessons/modes-and-typing/insert-before', '/tasks', '/rooms', '/daily', '/leaderboards', '/sign-in', '/privacy'].map(
      (p) => ({ page: p, state: 'loaded', run: load(p) }),
    ),
    { page: '/sign-in/email?token=expired', state: 'an expired link', run: load('/sign-in/email?token=expired') },
    { page: '/no-such-page', state: 'not found', run: load('/no-such-page') },
    { page: task, state: 'loaded', run: load(task) },
    {
      page: task,
      state: 'hint open, a few keys, a failed check',
      run: async (page) => {
        await load(task)(page);
        await page.getByRole('button', { name: 'Hint' }).click();
        await page.locator('.cm-content').click();
        await page.keyboard.type('jx');
        await page.getByRole('button', { name: 'Check' }).click();
        await page.waitForTimeout(300);
      },
    },
    {
      page: '/rooms/…',
      state: 'the lobby of a room',
      // One room for all the views (making rooms is rate-limited); each later view joins it.
      run: async (page) => {
        if (!room) {
          await load('/rooms')(page);
          await page.getByLabel(/name/i).first().fill('a11y0');
          await page.getByRole('button', { name: /create/i }).click();
          await page.waitForURL(/\/rooms\/[a-z0-9]{10}/);
          room = new URL(page.url()).pathname;
        } else {
          await load(room)(page);
          await page.getByRole('textbox').first().fill(`a11y${++joined}`);
          await page.getByRole('button', { name: /join/i }).click();
          await page.waitForURL((u) => u.pathname === room && !u.search);
        }
        await page.waitForLoadState('networkidle');
        await page.getByRole('heading', { name: /room/i }).first().waitFor();
      },
    },
  ];
  if (args.database)
    list.push(
      { page: '/account', state: 'signed in', run: load('/account') },
      { page: '/daily', state: 'signed in, before starting', run: load('/daily') },
      {
        page: '/daily',
        state: 'signed in, the first task',
        run: async (page) => {
          await load('/daily')(page);
          const start = page.getByRole('button', { name: /start today/i });
          if (await start.count()) {
            await start.click();
            await page.waitForLoadState('networkidle');
          }
          const first = page.getByRole('button', { name: /start task/i });
          if (await first.count()) await first.first().click();
          await page.waitForTimeout(500);
        },
      },
    );
  return list;
}

async function context(browser: Browser, scheme: 'light' | 'dark', width: number, session?: string): Promise<BrowserContext> {
  const ctx = await browser.newContext({ bypassCSP: true, colorScheme: scheme, viewport: { width, height: 900 }, reducedMotion: 'reduce' });
  if (session) await ctx.addCookies([{ name: site.protocol === 'https:' ? '__Host-vc_session' : 'vc_session', value: session, url: site.origin }]);
  return ctx;
}

const browser = await (args.browser === 'firefox'
  ? firefox.launch()
  : args.browser === 'webkit'
    ? webkit.launch()
    : args.browser === 'chromium'
      ? chromium.launch({ executablePath: chromiumPath() })
      : Promise.reject(new Error(`--browser must be chromium, firefox or webkit, not ${args.browser}`)));
const session = args.database ? await signedIn(args.database) : undefined;
const results: PageResult[] = [];
try {
  for (const scheme of ['light', 'dark'] as const) {
    for (const width of [1280, 390]) {
      for (const step of steps()) {
        const needsSession = step.state.startsWith('signed in');
        const ctx = await context(browser, scheme, width, needsSession ? session : undefined);
        const page = await ctx.newPage();
        try {
          await step.run(page);
          // A page that navigates while axe runs (a redirect finishing) is checked again once loaded.
          const findings = await check(page).catch(async (err: Error) => {
            if (!/context was destroyed|navigation/i.test(err.message)) throw err;
            await page.waitForLoadState('networkidle');
            return check(page);
          });
          results.push({ page: step.page, state: step.state, scheme, width, findings });
        } catch (err) {
          results.push({
            page: step.page,
            state: step.state,
            scheme,
            width,
            findings: [{ rule: 'step-failed', impact: 'serious', help: (err as Error).message.split('\n')[0]!, targets: [], count: 1, level: 'violation' }],
          });
        } finally {
          await ctx.close();
        }
      }
    }
  }
  results.push(...(await keyboardAndReflow()));
} finally {
  await browser.close();
}

/** Keyboard and reflow: findings in axe's shape, so they are reported the same way. */
async function keyboardAndReflow(): Promise<PageResult[]> {
  const out: PageResult[] = [];
  const finding = (rule: string, help: string, target = ''): Finding => ({ rule, impact: 'serious', help, targets: target ? [target] : [], count: 1, level: 'violation' });
  const ctx = await context(browser, 'light', 1280);
  const page = await ctx.newPage();
  try {
    const task = `/tasks/${args.task}`;
    await load(task)(page);
    await page.locator('.cm-content').click();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Tab');
    const left = await page.evaluate(() => {
      const a = document.activeElement;
      return { inEditor: !!a?.closest('.cm-editor'), what: a ? `${a.tagName.toLowerCase()} "${(a.textContent ?? '').trim().slice(0, 30)}"` : 'nothing' };
    });
    out.push({ page: task, state: 'Esc then Tab in the editor', scheme: 'light', width: 1280, findings: left.inEditor ? [finding('keyboard-leave-editor', 'Esc then Tab should leave the editor', left.what)] : [] });

    await load('/')(page);
    await page.keyboard.press('Tab');
    const first = await page.evaluate(() => (document.activeElement as HTMLAnchorElement | null)?.getAttribute('href'));
    out.push({ page: '/', state: 'the first Tab', scheme: 'light', width: 1280, findings: first === '#main' ? [] : [finding('skip-link-first', 'The first Tab should reach the skip link to #main', String(first))] });
  } finally {
    await ctx.close();
  }

  const narrow = await context(browser, 'light', 320);
  const p = await narrow.newPage();
  try {
    for (const step of steps().filter((s) => s.state === 'loaded')) {
      await step.run(p);
      const wide = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      out.push({ page: step.page, state: 'at 320 px', scheme: 'light', width: 320, findings: wide > 1 ? [finding('reflow-320', `The page scrolls sideways by ${wide} px at 320 px`)] : [] });
    }
  } finally {
    await narrow.close();
  }
  return out;
}

// One line per finding, with the views it shows in.
const seen = new Map<string, { f: Finding; where: string[] }>();
for (const r of results)
  for (const f of r.findings) {
    const key = `${r.page} | ${r.state} | ${f.rule}`;
    const entry = seen.get(key) ?? { f, where: [] };
    entry.where.push(`${r.scheme} ${r.width}px`);
    seen.set(key, entry);
  }
for (const [key, { f, where }] of seen) {
  console.log(`${{ violation: 'FAIL', warning: 'WARN', review: 'REVIEW' }[f.level]} ${key} (${f.impact}, ${f.count} element${f.count === 1 ? '' : 's'}; ${where.join(', ')})`);
  console.log(`     ${f.help}: ${f.targets.join(' · ')}`);
}
const count = (level: Finding['level']) => [...seen.values()].filter((e) => e.f.level === level).length;
const failures = count('violation');
console.log(`\n${args.browser} ${browser.version()}: ${results.length} views of ${steps().length} pages and states: ${failures} WCAG failures, ${count('warning')} warnings, ${count('review')} to review`);
if (args.out) writeFileSync(args.out, JSON.stringify(results, null, 2));
process.exit(failures ? 1 : 0);
