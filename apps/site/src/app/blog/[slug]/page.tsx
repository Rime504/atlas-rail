import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Footer } from '@/components/Footer';
import { Nav } from '@/components/Nav';
import { FOUNDER, SITE_URL } from '@/content';
import { POSTS, formatDate } from '@/posts';

type Props = { params: Promise<{ slug: string }> };

export const dynamicParams = false;

export function generateStaticParams() {
  return POSTS.map(({ slug }) => ({ slug }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const post = POSTS.find((p) => p.slug === slug);
  if (!post) return {};
  const url = `/blog/${slug}`;
  return {
    title: `${post.title} · Atlas Rail`,
    description: post.subtitle,
    alternates: { canonical: url },
    authors: [{ name: FOUNDER.name, url: FOUNDER.x }],
    openGraph: { type: 'article', url, siteName: 'Atlas Rail', title: post.title, description: post.subtitle, publishedTime: post.date, authors: [FOUNDER.x] },
    twitter: { card: 'summary_large_image', creator: FOUNDER.xHandle, title: post.title, description: post.subtitle },
  };
}

export default async function BlogPost({ params }: Props) {
  const { slug } = await params;
  const post = POSTS.find((p) => p.slug === slug);
  if (!post) notFound();

  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    headline: post.title,
    description: post.subtitle,
    datePublished: post.date,
    url: `${SITE_URL}/blog/${post.slug}`,
    author: { '@type': 'Person', name: FOUNDER.name, url: FOUNDER.x, sameAs: [FOUNDER.x, FOUNDER.github] },
    publisher: { '@id': `${SITE_URL}/#org` },
  };

  return (
    <>
      <Nav />
      <main id="main" className="mx-auto max-w-2xl px-5 pb-24 pt-28 sm:px-8 sm:pt-36">
        <Link href="/blog" className="link-quiet text-[14px]">
          All posts
        </Link>
        <article>
          <h1 className="mt-8 text-[34px] font-semibold leading-[1.1] tracking-[-0.03em] text-white sm:text-[46px]">{post.title}</h1>
          <p className="mt-4 text-[18px] leading-relaxed text-muted">{post.subtitle}</p>
          <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
          <p className="mt-6 text-[14px] text-faint">
            By{' '}
            <a href={FOUNDER.x} target="_blank" rel="author noreferrer" className="link-quiet">
              {FOUNDER.name}
            </a>
            , {FOUNDER.role.toLowerCase()} of Atlas Rail · <time dateTime={post.date}>{formatDate(post.date)}</time>
          </p>
          <div className="mt-10 space-y-6 text-[17px] leading-[1.75] text-white/85">
            {post.body.map((text) => (
              <p key={text}>{text}</p>
            ))}
          </div>
          <h2 className="mt-14 border-t border-line pt-8 text-[15px] font-medium text-white">Sources</h2>
          <ul className="mt-4 space-y-3">
            {post.sources.map((url) => (
              <li key={url}>
                <a href={url} target="_blank" rel="noreferrer" className="link-quiet break-words text-[14px] [overflow-wrap:anywhere]">
                  {url.replace(/^https?:\/\/(www\.)?/, '')}
                </a>
              </li>
            ))}
          </ul>
          <aside className="card mt-14 p-6">
            <p className="text-[15px] text-white">
              Written by {FOUNDER.name}, {FOUNDER.role.toLowerCase()} of Atlas Rail.
            </p>
            <p className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-[14px]">
              <a href={FOUNDER.x} target="_blank" rel="author noreferrer" className="link-quiet">
                Follow {FOUNDER.xHandle} on X
              </a>
              <a href={FOUNDER.github} target="_blank" rel="noreferrer" className="link-quiet">
                Rime504 on GitHub
              </a>
            </p>
          </aside>
        </article>
      </main>
      <Footer />
    </>
  );
}
