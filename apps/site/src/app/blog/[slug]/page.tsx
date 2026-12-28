import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Footer } from '@/components/Footer';
import { Nav } from '@/components/Nav';
import { X_URL } from '@/content';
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
    openGraph: { type: 'article', url, siteName: 'Atlas Rail', title: post.title, description: post.subtitle, publishedTime: post.date },
    twitter: { card: 'summary_large_image', title: post.title, description: post.subtitle },
  };
}

export default async function BlogPost({ params }: Props) {
  const { slug } = await params;
  const post = POSTS.find((p) => p.slug === slug);
  if (!post) notFound();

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
          <p className="mt-6 text-[14px] text-faint">
            <time dateTime={post.date}>{formatDate(post.date)}</time>
            {' · '}
            <a href={X_URL} target="_blank" rel="noreferrer" className="link-quiet">
              Follow on X
            </a>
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
        </article>
      </main>
      <Footer />
    </>
  );
}
