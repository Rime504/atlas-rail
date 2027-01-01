import type { MetadataRoute } from 'next';
import { SITE_URL } from '@/content';

// Everyone may read the site, including AI search and answer engines, so they can find and quote it.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: '*', allow: '/' }],
    sitemap: `${SITE_URL}/sitemap.xml`,
    host: SITE_URL,
  };
}
