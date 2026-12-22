/**
 * The small test runner behind run.ts: checks in groups, run one after another against a live
 * site, each passing, failing, warning or skipped with a line saying why. No test framework: the
 * checks run on the release host itself (from ~/current) with nothing but Node.
 */
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

export type Outcome = 'pass' | 'fail' | 'warn' | 'skip';

export interface Result {
  group: string;
  name: string;
  outcome: Outcome;
  detail?: string;
  ms: number;
}

/** Where and how the site under test is reached. */
export interface Site {
  /** Address the checks send their requests to, e.g. http://127.0.0.1:3100 on the host. */
  url: URL;
  /** The site's PUBLIC_URL: the Origin its forms must come from, the base of its redirects. */
  publicUrl: URL;
  /** The judge service, when it can be reached (on the host): every task is then judged directly. */
  judgeUrl?: URL;
  /** Commit /api/health must report. */
  release?: string;
  /** Whether the checks that use up the rate limits of this machine's address run. */
  rateLimits: boolean;
  /** Per request, in milliseconds. */
  timeoutMs: number;
}

/** A check that cannot run here: reported as skipped with the reason. */
export class Skip extends Error {}
/** A check that found something worth a look but not worth stopping a release for. */
export class Warn extends Error {}

export interface Check {
  group: string;
  name: string;
  run: (site: Site) => Promise<void | string>;
}

export function check(group: string, name: string, run: Check['run']): Check {
  return { group, name, run };
}

export class AssertionError extends Error {}

export function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new AssertionError(message);
}

export function equal<T>(actual: T, expected: T, what: string): void {
  if (actual !== expected) throw new AssertionError(`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

export async function runChecks(checks: readonly Check[], site: Site, onResult: (r: Result) => void): Promise<Result[]> {
  const results: Result[] = [];
  for (const c of checks) {
    const t0 = performance.now();
    let outcome: Outcome = 'pass';
    let detail: string | undefined;
    try {
      const note = await c.run(site);
      if (note) detail = note;
    } catch (err) {
      outcome = err instanceof Skip ? 'skip' : err instanceof Warn ? 'warn' : 'fail';
      detail = err instanceof AssertionError || err instanceof Skip || err instanceof Warn ? err.message : `${(err as Error).name}: ${(err as Error).message}`;
    }
    const r: Result = { group: c.group, name: c.name, outcome, detail, ms: Math.round(performance.now() - t0) };
    results.push(r);
    onResult(r);
  }
  return results;
}

// HTTP

export interface Reply {
  status: number;
  headers: Headers;
  text: string;
  /** The body as JSON, or undefined when it is not JSON. */
  json: any;
  /** Set-Cookie lines, parsed. */
  cookies: SetCookie[];
}

export interface RequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: BodyInit;
  /** Origin header: `true` for the site's own, a string for another, none by default. */
  origin?: boolean | string;
  /** Follow redirects (off by default: the checks look at them). */
  follow?: boolean;
  timeoutMs?: number;
  /** Return a 429 as it is; otherwise the request waits as Retry-After says (up to 30 s) and is sent again. */
  noRetry?: boolean;
}

/** One request to the site; the body is read whole. `path` is resolved against the site's URL. */
export async function request(site: Site, path: string, options: RequestOptions = {}): Promise<Reply> {
  const headers: Record<string, string> = { 'user-agent': 'vimchallenge-deploycheck', ...options.headers };
  if (options.origin === true) headers.origin = site.publicUrl.origin;
  else if (typeof options.origin === 'string') headers.origin = options.origin;
  const res = await fetch(new URL(path, site.url), {
    method: options.method ?? 'GET',
    headers,
    body: options.body,
    redirect: options.follow ? 'follow' : 'manual',
    signal: AbortSignal.timeout(options.timeoutMs ?? site.timeoutMs),
    // Node's fetch needs it for a stream body.
    ...(options.body instanceof ReadableStream ? { duplex: 'half' } : {}),
  } as RequestInit);
  if (res.status === 429 && !options.noRetry && !(options.body instanceof ReadableStream)) {
    // An earlier check used up the allowance: wait as the site asks, once.
    await res.arrayBuffer();
    await sleep(Math.min(30, Number(res.headers.get('retry-after')) || 5) * 1000 + 250);
    return request(site, path, { ...options, noRetry: true });
  }
  const text = await res.text();
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  return { status: res.status, headers: res.headers, text, json, cookies: res.headers.getSetCookie().map(parseSetCookie) };
}

export const postJson = (site: Site, path: string, body: unknown, options: RequestOptions = {}) =>
  request(site, path, { ...options, method: 'POST', headers: { 'content-type': 'application/json', ...options.headers }, body: JSON.stringify(body) });

export const postForm = (site: Site, path: string, fields: Record<string, string>, options: RequestOptions = {}) =>
  request(site, path, {
    ...options,
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...options.headers },
    body: new URLSearchParams(fields).toString(),
  });

/**
 * Whether a forged client-address header fails to give a fresh allowance, going by the replies to
 * requests sent with it once the limit was used up. The app answers 429 when it did not take the
 * header. Cloudflare refuses a request that brings its own `CF-Connecting-IP` with 403 before the
 * app sees it, which is as good; from anything else a 403 says nothing about the limit.
 */
export function forgedAddressHeld(header: string, replies: readonly Pick<Reply, 'status' | 'headers'>[]): boolean {
  if (replies.some((r) => r.status === 429)) return true;
  return header === 'cf-connecting-ip' && replies.length > 0 && replies.every((r) => r.status === 403 && r.headers.has('cf-ray'));
}

/** The redirect target of a reply as a URL, resolved against the site. */
export function location(site: Site, reply: Reply): URL {
  const to = reply.headers.get('location');
  assert(to, `expected a redirect, got HTTP ${reply.status} without Location`);
  return new URL(to, site.url);
}

/** A redirect stays on this site: a relative address, or one on the site's public or tested origin. */
export function onSite(site: Site, reply: Reply): boolean {
  const to = location(site, reply);
  return to.origin === site.publicUrl.origin || to.origin === site.url.origin;
}

/**
 * A request sent as it is written: the path is not normalised (`/a/../b` stays), any method goes
 * (fetch refuses some), and a body is sent with its length or `chunked`. The answer counts even
 * when the server sends it before the whole body arrived and closes the connection, as servers do
 * with bodies that are too large. Status and body only.
 */
export async function rawRequest(
  site: Site,
  path: string,
  method = 'GET',
  options: { headers?: Record<string, string>; body?: string; chunked?: boolean } = {},
): Promise<{ status: number; text: string }> {
  const first = await rawOnce(site, path, method, options);
  if (first.status !== 429) return first;
  // As `request`: an earlier check used up the allowance; wait as the site asks, once.
  await sleep(Math.min(30, first.retryAfter || 5) * 1000 + 250);
  return rawOnce(site, path, method, options);
}

function rawOnce(
  site: Site,
  path: string,
  method: string,
  options: { headers?: Record<string, string>; body?: string; chunked?: boolean },
): Promise<{ status: number; text: string; retryAfter: number }> {
  const send = site.url.protocol === 'https:' ? httpsRequest : httpRequest;
  const headers: Record<string, string> = { 'user-agent': 'vimchallenge-deploycheck', ...options.headers };
  if (options.body !== undefined) {
    if (options.chunked) headers['transfer-encoding'] = 'chunked';
    else headers['content-length'] = String(Buffer.byteLength(options.body));
  }
  return new Promise((resolve, reject) => {
    let answered = false;
    const req = send(
      // A connection of its own: one the server refused a body on is not reused.
      { host: site.url.hostname.replace(/^\[|\]$/g, ''), port: site.url.port || undefined, path, method, headers, timeout: site.timeoutMs, agent: false },
      (res) => {
        answered = true;
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        const done = () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8'), retryAfter: Number(res.headers['retry-after']) || 0 });
        res.on('end', done);
        // Cut off after the answer began (the server closed on a body it refused): what came counts.
        res.on('error', done);
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (err) => {
      if (!answered) reject(err);
    });
    const write = () => {
      if (options.body !== undefined && options.chunked) {
        // In pieces, as a browser streams a body.
        for (let i = 0; i < options.body.length; i += 16_384) req.write(options.body.slice(i, i + 16_384));
        req.end();
      } else req.end(options.body);
    };
    // With `expect: 100-continue` the body goes only once the server asks for it, so a server that
    // refuses it at once can answer before the connection is closed.
    if (/100-continue/i.test(headers.expect ?? '')) {
      req.flushHeaders();
      req.once('continue', write);
    } else write();
  });
}

export const isLoopback = (url: URL) => ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms)));

// Cookies

export interface SetCookie {
  name: string;
  value: string;
  /** Attribute names in lower case, with their values (`''` for flags). */
  attributes: Map<string, string>;
}

export function parseSetCookie(line: string): SetCookie {
  const [pair = '', ...attrs] = line.split(';');
  const eq = pair.indexOf('=');
  const attributes = new Map<string, string>();
  for (const a of attrs) {
    const i = a.indexOf('=');
    const key = (i < 0 ? a : a.slice(0, i)).trim().toLowerCase();
    if (key) attributes.set(key, i < 0 ? '' : a.slice(i + 1).trim());
  }
  return { name: pair.slice(0, eq).trim(), value: pair.slice(eq + 1).trim(), attributes };
}

/**
 * What a cookie of the site must carry: HttpOnly when scripts have no business with it, SameSite
 * Lax or Strict, Path=/, and on HTTPS `Secure` (and the `__Host-` prefix for the account cookies).
 * Returns what is missing, empty when nothing is.
 */
export function cookieProblems(cookie: SetCookie, { secure, httpOnly, hostPrefix }: { secure: boolean; httpOnly: boolean; hostPrefix: boolean }): string[] {
  const problems: string[] = [];
  const sameSite = cookie.attributes.get('samesite')?.toLowerCase();
  if (sameSite !== 'lax' && sameSite !== 'strict') problems.push(`SameSite is ${sameSite ?? 'missing'}`);
  if (cookie.attributes.get('path') !== '/') problems.push('Path is not /');
  if (httpOnly && !cookie.attributes.has('httponly')) problems.push('no HttpOnly');
  if (secure && !cookie.attributes.has('secure')) problems.push('no Secure');
  if (secure && hostPrefix && !cookie.name.startsWith('__Host-')) problems.push('no __Host- prefix');
  if (cookie.attributes.has('domain')) problems.push('has a Domain (sent to subdomains)');
  return problems;
}

// HTML

/** The `<script>` start tags of a page. */
export const scriptTags = (html: string): string[] => html.match(/<script\b[^>]*>/gi) ?? [];

/** The nonce of a `script-src` in a Content Security Policy. */
export const policyNonce = (policy: string): string | undefined => /script-src[^;]*'nonce-([^']+)'/.exec(policy)?.[1];

/** Directives of a Content Security Policy by name. */
export function directives(policy: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const part of policy.split(';')) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name) out.set(name.toLowerCase(), values);
  }
  return out;
}

/** Server-side traces that should never reach a visitor: stack frames, source paths, internals. */
export function leaks(text: string): string | undefined {
  const patterns: [RegExp, string][] = [
    [/\n\s+at [\w$.<>]+ \(/, 'a stack trace'],
    [/\/home\/vimchallenge\/|\/var\/lib\/vimchallenge|node_modules\//, 'a server path'],
    [/SQLITE_|sqlite3?_|no such table/i, 'a database error'],
    [/RESEND_API_KEY|CLIENT_SECRET|re_[A-Za-z0-9]{16,}/, 'a secret'],
  ];
  return patterns.find(([re]) => re.test(text))?.[1];
}
