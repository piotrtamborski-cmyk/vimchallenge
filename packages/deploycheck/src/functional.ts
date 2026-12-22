/**
 * Does the release work: the services answer, every page renders, the judge agrees with the bank,
 * the daily challenge answers and a live room can be played from start to solve by two guests.
 */
import { parseKeys } from '@vimchallenge/engine';
import { lessons, onText, tasks, textCount, type BankTask } from '@vimchallenge/tasks';
import { EventStream, sharedRoom } from './guest.ts';
import { assert, check, equal, postJson, request, Skip, sleep, Warn, type Check, type Site } from './harness.ts';

const G = 'functional';

/** A task every bank has had since the first release, with a known passing and failing run. */
const UNDO = { task: 'undo-a-change', version: 1, keys: ['x', 'u'] };

const decode = (s: string) =>
  s
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

const titleOf = (html: string) => decode(/<title>([^<]*)<\/title>/i.exec(html)?.[1] ?? '');

/** A page answers 200 with an English HTML document; returns its HTML. */
async function page(site: Site, path: string): Promise<string> {
  const r = await request(site, path);
  assert(r.status === 200, `${path}: HTTP ${r.status}`);
  assert(/^text\/html/.test(r.headers.get('content-type') ?? ''), `${path}: content-type ${r.headers.get('content-type')}`);
  assert(/<html[^>]*\blang="en"/.test(r.text), `${path}: no <html lang="en">`);
  assert(titleOf(r.text).length > 0, `${path}: empty <title>`);
  return r.text;
}

/** Runs `f` over `items` with a few requests in flight at once; lists every failure. */
async function every<T>(items: readonly T[], f: (item: T) => Promise<void>, parallel = 4): Promise<void> {
  const failures: string[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: parallel }, async () => {
      while (next < items.length) {
        const item = items[next++]!;
        try {
          await f(item);
        } catch (err) {
          failures.push((err as Error).message);
        }
      }
    }),
  );
  assert(failures.length === 0, `${failures.length} of ${items.length} failed: ${failures.slice(0, 5).join('; ')}${failures.length > 5 ? '; …' : ''}`);
}

export const functionalChecks = (): Check[] => [
  check(G, 'health: services up, database answers', async (site) => {
    const r = await request(site, '/api/health');
    equal(r.status, 200, 'HTTP status');
    equal(r.json?.ok, true, 'ok');
    equal(r.json?.accounts, 'ok', 'accounts database');
    // The judge needs a second or two after a restart.
    for (let i = 0; i < 10 && r.json?.judge !== 'up'; i++) {
      await sleep(1000);
      r.json = (await request(site, '/api/health')).json;
    }
    equal(r.json?.judge, 'up', 'judge');
    assert(/no-store/.test(r.headers.get('cache-control') ?? ''), 'health may be cached');
  }),

  check(G, 'health: the expected release is running', async (site) => {
    const r = await request(site, '/api/health');
    const running = String(r.json?.release);
    if (!site.release) throw new Skip(`running ${running}; pass --release <commit> to compare`);
    assert(running !== 'unknown', 'the build does not know its commit');
    assert(running.startsWith(site.release) || site.release.startsWith(running), `running ${running}, expected ${site.release}`);
    return running;
  }),

  check(G, 'main pages render', async (site) => {
    await every(['/', '/lessons', '/tasks', '/daily', '/leaderboards', '/rooms', '/sign-in', '/sign-in/email', '/privacy'], async (p) => {
      await page(site, p);
    });
  }),

  check(G, 'privacy page says who runs the site', async (site) => {
    if (site.publicUrl.protocol !== 'https:') throw new Skip('not a public (HTTPS) site');
    if (!(await page(site, '/privacy')).includes('href="mailto:')) throw new Warn('no contact on /privacy: set SITE_OPERATOR and SITE_CONTACT');
  }),

  check(G, `every task page renders (${tasks.length})`, async (site) => {
    await every(tasks, async (t) => {
      const html = await page(site, `/tasks/${t.id}`);
      assert(titleOf(html).includes(t.title), `/tasks/${t.id}: title "${titleOf(html)}" lacks "${t.title}"`);
    });
  }),

  check(G, 'task variants render', async (site) => {
    const withVariants = tasks.filter((t) => textCount(t) > 1);
    if (!withVariants.length) throw new Skip('no task has variants');
    await every(withVariants, async (t) => {
      await page(site, `/tasks/${t.id}?text=${textCount(t)}`);
    });
  }),

  check(G, `every lesson renders with its first exercise (${lessons.length})`, async (site) => {
    await every(lessons, async (l) => {
      const html = await page(site, `/lessons/${l.id}`);
      assert(titleOf(html).includes(l.title), `/lessons/${l.id}: title lacks "${l.title}"`);
      if (l.tasks[0]) await page(site, `/lessons/${l.id}/${l.tasks[0]}`);
    });
  }),

  check(G, 'leaderboards: every period renders', async (site) => {
    await every(['day', 'week', 'month', 'all'], async (period) => {
      await page(site, `/leaderboards?period=${period}`);
    });
  }),

  check(G, 'unknown pages answer 404, not an error', async (site) => {
    await every(['/no-such-page', '/tasks/no-such-task', '/lessons/no-such-lesson', '/lessons/modes-and-typing/no-such-task'], async (p) => {
      const r = await request(site, p);
      assert(r.status === 404, `${p}: HTTP ${r.status}`);
      assert(/<html/i.test(r.text), `${p}: the 404 is not a page`);
    });
    const api = await request(site, '/api/no-such-endpoint');
    assert(api.status === 404, `/api/no-such-endpoint: HTTP ${api.status}`);
    // A room that does not exist (any more) is a page that says so, with no form to join it.
    const room = await request(site, '/rooms/zzzzzzzzzz');
    assert(room.status === 200 || room.status === 404, `/rooms/zzzzzzzzzz: HTTP ${room.status}`);
    assert(!room.text.includes('/api/rooms/zzzzzzzzzz/join'), 'a room that does not exist offers to join it');
  }),

  check(G, 'account page sends a visitor to sign in', async (site) => {
    const r = await request(site, '/account');
    assert(r.status === 307 || r.status === 303 || r.status === 302, `/account: HTTP ${r.status}`);
    const to = new URL(r.headers.get('location') ?? '', site.url);
    equal(to.pathname, '/sign-in', 'redirect target');
  }),

  check(G, 'languages: /en/… goes to the address without a prefix', async (site) => {
    const r = await request(site, '/en/tasks');
    equal(r.status, 307, 'HTTP status');
    equal(new URL(r.headers.get('location') ?? '', site.url).pathname, '/tasks', 'redirect target');
    assert(r.cookies.some((c) => c.name === 'vc_lang' && c.value === 'en'), 'the choice of English is not remembered');
  }),

  check(G, 'languages: a browser in an unpublished language gets English', async (site) => {
    const r = await request(site, '/tasks', { headers: { 'accept-language': 'de-DE,de;q=0.9,pl;q=0.8' } });
    // Once German is published this becomes a redirect to /de/tasks; both are right.
    if (r.status === 307) {
      assert(/^\/[a-z]{2}\/tasks$/.test(new URL(r.headers.get('location') ?? '', site.url).pathname), 'redirected somewhere odd');
      return 'redirected to a published language';
    }
    equal(r.status, 200, 'HTTP status');
  }),

  check(G, 'static files load and are cached for good', async (site) => {
    const html = (await request(site, '/')).text;
    const files = [...new Set([...html.matchAll(/(?:src|href)="(\/_next\/static\/[^"]+)"/g)].map((m) => m[1]!))];
    assert(files.length > 0, 'the home page links no /_next/static files');
    await every(files.slice(0, 12), async (f) => {
      const r = await request(site, f);
      assert(r.status === 200, `${f}: HTTP ${r.status}`);
      assert(/immutable/.test(r.headers.get('cache-control') ?? ''), `${f}: cache-control ${r.headers.get('cache-control')}`);
    });
    return `${files.length} files`;
  }),

  check(G, 'judge: a correct run passes, nothing saved for a guest', async (site) => {
    const r = await postJson(site, '/api/judge', UNDO);
    equal(r.status, 200, 'HTTP status');
    equal(r.json?.verdict, 'passed', 'verdict');
    equal(r.json?.saved, false, 'saved');
    equal(r.json?.signedIn, false, 'signedIn');
  }),

  check(G, 'judge: a wrong run fails with the goal it missed', async (site) => {
    const r = await postJson(site, '/api/judge', { ...UNDO, keys: ['x'] });
    equal(r.status, 200, 'HTTP status');
    equal(r.json?.verdict, 'failed', 'verdict');
    assert(Array.isArray(r.json?.failures) && r.json.failures.length > 0, 'no failures listed');
  }),

  check(G, 'judge: a variant text is judged on its own text', async (site) => {
    const t = tasks.find((x) => x.id === UNDO.task)!;
    const variant = onText(t, 2);
    if (!variant) throw new Skip('the task has no variant');
    const pass = await postJson(site, '/api/judge', { ...UNDO, text: 2, keys: parseKeys(variant.keys) });
    equal(pass.json?.verdict, 'passed', 'verdict on text 2');
    const missing = await postJson(site, '/api/judge', { ...UNDO, text: textCount(t) + 1 });
    equal(missing.status, 404, 'a text the task does not have');
  }),

  check(G, 'judge: old task versions and unknown tasks are refused', async (site) => {
    const old = await postJson(site, '/api/judge', { ...UNDO, version: 999 });
    equal(old.status, 409, 'another version');
    const none = await postJson(site, '/api/judge', { ...UNDO, task: 'no-such-task' });
    equal(none.status, 404, 'unknown task');
  }),

  check(G, 'judge: a run that would keep it busy is stopped by the time limit', async (site) => {
    const t0 = performance.now();
    const r = await postJson(site, '/api/judge', { ...UNDO, keys: ['9', '9', '9', '9', '9', 'i', 'x', '<Esc>'] }, { timeoutMs: 15_000 });
    const ms = performance.now() - t0;
    equal(r.status, 200, 'HTTP status');
    equal(r.json?.verdict, 'rejected', 'verdict');
    equal(r.json?.reason, 'time', 'reason');
    assert(ms < 8000, `took ${Math.round(ms)} ms`);
    // The worker is replaced; the next run must work again.
    const after = await postJson(site, '/api/judge', UNDO);
    equal(after.json?.verdict, 'passed', 'the run after it');
  }),

  check(G, 'judge: every published solution passes (directly on the judge)', async (site) => {
    if (!site.judgeUrl) throw new Skip('pass --judge-url (on the host: http://127.0.0.1:3101) to judge the whole bank');
    const judgeSite = { ...site, url: site.judgeUrl };
    const runs = tasks.flatMap((t: BankTask) => Array.from({ length: textCount(t) }, (_, i) => ({ t, text: i + 1 })));
    let other = 0;
    await every(runs, async ({ t, text }) => {
      const r = await postJson(judgeSite, '/v1/judge', { task: t.id, version: t.version, text, keys: parseKeys(onText(t, text)!.keys) }, { timeoutMs: 15_000 });
      if (r.status === 409 || r.status === 404) {
        other++;
        return;
      }
      assert(r.status === 200 && r.json?.verdict === 'passed', `${t.id} text ${text}: HTTP ${r.status} ${r.json?.verdict ?? ''} ${r.json?.reason ?? ''}`);
    }, 2);
    if (other) throw new Warn(`${other} of ${runs.length} texts differ from this copy of the bank (run the checks from the release)`);
    return `${runs.length} texts`;
  }),

  check(G, 'daily: today’s set is published, its tasks hidden', async (site) => {
    const r = await request(site, '/api/daily');
    equal(r.status, 200, 'HTTP status');
    const set = r.json?.set;
    assert(set && Array.isArray(set.tasks) && set.tasks.length > 0, 'no set of tasks');
    equal(set.day, r.json.today, 'the set is of today');
    assert(/^\d{4}-\d{2}-\d{2}$/.test(r.json.today), 'today is not a day');
    assert(Math.abs(r.json.now - Date.now()) < 120_000, `the server clock is ${Math.round((r.json.now - Date.now()) / 1000)} s off`);
    for (const t of set.tasks) assert(!('taskId' in t) && !('title' in t) && !('initial' in t), `task ${t.position} of the set is visible before a run`);
    equal(r.json.you, undefined, 'a visitor has a run');
  }),

  check(G, 'rooms: two guests play a round to the end', async (site) => {
    const { code, host, member: guest } = await sharedRoom(site);
    const streams: EventStream[] = [];
    try {
      const pageHtml = await request(site, `/rooms/${code}`, { headers: { cookie: guest.cookie } });
      equal(pageHtml.status, 200, 'room page');

      const hostEvents = new EventStream(site, `/api/rooms/${code}/events`, { cookie: host.cookie });
      const guestEvents = new EventStream(site, `/api/rooms/${code}/events`, { cookie: guest.cookie });
      streams.push(hostEvents, guestEvents);
      await hostEvents.opened;
      equal(hostEvents.status, 200, 'event stream');
      assert(hostEvents.contentType.startsWith('text/event-stream'), `event stream content-type ${hostEvents.contentType}`);
      // The first message comes at once, with both members.
      await hostEvents.next((v) => (v.members?.length === 2 ? true : undefined), 5000);

      for (const p of [host, guest]) equal((await p.act(code, 'ready', { ready: true })).status, 200, `${p.name} ready`);
      const notHost = await guest.act(code, 'start');
      equal(notHost.json?.result, 'not-host', 'a guest starting the match');
      const start = await host.act(code, 'start');
      equal(start.json?.result, 'ok', 'start');

      // Both see the same task; the round starts after the countdown.
      const round = await hostEvents.next((v) => (v.match?.round?.task ? v.match.round : undefined), 15_000);
      const theirs = await guestEvents.next((v) => (v.match?.round?.task ? v.match.round : undefined), 15_000);
      equal(theirs.task.id, round.task.id, 'the guest’s task');
      const task = tasks.find((t) => t.id === round.task.id && t.version === round.task.version);
      if (!task) throw new Warn(`the room gave ${round.task.id} v${round.task.version}, which this copy of the bank lacks`);
      const keys = parseKeys(onText(task, round.task.text)!.keys);
      await sleep(round.startsAt - Date.now() + 300);

      const early = await host.act(code, 'check', { round: round.number, count: 0 });
      assert(early.json?.result !== 'solved', 'an empty run solved the round');
      const sent = await host.act(code, 'keys', { round: round.number, from: 0, keys });
      equal(sent.json?.ok, true, `sending keys (${JSON.stringify(sent.json)})`);
      const solved = await host.act(code, 'check', { round: round.number, count: keys.length });
      equal(solved.json?.result, 'solved', `check (${JSON.stringify(solved.json)})`);

      // The other player's stream shows the solve.
      await guestEvents.next((v) => {
        const statuses = v.match?.round?.number === round.number ? v.match.round.statuses : v.match?.past?.find((p: any) => p.number === round.number)?.results;
        return statuses?.some((s: any) => !s.you && s.status === 'solved') ? true : undefined;
      }, 5000);
      equal((await guest.act(code, 'skip', { round: round.number })).status, 200, 'skip');
      await hostEvents.next((v) => (v.phase === 'finished' ? true : undefined), 20_000);
      return `room ${code}, task ${round.task.id}`;
    } finally {
      for (const s of streams) s.close();
    }
  }),

  check(G, 'rooms: joining by a code or an invite link', async (site) => {
    for (const code of ['abcdefghjk', `${site.publicUrl.origin}/rooms/abcdefghjk`]) {
      const r = await request(site, `/rooms/go?code=${encodeURIComponent(code)}`);
      assert(r.status === 307 || r.status === 303, `/rooms/go: HTTP ${r.status}`);
      equal(new URL(r.headers.get('location') ?? '', site.url).pathname, '/rooms/abcdefghjk', 'redirect target');
    }
  }),
];
