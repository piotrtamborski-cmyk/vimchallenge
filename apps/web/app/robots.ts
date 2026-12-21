import type { MetadataRoute } from 'next';
import { authConfig } from '@/lib/auth/context';

// The sitemap's address uses PUBLIC_URL, which the server reads when it starts, not the build.
export const dynamic = 'force-dynamic';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: '*', allow: '/', disallow: '/api/' },
    sitemap: new URL('/sitemap.xml', authConfig().publicUrl).href,
  };
}
