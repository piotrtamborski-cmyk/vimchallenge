/**
 * The sitemap (`/sitemap.xml`, app/sitemap.ts): every public page once per language, each with
 * the addresses of the same page in the other languages, the same set as the `hreflang` links
 * the layout puts on the page. English has no prefix, and `x-default` is the English address.
 *
 * Only pages worth finding in a search: not the account, signing in, or a room's own address
 * (a room lives for one game).
 */
import { lessons, tasks } from '@vimchallenge/tasks';
import type { MetadataRoute } from 'next';
import { DEFAULT_LANG, LANGS, localePath } from './i18n/locales.ts';

/** The public pages, as paths without a language. */
export function publicPaths(): string[] {
  return [
    '/',
    '/lessons',
    ...lessons.map((l) => `/lessons/${l.id}`),
    '/tasks',
    ...tasks.map((t) => `/tasks/${t.id}`),
    '/daily',
    '/rooms',
    '/leaderboards',
    '/privacy',
  ];
}

export function sitemapEntries(base: URL, langs: readonly string[] = LANGS): MetadataRoute.Sitemap {
  const url = (lang: string, path: string) => new URL(localePath(lang, path), base).href;
  return publicPaths().flatMap((path) => {
    const languages = Object.fromEntries([
      ...langs.map((l) => [l, url(l, path)]),
      ['x-default', url(DEFAULT_LANG, path)],
    ]);
    return langs.map((lang) => ({ url: url(lang, path), alternates: { languages } }));
  });
}
