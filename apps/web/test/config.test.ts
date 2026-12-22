import { describe, expect, it } from 'vitest';
import { configFromEnv, EMAIL_LINKS_PER_DAY } from '../lib/auth/config.ts';

const production = { NODE_ENV: 'production' } as NodeJS.ProcessEnv;

describe('email links in the configuration', () => {
  it('are off in production without Resend', () => {
    expect(configFromEnv({ ...production, PUBLIC_URL: 'https://vimchallenge.com' }).mailer).toBeUndefined();
  });

  it('go to the log on a plain-HTTP test server with MAIL_TO_LOG=1', () => {
    expect(configFromEnv({ ...production, PUBLIC_URL: 'http://test-box:3100', MAIL_TO_LOG: '1' }).mailer).toBeTypeOf('function');
  });

  it('never go to the log on an HTTPS site', () => {
    const warnings: string[] = [];
    const config = configFromEnv({ ...production, PUBLIC_URL: 'https://vimchallenge.com', MAIL_TO_LOG: '1' }, (w) => warnings.push(w));
    expect(config.mailer).toBeUndefined();
    expect(warnings).toEqual([expect.stringMatching(/MAIL_TO_LOG is ignored/)]);
  });

  it('go through Resend when it is set up, whatever MAIL_TO_LOG says', async () => {
    const config = configFromEnv({ ...production, PUBLIC_URL: 'http://test-box:3100', MAIL_TO_LOG: '1', RESEND_API_KEY: 're_test', MAIL_FROM: 'x <a@b.c>' });
    expect(config.mailer).toBeTypeOf('function');
    // The Resend mailer is the one that talks to api.resend.com.
    expect(config.mailer!.toString()).toContain('api.resend.com');
  });
});

describe('the daily limit of sign-in emails', () => {
  it('has a default, and takes a positive whole number', () => {
    const warnings: string[] = [];
    const limit = (value?: string) => configFromEnv({ ...production, EMAIL_LINKS_PER_DAY: value }, (w) => warnings.push(w)).emailLinksPerDay;
    expect(limit()).toBe(EMAIL_LINKS_PER_DAY);
    expect(limit('500')).toBe(500);
    expect(warnings).toEqual([]);
    for (const bad of ['0', '-1', '2.5', 'many']) expect(limit(bad), bad).toBe(EMAIL_LINKS_PER_DAY);
    expect(warnings).toHaveLength(4);
  });
});

describe('who runs the site', () => {
  it('is shown only when both the name and the contact are set', () => {
    const warnings: string[] = [];
    const operator = (env: Record<string, string>) => configFromEnv({ ...production, ...env }, (w) => warnings.push(w)).operator;
    expect(operator({})).toBeUndefined();
    expect(operator({ SITE_OPERATOR: ' Ada Lovelace ', SITE_CONTACT: 'support@example.com' })).toEqual({ name: 'Ada Lovelace', contact: 'support@example.com' });
    expect(warnings).toEqual([]);
    expect(operator({ SITE_OPERATOR: 'Ada Lovelace' })).toBeUndefined();
    expect(operator({ SITE_CONTACT: 'support@example.com', SITE_OPERATOR: ' ' })).toBeUndefined();
    expect(warnings).toHaveLength(2);
  });
});
