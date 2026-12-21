import type { MetadataRoute } from 'next';
import { authConfig } from '@/lib/auth/context';
import { sitemapEntries } from '@/lib/sitemap';

// The addresses use PUBLIC_URL, which the server reads when it starts, not the build.
export const dynamic = 'force-dynamic';

export default function sitemap(): MetadataRoute.Sitemap {
  return sitemapEntries(authConfig().publicUrl);
}
