/**
 * The two modules the web unit loads before Next.js (deploy/request-guard.ts, and on a test server
 * deploy/client-address.ts), on a plain HTTP server in this process: they patch every server.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLIENT_ADDRESS_HEADER } from '../../../deploy/client-address.ts';
import { decodablePath } from '../../../deploy/request-guard.ts';

let server: Server;
let base: string;
const seen: { url?: string; address?: string }[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push({ url: req.url, address: req.headers[CLIENT_ADDRESS_HEADER] as string | undefined });
    res.end('app');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe('request guard', () => {
  it('tells broken percent-encoding in the path apart', () => {
    for (const ok of ['/', '/tasks/undo-a-change', '/tasks/%25ff', '/a%20b', '/tasks?text=%ff', '/x#%ff']) expect(decodablePath(ok), ok).toBe(true);
    for (const bad of ['/tasks/%ff', '/%E2%82', '/tasks/%2', '/%C0%AF', '/_next/static/%ff?x=1']) expect(decodablePath(bad), bad).toBe(false);
  });

  it('answers 400 with safe headers, and never reaches the app', async () => {
    seen.length = 0;
    const res = await fetch(`${base}/tasks/%ff`);
    expect(res.status).toBe(400);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(seen).toEqual([]);
  });

  it('passes every other request on', async () => {
    seen.length = 0;
    const res = await fetch(`${base}/tasks?text=%ff`);
    expect(await res.text()).toBe('app');
    expect(seen.map((s) => s.url)).toEqual(['/tasks?text=%ff']);
  });
});

describe('client address', () => {
  it('replaces the header a visitor sent with the connection’s address', async () => {
    seen.length = 0;
    await (await fetch(`${base}/`, { headers: { [CLIENT_ADDRESS_HEADER]: '203.0.113.9' } })).text();
    expect(seen[0]?.address).toBe('127.0.0.1');
  });
});
