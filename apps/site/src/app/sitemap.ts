import type { MetadataRoute } from 'next';
import { SITE_URL } from '@/content';
import { POSTS } from '@/posts';

export default function sitemap(): MetadataRoute.Sitemap {
  const latest = POSTS[0]?.date;
  return [
    { url: SITE_URL, lastModified: latest, changeFrequency: 'weekly', priority: 1 },
    { url: `${SITE_URL}/start`, changeFrequency: 'monthly', priority: 0.8 },
    { url: `${SITE_URL}/blog`, lastModified: latest, changeFrequency: 'weekly', priority: 0.8 },
    ...POSTS.map((p) => ({ url: `${SITE_URL}/blog/${p.slug}`, lastModified: p.date, changeFrequency: 'yearly' as const, priority: 0.6 })),
  ];
}
