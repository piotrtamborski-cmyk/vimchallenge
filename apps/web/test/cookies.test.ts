import { describe, expect, it } from 'vitest';
import { readCookie } from '../lib/auth/cookies.ts';

describe('readCookie', () => {
  it('reads a value, and takes one with broken percent-encoding as no cookie', () => {
    const headers = new Headers({ cookie: 'vc_session=%E0%A4%A; vc_guest=a%2Db; other=1' });
    expect(readCookie(headers, 'vc_session')).toBeUndefined();
    expect(readCookie(headers, 'vc_guest')).toBe('a-b');
    expect(readCookie(headers, 'other')).toBe('1');
    expect(readCookie(headers, 'missing')).toBeUndefined();
  });
});
