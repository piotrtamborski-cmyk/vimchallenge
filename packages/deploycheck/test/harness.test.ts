import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy } from '../../../apps/web/lib/csp.ts';
import { cookieProblems, directives, forgedAddressHeld, leaks, parseSetCookie, policyNonce, runChecks, scriptTags, Skip, Warn, check, assert, type Site } from '../src/harness.ts';

const site: Site = { url: new URL('http://127.0.0.1:1'), publicUrl: new URL('https://vimchallenge.com'), rateLimits: false, timeoutMs: 100 };

describe('cookies', () => {
  it('parses attributes', () => {
    const c = parseSetCookie('__Host-vc_guest=abc%3D; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax; Secure');
    expect(c.name).toBe('__Host-vc_guest');
    expect(c.value).toBe('abc%3D');
    expect(c.attributes.get('max-age')).toBe('2592000');
    expect(c.attributes.has('httponly')).toBe(true);
  });

  it('finds what a cookie lacks', () => {
    const good = parseSetCookie('__Host-vc_session=x; Path=/; HttpOnly; SameSite=Lax; Secure');
    expect(cookieProblems(good, { secure: true, httpOnly: true, hostPrefix: true })).toEqual([]);
    const bad = parseSetCookie('vc_session=x; Domain=vimchallenge.com; SameSite=None');
    expect(cookieProblems(bad, { secure: true, httpOnly: true, hostPrefix: true })).toEqual([
      'SameSite is none',
      'Path is not /',
      'no HttpOnly',
      'no Secure',
      'no __Host- prefix',
      'has a Domain (sent to subdomains)',
    ]);
    // Over plain HTTP (a test server) Secure and the prefix cannot be had.
    expect(cookieProblems(parseSetCookie('vc_guest=x; Path=/; HttpOnly; SameSite=Lax'), { secure: false, httpOnly: true, hostPrefix: true })).toEqual([]);
  });
});

describe('a forged client address', () => {
  const reply = (status: number, headers: Record<string, string> = {}) => ({ status, headers: new Headers(headers) });
  const cloudflare = { 'cf-ray': '8f00000000000000-WAW' };

  it('held when the limit still answers', () => {
    expect(forgedAddressHeld('x-forwarded-for', [reply(429)])).toBe(true);
    expect(forgedAddressHeld('cf-connecting-ip', [reply(200), reply(429)])).toBe(true);
  });

  it('escaped when every run was judged', () => {
    expect(forgedAddressHeld('x-forwarded-for', [reply(200), reply(200), reply(200)])).toBe(false);
    expect(forgedAddressHeld('cf-connecting-ip', [reply(200, cloudflare), reply(200, cloudflare)])).toBe(false);
  });

  it('held when Cloudflare refuses its own header, and only then', () => {
    expect(forgedAddressHeld('cf-connecting-ip', [reply(403, cloudflare), reply(403, cloudflare)])).toBe(true);
    expect(forgedAddressHeld('cf-connecting-ip', [reply(403, cloudflare), reply(200, cloudflare)])).toBe(false);
    expect(forgedAddressHeld('cf-connecting-ip', [reply(403)])).toBe(false);
    expect(forgedAddressHeld('x-real-ip', [reply(403, cloudflare)])).toBe(false);
    expect(forgedAddressHeld('cf-connecting-ip', [])).toBe(false);
  });
});

describe('policy', () => {
  it('reads the site’s own policy', () => {
    const policy = contentSecurityPolicy('bm9uY2Vub25jZW5vbmNl');
    expect(policyNonce(policy)).toBe('bm9uY2Vub25jZW5vbmNl');
    const d = directives(policy);
    expect(d.get('frame-ancestors')).toEqual(["'none'"]);
    expect(d.get('script-src')).not.toContain("'unsafe-eval'");
    expect(directives(contentSecurityPolicy('x', true)).get('script-src')).toContain("'unsafe-eval'");
  });

  it('finds script tags', () => {
    expect(scriptTags('<p><script nonce="a" src="/x.js"></script><SCRIPT>1</SCRIPT>')).toEqual(['<script nonce="a" src="/x.js">', '<SCRIPT>']);
  });
});

describe('leaks', () => {
  it('spots stack traces, paths and secrets', () => {
    expect(leaks('Error: x\n    at Object.<anonymous> (/x.js:1:1)')).toBe('a stack trace');
    expect(leaks('cannot open /var/lib/vimchallenge/accounts.db')).toBe('a server path');
    expect(leaks('SQLITE_CONSTRAINT: UNIQUE')).toBe('a database error');
    expect(leaks('key re_abcdefghijklmnopqrstuvwxyz')).toBe('a secret');
    expect(leaks('{"error":"send application/json"}')).toBeUndefined();
  });
});

describe('runChecks', () => {
  it('reports each outcome and goes on after a failure', async () => {
    const results = await runChecks(
      [
        check('g', 'passes', async () => 'note'),
        check('g', 'fails', async () => assert(false, 'wrong')),
        check('g', 'throws', async () => {
          throw new TypeError('boom');
        }),
        check('g', 'warns', async () => {
          throw new Warn('hm');
        }),
        check('g', 'skips', async () => {
          throw new Skip('not here');
        }),
      ],
      site,
      () => {},
    );
    expect(results.map((r) => [r.name, r.outcome, r.detail])).toEqual([
      ['passes', 'pass', 'note'],
      ['fails', 'fail', 'wrong'],
      ['throws', 'fail', 'TypeError: boom'],
      ['warns', 'warn', 'hm'],
      ['skips', 'skip', 'not here'],
    ]);
  });
});
