import { lessons, tasks } from '@vimchallenge/tasks';
import { describe, expect, it } from 'vitest';
import { LANGS } from '../lib/i18n/locales.ts';
import { publicPaths, sitemapEntries } from '../lib/sitemap.ts';

const base = new URL('https://vimchallenge.com');

describe('sitemap', () => {
  const entries = sitemapEntries(base);

  it('lists every public page once per language', () => {
    expect(publicPaths()).toHaveLength(7 + lessons.length + tasks.length);
    expect(entries).toHaveLength(publicPaths().length * LANGS.length);
    expect(new Set(entries.map((e) => e.url)).size).toBe(entries.length);
  });

  it('gives English addresses without a prefix and the others with their code', () => {
    const urls = entries.map((e) => e.url);
    expect(urls).toContain('https://vimchallenge.com/');
    expect(urls).toContain('https://vimchallenge.com/lessons/marks-and-jumps');
    expect(urls).toContain('https://vimchallenge.com/pl');
    expect(urls).toContain('https://vimchallenge.com/de/tasks/return-to-a-mark');
    expect(urls.some((u) => u.includes('/en/') || u.endsWith('/en'))).toBe(false);
  });

  it('links each page to the same page in every language, with English as x-default', () => {
    const page = entries.find((e) => e.url === 'https://vimchallenge.com/fr/lessons')!;
    expect(page.alternates?.languages).toEqual({
      en: 'https://vimchallenge.com/lessons',
      de: 'https://vimchallenge.com/de/lessons',
      es: 'https://vimchallenge.com/es/lessons',
      fr: 'https://vimchallenge.com/fr/lessons',
      it: 'https://vimchallenge.com/it/lessons',
      pl: 'https://vimchallenge.com/pl/lessons',
      pt: 'https://vimchallenge.com/pt/lessons',
      'x-default': 'https://vimchallenge.com/lessons',
    });
  });

  it('leaves out pages not worth a search', () => {
    const urls = entries.map((e) => e.url);
    for (const p of ['/account', '/sign-in', '/rooms/go']) expect(urls.some((u) => u.endsWith(p))).toBe(false);
  });
});
