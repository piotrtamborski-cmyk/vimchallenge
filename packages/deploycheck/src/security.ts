/**
 * Is the release safe to face the internet: headers and policy, cookies, cross-site requests,
 * input limits, redirects, what the site leaks, who may act in a room, what is reachable from the
 * outside, and the rate limits (last, as they use up this machine's allowance).
 */
import { connect } from 'node:net';
import { Guest, guestCookieName, sharedRoom } from './guest.ts';
import {
  assert,
  check,
  cookieProblems,
  directives,
  equal,
  forgedAddressHeld,
  isLoopback,
  leaks,
  location,
  onSite,
  policyNonce,
  postForm,
  postJson,
  rawRequest,
  request,
  scriptTags,
  Skip,
  type Check,
  type Reply,
  type Site,
} from './harness.ts';

const G = 'security';
const EVIL = 'https://evil.example';
const UNDO = { task: 'undo-a-change', version: 1, keys: ['x', 'u'] };

/** Every endpoint that changes something, with a body it would otherwise accept. */
const writes: { path: string; kind: 'form' | 'json'; body: Record<string, any> }[] = [
  { path: '/api/rooms', kind: 'form', body: { name: 'csrf-check', rounds: '1', level: '1' } },
  { path: '/api/rooms/abcdefghjk/join', kind: 'form', body: { name: 'csrf-check' } },
  { path: '/api/rooms/abcdefghjk/ready', kind: 'json', body: { ready: true } },
  { path: '/api/rooms/abcdefghjk/start', kind: 'json', body: {} },
  { path: '/api/daily/start', kind: 'json', body: { boards: true } },
  { path: '/api/auth/email', kind: 'form', body: { email: 'csrf-check@example.com' } },
  { path: '/api/auth/email/verify', kind: 'form', body: { token: 'x' } },
  { path: '/api/auth/sign-out', kind: 'form', body: {} },
  { path: '/api/account/delete', kind: 'form', body: { confirm: 'delete' } },
  { path: '/api/account/name', kind: 'form', body: { name: 'csrf-check' } },
];

const send = (site: Site, w: (typeof writes)[number], headers: Record<string, string>) =>
  w.kind === 'form' ? postForm(site, w.path, w.body, { headers }) : postJson(site, w.path, w.body, { headers });

const pages = ['/', '/tasks', '/tasks/undo-a-change', '/lessons', '/rooms', '/sign-in', '/daily', '/leaderboards'];

async function each(items: readonly string[], f: (item: string) => Promise<void>): Promise<void> {
  const failures: string[] = [];
  for (const item of items) {
    try {
      await f(item);
    } catch (err) {
      failures.push((err as Error).message);
    }
  }
  assert(failures.length === 0, failures.slice(0, 6).join('; '));
}

/** True when nothing answers on the port within a few seconds. */
function closed(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port, timeout: 3000 });
    socket.once('connect', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(true));
  });
}

/** Sends judge runs until the rate limit answers 429, at most `max`; the replies, in order. */
async function untilLimited(site: Site, max: number, headers: (i: number) => Record<string, string>): Promise<Reply[]> {
  const replies: Reply[] = [];
  while (replies.length < max && replies.at(-1)?.status !== 429)
    replies.push(await postJson(site, '/api/judge', UNDO, { headers: headers(replies.length + 1), noRetry: true }));
  return replies;
}

const randomIp = (i: number) => `198.51.100.${(i % 250) + 1}`;

export const securityChecks = (): Check[] => [
  // Headers and policy

  check(G, 'pages send the security headers', async (site) => {
    await each(pages, async (p) => {
      const h = (await request(site, p)).headers;
      const want: [string, RegExp][] = [
        ['x-content-type-options', /^nosniff$/i],
        ['x-frame-options', /^deny$/i],
        ['referrer-policy', /^(strict-origin-when-cross-origin|strict-origin|no-referrer|same-origin)$/i],
        ['permissions-policy', /camera=\(\)/],
      ];
      for (const [name, re] of want) assert(re.test(h.get(name) ?? ''), `${p}: ${name} is ${JSON.stringify(h.get(name))}`);
      assert(!h.has('x-powered-by'), `${p}: x-powered-by ${h.get('x-powered-by')}`);
    });
  }),

  check(G, 'HSTS on HTTPS, for at least six months', async (site) => {
    const r = await request(site, '/');
    const hsts = r.headers.get('strict-transport-security') ?? '';
    const maxAge = Number(/max-age=(\d+)/.exec(hsts)?.[1] ?? 0);
    if (site.url.protocol !== 'https:') {
      assert(maxAge > 0, 'no Strict-Transport-Security, so none behind HTTPS either');
      throw new Skip('the site is tested over HTTP; browsers honour HSTS over HTTPS only');
    }
    assert(maxAge >= 15_552_000, `max-age=${maxAge}`);
  }),

  check(G, 'Content Security Policy: strict, nonce-based, production', async (site) => {
    await each(pages, async (p) => {
      const policy = (await request(site, p)).headers.get('content-security-policy');
      assert(policy, `${p}: no Content-Security-Policy`);
      const d = directives(policy);
      const script = d.get('script-src') ?? [];
      assert(script.some((v) => v.startsWith("'nonce-")), `${p}: script-src without a nonce`);
      assert(!script.includes("'unsafe-inline'") || script.includes("'strict-dynamic'"), `${p}: script-src allows inline scripts`);
      assert(!script.includes("'unsafe-eval'"), `${p}: script-src allows eval (a development build?)`);
      assert(!(d.get('style-src') ?? []).includes("'unsafe-inline'"), `${p}: style-src allows inline styles (a development build?)`);
      assert(!script.includes('*') && !script.some((v) => /^https?:$/.test(v)), `${p}: script-src allows any host`);
      equal((d.get('object-src') ?? []).join(' '), "'none'", `${p}: object-src`);
      equal((d.get('frame-ancestors') ?? []).join(' '), "'none'", `${p}: frame-ancestors`);
      assert(d.has('base-uri'), `${p}: no base-uri`);
      assert((d.get('form-action') ?? []).join(' ') === "'self'", `${p}: form-action is not 'self'`);
    });
  }),

  check(G, 'CSP nonce: fresh per response, on every script of the page', async (site) => {
    const seen = new Set<string>();
    await each(pages, async (p) => {
      const r = await request(site, p);
      const nonce = policyNonce(r.headers.get('content-security-policy') ?? '');
      assert(nonce && nonce.length >= 16, `${p}: nonce ${JSON.stringify(nonce)}`);
      assert(!seen.has(nonce), `${p}: a nonce was used twice`);
      seen.add(nonce);
      const tags = scriptTags(r.text);
      const without = tags.filter((t) => !t.includes(`nonce="${nonce}"`));
      assert(tags.length > 0, `${p}: no scripts`);
      assert(without.length === 0, `${p}: ${without.length} script(s) without the response's nonce, e.g. ${without[0]?.slice(0, 80)}`);
    });
  }),

  check(G, 'API answers are JSON, not sniffed, not cached', async (site) => {
    const replies: [string, Reply][] = [
      ['/api/health', await request(site, '/api/health')],
      ['/api/daily', await request(site, '/api/daily')],
      ['/api/judge', await postJson(site, '/api/judge', { ...UNDO, keys: 'x' })],
      ['/api/rooms/abcdefghjk', await request(site, '/api/rooms/abcdefghjk')],
    ];
    for (const [p, r] of replies) {
      assert(/^application\/json/.test(r.headers.get('content-type') ?? ''), `${p}: content-type ${r.headers.get('content-type')}`);
      assert(/no-store/.test(r.headers.get('cache-control') ?? ''), `${p}: cache-control ${r.headers.get('cache-control')}`);
      equal(r.headers.get('x-content-type-options'), 'nosniff', `${p}: x-content-type-options`);
    }
  }),

  check(G, 'no cross-origin access (CORS) for any origin', async (site) => {
    const preflight = await request(site, '/api/judge', {
      method: 'OPTIONS',
      origin: EVIL,
      headers: { 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' },
    });
    assert(!preflight.headers.has('access-control-allow-origin'), `preflight allows ${preflight.headers.get('access-control-allow-origin')}`);
    for (const p of ['/api/health', '/api/daily', '/api/rooms/abcdefghjk']) {
      const r = await request(site, p, { origin: EVIL });
      assert(!r.headers.has('access-control-allow-origin'), `${p} allows ${r.headers.get('access-control-allow-origin')}`);
    }
  }),

  // Cookies

  check(G, 'guest cookie: HttpOnly, SameSite, host-only', async (site) => {
    // A visitor without a cookie trying to join gets one; an invalid name keeps them out of any room.
    const r = await postForm(site, '/api/rooms/abcdefghjk/join', { name: '-' }, { origin: true });
    const cookie = r.cookies.find((c) => c.name === guestCookieName(site));
    assert(cookie, `joining set no guest cookie (HTTP ${r.status})`);
    const problems = cookieProblems(cookie, { secure: site.publicUrl.protocol === 'https:', httpOnly: true, hostPrefix: true });
    assert(problems.length === 0, problems.join(', '));
    assert(/^[\w-]{43}$/.test(cookie.value), 'the guest token is not 256 random bits');
    assert(Number(cookie.attributes.get('max-age')) <= 90 * 86_400, `max-age ${cookie.attributes.get('max-age')}`);
  }),

  check(G, 'language cookie: SameSite, Secure on HTTPS', async (site) => {
    const r = await request(site, '/en/tasks');
    const c = r.cookies.find((x) => x.name === 'vc_lang');
    assert(c, 'no vc_lang cookie');
    const problems = cookieProblems(c, { secure: site.publicUrl.protocol === 'https:', httpOnly: false, hostPrefix: false });
    assert(problems.length === 0, problems.join(', '));
  }),

  check(G, 'a made-up session or guest cookie gives no identity', async (site) => {
    const secure = site.publicUrl.protocol === 'https:';
    const session = `${secure ? '__Host-vc_session' : 'vc_session'}=${'A'.repeat(43)}`;
    const judged = await postJson(site, '/api/judge', UNDO, { headers: { cookie: session } });
    equal(judged.json?.signedIn, false, 'signedIn with a made-up session');
    const account = await request(site, '/account', { headers: { cookie: session } });
    assert(account.status >= 300 && account.status < 400, `/account with a made-up session: HTTP ${account.status}`);
    const odd = await postJson(site, '/api/rooms/abcdefghjk/ready', { ready: true }, { origin: true, headers: { cookie: `${guestCookieName(site)}=../../etc/passwd` } });
    equal(odd.status, 401, 'a malformed guest token');
  }),

  // Cross-site requests

  check(G, `cross-site POSTs are refused (${writes.length} endpoints)`, async (site) => {
    const failures: string[] = [];
    for (const w of writes) {
      for (const [how, headers] of [
        ['another Origin', { origin: EVIL }],
        ['Origin null from another site', { origin: 'null', 'sec-fetch-site': 'cross-site' }],
        ['no Origin', {}],
        ['a look-alike Origin', { origin: `${site.publicUrl.origin}.evil.example` }],
      ] as [string, Record<string, string>][]) {
        const r = await send(site, w, headers);
        if (r.status !== 403) failures.push(`${w.path} with ${how}: HTTP ${r.status}`);
      }
    }
    assert(failures.length === 0, failures.slice(0, 6).join('; '));
  }),

  check(G, 'JSON endpoints refuse other content types (no simple cross-site requests)', async (site) => {
    const judged = await request(site, '/api/judge', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify(UNDO) });
    equal(judged.status, 415, '/api/judge as text/plain');
    for (const p of ['/api/rooms/abcdefghjk/ready', '/api/daily/start']) {
      const r = await request(site, p, { method: 'POST', origin: true, headers: { 'content-type': 'text/plain' }, body: '{}' });
      equal(r.status, 415, `${p} as text/plain`);
      const f = await postForm(site, p, { ready: 'true' }, { origin: true });
      equal(f.status, 415, `${p} as a form`);
    }
  }),

  check(G, 'actions need an identity', async (site) => {
    const ready = await postJson(site, '/api/rooms/abcdefghjk/ready', { ready: true }, { origin: true });
    equal(ready.status, 401, 'room action without a player');
    const daily = await postJson(site, '/api/daily/start', { boards: true }, { origin: true });
    equal(daily.status, 401, 'daily start signed out');
    const rename = await postForm(site, '/api/account/name', { name: 'someone' }, { origin: true });
    assert(rename.status === 303 && location(site, rename).pathname === '/sign-in', `rename signed out: HTTP ${rename.status} ${rename.headers.get('location')}`);
  }),

  // Rooms

  check(G, 'rooms: outsiders cannot act in a room or take it over', async (site) => {
    const { code, host, member } = await sharedRoom(site);
    const outsider = new Guest(site, `${host.name}-x`);
    {
      // An outsider with a guest cookie of its own.
      equal((await outsider.act(code, 'ready', { ready: true })).status, 404, 'an outsider marking ready');
      equal((await outsider.act(code, 'start')).json?.result, 'not-member', 'an outsider starting');
      const keys = await outsider.act(code, 'keys', { round: 1, from: 0, keys: ['x'] });
      assert(keys.json?.ok !== true, 'an outsider sent keys');
      // A member who is not the host.
      equal((await member.act(code, 'start')).json?.result, 'not-host', 'a member starting');
      // What an outsider sees of the room: names, never tokens or account ids.
      const seen = await outsider.view(code);
      equal(seen.status, 200, 'room view');
      assert(!JSON.stringify(seen.json).includes(host.token) && !/"(g|u):/.test(seen.text), 'the room view shows player ids');
      equal(seen.json?.you, undefined, 'an outsider is a member');
      // Taking a member's name.
      const taken = await outsider.form(`/api/rooms/${code}/join`, { name: host.name });
      assert(/error=name-taken/.test(taken.headers.get('location') ?? ''), `joining with a taken name: ${taken.headers.get('location')}`);
    }
  }),

  check(G, 'rooms: names are checked, markup is refused', async (site) => {
    const { code, host } = await sharedRoom(site);
    const before = (await host.view(code)).json?.members?.length;
    {
      const g = new Guest(site, 'x');
      for (const name of ['<img src=x onerror=alert(1)>', '"><script>alert(1)</script>', "x' OR '1'='1", 'ab', 'a'.repeat(25), 'Zoë', '-lead', ' ']) {
        const r = await g.form(`/api/rooms/${code}/join`, { name });
        equal(r.status, 303, `joining as ${JSON.stringify(name)}`);
        const to = location(site, r);
        equal(to.pathname + to.search, `/rooms/${code}?error=name-invalid`, `joining as ${JSON.stringify(name)}`);
      }
      const view = await host.view(code);
      equal(view.json?.members?.length, before, 'members after the refused joins');
    }
  }),

  check(G, 'rooms: odd codes answer 404, not an error', async (site) => {
    for (const code of ["' OR 1=1--", '../../api/health', '%00', 'A'.repeat(300), '<script>']) {
      const r = await request(site, `/api/rooms/${encodeURIComponent(code)}`);
      assert(r.status === 404, `${JSON.stringify(code)}: HTTP ${r.status}`);
    }
  }),

  // Input limits

  check(G, 'request bodies are limited (declared and chunked)', async (site) => {
    const big = JSON.stringify({ ...UNDO, keys: Array(70_000).fill('x') });
    const headers = { 'content-type': 'application/json' };
    const declared = await rawRequest(site, '/api/judge', 'POST', { headers, body: big });
    equal(declared.status, 413, '/api/judge with a 280 kB body');
    const chunked = await rawRequest(site, '/api/judge', 'POST', { headers, body: big, chunked: true });
    equal(chunked.status, 413, '/api/judge with a chunked 280 kB body');
    const room = await rawRequest(site, '/api/rooms/abcdefghjk/ready', 'POST', {
      headers: { ...headers, origin: site.publicUrl.origin, cookie: `${guestCookieName(site)}=${'a'.repeat(43)}` },
      body: big,
      chunked: true,
    });
    equal(room.status, 413, 'a room action with a chunked 280 kB body');
    const form = await postForm(site, '/api/rooms', { name: 'x'.repeat(10_000), rounds: '1', level: '1' }, { origin: true });
    equal(form.status, 400, 'a 10 kB room form');
  }),

  check(G, 'malformed input is refused cleanly', async (site) => {
    const cases: [string, string][] = [
      ['not JSON', '{"task":'],
      ['an array', '[]'],
      ['keys not tokens', JSON.stringify({ ...UNDO, keys: ['<script>'] })],
      ['keys not an array', JSON.stringify({ ...UNDO, keys: 'xu' })],
      ['a task id with a path', JSON.stringify({ ...UNDO, task: '../../etc/passwd' })],
      ['a prototype key', '{"__proto__":{"task":"undo-a-change"},"version":1,"keys":["x"]}'],
      ['a float version', JSON.stringify({ ...UNDO, version: 1.5 })],
    ];
    for (const [what, body] of cases) {
      const r = await request(site, '/api/judge', { method: 'POST', headers: { 'content-type': 'application/json' }, body });
      assert(r.status === 400, `${what}: HTTP ${r.status}`);
      const leak = leaks(r.text);
      assert(!leak, `${what}: the answer shows ${leak}`);
    }
    const roomBad = await request(site, '/api/rooms/abcdefghjk/ready', { method: 'POST', origin: true, headers: { 'content-type': 'application/json', cookie: `${guestCookieName(site)}=${'a'.repeat(43)}` }, body: '{' });
    equal(roomBad.status, 400, 'a room action with broken JSON');
  }),

  check(G, 'the judge caps the keys of a run', async (site) => {
    const r = await postJson(site, '/api/judge', { ...UNDO, keys: Array(5001).fill('l') });
    equal(r.status, 200, 'HTTP status');
    equal(r.json?.verdict, 'rejected', 'verdict');
    equal(r.json?.reason, 'too-many-keys', 'reason');
  }),

  // Redirects

  check(G, 'no open redirects after sign-in', async (site) => {
    const targets = ['https://evil.example/', '//evil.example', '/\\evil.example', '/%2f%2fevil.example', 'javascript:alert(1)', '/api/auth/sign-out', '/sign-in?next=//evil.example'];
    for (const [i, next] of targets.entries()) {
      // An invalid address: the site answers with the sign-in page, keeping a `next` it accepted. Each
      // post uses up some of this address's allowance of email links, so three are enough.
      if (i < 3) {
        const r = await postForm(site, '/api/auth/email', { email: 'not-an-address', next }, { origin: true });
        equal(r.status, 303, `next=${next}`);
        assert(onSite(site, r), `next=${next}: redirected off the site to ${r.headers.get('location')}`);
        const kept = location(site, r).searchParams.get('next');
        assert(kept === null || (kept.startsWith('/') && !kept.startsWith('//') && !kept.startsWith('/\\') && !kept.startsWith('/api/')), `next=${next} kept as ${kept}`);
      }
      const oauth = await request(site, `/api/auth/github/start?next=${encodeURIComponent(next)}`);
      if (oauth.status === 302) {
        const to = location(site, oauth);
        assert(to.hostname === 'github.com', `the GitHub sign-in went to ${to.host}`);
        assert(!to.searchParams.get('redirect_uri')?.includes('evil'), 'the redirect_uri names another site');
      } else assert(onSite(site, oauth), `/api/auth/github/start?next=${next} left the site`);
    }
  }),

  check(G, 'redirects ignore a forged Host', async (site) => {
    for (const headers of [{ host: 'evil.example' }, { 'x-forwarded-host': 'evil.example' }] as Record<string, string>[]) {
      for (const send of [() => request(site, '/en/tasks', { headers }), () => postForm(site, '/api/auth/sign-out', {}, { origin: true, headers })]) {
        const r = await send();
        if (r.status === 403 || r.status === 400) continue;
        assert(r.status >= 300 && r.status < 400, `HTTP ${r.status}`);
        assert(!/evil\.example/.test(r.headers.get('location') ?? ''), `Location ${r.headers.get('location')} with ${Object.keys(headers)[0]}`);
      }
    }
  }),

  check(G, 'sign-in: OAuth callbacks and email links need their own state', async (site) => {
    for (const provider of ['github', 'google']) {
      const r = await request(site, `/api/auth/${provider}/callback?code=x&state=forged`, { headers: { cookie: 'vc_oauth=other; __Host-vc_oauth=other' } });
      assert(r.status === 303 && onSite(site, r), `${provider} callback: HTTP ${r.status}`);
      assert(/error=(oauth-expired|provider-off)/.test(r.headers.get('location') ?? ''), `${provider} callback with a forged state: ${r.headers.get('location')}`);
      assert(!r.cookies.some((c) => /vc_session/.test(c.name) && c.value), `${provider} callback set a session`);
    }
    const link = await postForm(site, '/api/auth/email/verify', { token: 'A'.repeat(43) }, { origin: true });
    assert(/error=link-expired/.test(link.headers.get('location') ?? ''), `a made-up email link: ${link.headers.get('location')}`);
    assert(!link.cookies.some((c) => /vc_session/.test(c.name) && c.value), 'a made-up email link set a session');
    // Opening a link only shows a button: a mail scanner fetching it must not sign anyone in.
    const opened = await request(site, `/sign-in/email?token=${'A'.repeat(43)}`);
    equal(opened.status, 200, 'the email link page');
    assert(!opened.cookies.some((c) => /vc_session/.test(c.name)), 'opening the link set a session');
  }),

  // What the site shows

  check(G, 'reflected text is escaped', async (site) => {
    const payload = '"><script>alert(1)</script><img src=x onerror=alert(1)>';
    for (const p of [`/sign-in?error=${encodeURIComponent(payload)}&next=${encodeURIComponent(payload)}`, `/rooms?error=${encodeURIComponent(payload)}`, `/tasks?q=${encodeURIComponent(payload)}`, `/leaderboards?period=${encodeURIComponent(payload)}&at=${encodeURIComponent(payload)}`, `/no-such-page-${encodeURIComponent(payload)}`]) {
      const r = await request(site, p);
      assert(r.status < 500, `${p}: HTTP ${r.status}`);
      assert(!r.text.includes('<script>alert(1)</script>') && !r.text.includes('<img src=x onerror'), `${p}: the payload is in the page unescaped`);
    }
  }),

  check(G, 'errors show no stack traces, paths or secrets', async (site) => {
    const replies = [
      await request(site, '/leaderboards?period=week&at=9999-99-99&page=-1'),
      await request(site, '/tasks/undo-a-change?text=99999'),
      await request(site, '/api/judge', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"task":"undo-a-change","version":1,"text":1e309,"keys":[]}' }),
      await request(site, '/api/daily/nope', { method: 'POST', origin: true, headers: { 'content-type': 'application/json' }, body: '{}' }),
    ];
    for (const r of replies) {
      assert(r.status < 500, `HTTP ${r.status}`);
      const leak = leaks(r.text);
      assert(!leak, `the answer shows ${leak}`);
    }
  }),

  check(G, 'broken percent-encoding in the address is a bad request', async (site) => {
    const failures: string[] = [];
    for (const p of ['/tasks/%ff', '/api/rooms/%ff', '/%e0%a4%a', '/_next/static/%ff', '/tasks/%C0%AF']) {
      const r = await rawRequest(site, p);
      const leak = leaks(r.text);
      assert(!leak, `${p}: the answer shows ${leak}`);
      if (r.status !== 400 && r.status !== 404) failures.push(`${p}: HTTP ${r.status}`);
    }
    // Next.js fails on these with 500 before the app sees them; deploy/request-guard.ts answers first.
    assert(failures.length === 0, `${failures.join(', ')} (is the web unit loading deploy/request-guard.ts?)`);
  }),

  check(G, 'no files outside the app are served', async (site) => {
    const paths = [
      '/.env', '/.env.local', '/.git/config', '/.git/HEAD', '/package.json', '/next.config.ts', '/apps/web/.env.example',
      '/.data/vimchallenge.db', '/accounts.db', '/_next/../package.json', '/_next/static/../../package.json',
      '/%2e%2e/%2e%2e/etc/passwd', '/_next/static/..%2f..%2f..%2fpackage.json', '/.next/BUILD_ID', '/_next/BUILD_ID', '/server.js',
    ];
    const served: string[] = [];
    for (const p of paths) {
      const res = await rawRequest(site, p);
      const text = res.text;
      if (res.status === 200 && /"dependencies"|\[core\]|root:x:|SQLite format|^ref: |GITHUB_CLIENT/.test(text)) served.push(p);
      else if (res.status === 200 && !/<html/i.test(text)) served.push(`${p} (HTTP 200)`);
    }
    assert(served.length === 0, `served: ${served.join(', ')}`);
  }),

  check(G, 'no source maps or development endpoints', async (site) => {
    const html = (await request(site, '/')).text;
    const script = /src="(\/_next\/static\/[^"]+\.js)"/.exec(html)?.[1];
    assert(script, 'no script on the home page');
    const map = await request(site, `${script}.map`);
    assert(map.status === 404, `${script}.map: HTTP ${map.status}`);
    for (const p of ['/_next/webpack-hmr', '/__nextjs_original-stack-frame?file=x', '/__nextjs_launch-editor?file=x', '/xx/tasks']) {
      const r = await request(site, p);
      assert(r.status === 404 || r.status === 400 || r.status === 405, `${p}: HTTP ${r.status}`);
    }
  }),

  check(G, 'only the expected methods', async (site) => {
    for (const method of ['PUT', 'DELETE', 'PATCH']) {
      const r = await request(site, '/api/judge', { method, headers: { 'content-type': 'application/json' }, body: '{}' });
      equal(r.status, 405, `${method} /api/judge`);
    }
    const get = await request(site, '/api/judge');
    equal(get.status, 405, 'GET /api/judge');
    const trace = await rawRequest(site, '/', 'TRACE');
    assert(trace.status >= 400 && !/user-agent: vimchallenge-deploycheck/i.test(trace.text), `TRACE /: HTTP ${trace.status}`);
  }),

  // Reachable from outside

  check(G, 'the judge is not reachable from outside', async (site) => {
    if (isLoopback(site.url)) throw new Skip('the site is tested on this host; run from another machine to check the network');
    for (const port of [3101]) assert(await closed(site.url.hostname, port), `port ${port} on ${site.url.hostname} answers`);
    // Nor through the web app.
    const r = await request(site, '/v1/judge', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(UNDO) });
    assert(r.status === 404 || r.status === 405, `/v1/judge on the site: HTTP ${r.status}`);
    const healthz = await request(site, '/healthz');
    equal(healthz.status, 404, '/healthz on the site');
  }),

  check(G, 'HTTPS: plain HTTP is redirected', async (site) => {
    if (site.publicUrl.protocol !== 'https:' || site.url.protocol !== 'https:') throw new Skip('the site is not tested over HTTPS');
    const plain = new URL(site.url);
    plain.protocol = 'http:';
    const res = await fetch(plain, { redirect: 'manual', signal: AbortSignal.timeout(site.timeoutMs) });
    assert(res.status >= 300 && res.status < 400 && res.headers.get('location')?.startsWith('https://'), `http:// answers HTTP ${res.status} without going to https://`);
  }),

  // Rate limits: last, as they use up this machine's allowance for a minute or two.

  check(G, 'rate limit: the judge refuses a flood', async (site) => {
    if (!site.rateLimits) throw new Skip('--no-rate-limits');
    const replies = await untilLimited(site, 60, () => ({}));
    const last = replies.at(-1)!;
    assert(last.status === 429, `60 runs in a row were never limited (the last: HTTP ${last.status})`);
    assert(Number(last.headers.get('retry-after')) > 0, '429 without Retry-After');
    return `429 after ${replies.length} runs`;
  }),

  check(G, 'rate limit: forged client-address headers do not escape it', async (site) => {
    if (!site.rateLimits) throw new Skip('--no-rate-limits');
    if (isLoopback(site.url)) throw new Skip('on the host the proxy’s header is trusted by design; run through the public address');
    const failures: string[] = [];
    for (const name of ['x-forwarded-for', 'x-real-ip', 'cf-connecting-ip', 'true-client-ip', 'forwarded', 'x-vc-client-address']) {
      // The limit is used up by the check before; a forged address must not get a fresh allowance.
      const value = (i: number) => (name === 'forwarded' ? `for=${randomIp(i)}` : randomIp(i));
      const replies = await untilLimited(site, 3, (i) => ({ [name]: value(i) }));
      if (!forgedAddressHeld(name, replies)) failures.push(name);
    }
    assert(
      failures.length === 0,
      `a made-up ${failures.join(', ')} header gets a fresh allowance, so anyone can escape the limits: CLIENT_IP_HEADER must name a header that the proxy in front, or deploy/client-address.ts on a server without one, always overwrites`,
    );
  }),
];
