import type { Metadata } from 'next';
import Link from 'next/link';
import { Footer } from '@/components/Footer';
import { Nav } from '@/components/Nav';
import { POSTS, formatDate } from '@/posts';

export const metadata: Metadata = {
  title: 'Blog · Atlas Rail',
  description: 'Notes on AI agent payments, permission and Solana.',
  alternates: { canonical: '/blog' },
};

export default function Blog() {
  return (
    <>
      <Nav />
      <main id="main" className="mx-auto max-w-3xl px-5 pb-24 pt-28 sm:px-8 sm:pt-36">
        <h1 className="text-[36px] font-semibold leading-[1.08] tracking-[-0.03em] text-white sm:text-[52px]">Blog</h1>
        <p className="mt-4 text-[17px] text-muted">Notes on AI agent payments, permission and Solana.</p>
        <ul className="mt-12 border-t border-line">
          {POSTS.map((p) => (
            <li key={p.slug} className="border-b border-line">
              <Link href={`/blog/${p.slug}`} className="group block py-7">
                <time dateTime={p.date} className="text-[14px] text-faint">
                  {formatDate(p.date)}
                </time>
                <h2 className="mt-2 text-[22px] font-semibold leading-snug tracking-[-0.02em] text-white group-hover:text-violet-text">{p.title}</h2>
                <p className="mt-2 text-[16px] leading-relaxed text-muted">{p.subtitle}</p>
              </Link>
            </li>
          ))}
        </ul>
      </main>
      <Footer />
    </>
  );
}
