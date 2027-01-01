import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import './globals.css';
import { FOUNDER, GITHUB, PLAIN_PITCH, SITE_URL, X_URL } from '@/content';

// Latin variable font checked in (src/fonts, SIL OFL): the build never fetches from Google Fonts.
const spaceGrotesk = localFont({ src: '../fonts/space-grotesk.woff2', weight: '300 700', variable: '--font-space-grotesk', display: 'swap' });

const TITLE = 'Atlas Rail · Proof of permission for every AI agent payment';
const DESCRIPTION = `${PLAIN_PITCH} Spending limits for AI agent payments and x402, open source, live on Solana devnet.`;

const KEYWORDS = [
  'AI agent payments',
  'agent spending limits',
  'x402',
  'x402 Solana',
  'Solana payments',
  'USDC payments',
  'stablecoin payments',
  'stablecoin payroll',
  'crypto payroll',
  'agent wallet security',
  'AI agent wallet',
  'payment authorization',
  'spending controls',
  'on-chain receipts',
  'proof of payment',
  'DeFi',
  'Atlas Rail',
];

// Structured data: tells search and AI engines who makes Atlas Rail and who founded it.
const ORG_JSON_LD = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'Organization',
      '@id': `${SITE_URL}/#org`,
      name: 'Atlas Rail',
      url: SITE_URL,
      logo: `${SITE_URL}/icon.svg`,
      description: PLAIN_PITCH,
      sameAs: [X_URL, GITHUB],
      founder: { '@id': `${SITE_URL}/#founder` },
    },
    {
      '@type': 'Person',
      '@id': `${SITE_URL}/#founder`,
      name: FOUNDER.name,
      jobTitle: `${FOUNDER.role}, Atlas Rail`,
      worksFor: { '@id': `${SITE_URL}/#org` },
      sameAs: [FOUNDER.x, FOUNDER.github],
    },
    {
      '@type': 'SoftwareApplication',
      name: 'Atlas Rail',
      applicationCategory: 'FinanceApplication',
      operatingSystem: 'Web',
      url: SITE_URL,
      description: PLAIN_PITCH,
      publisher: { '@id': `${SITE_URL}/#org` },
    },
  ],
};

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: TITLE,
  description: DESCRIPTION,
  applicationName: 'Atlas Rail',
  keywords: KEYWORDS,
  authors: [{ name: FOUNDER.name, url: FOUNDER.x }],
  creator: FOUNDER.name,
  alternates: { canonical: '/', types: { 'application/rss+xml': '/blog/rss.xml' } },
  openGraph: {
    type: 'website',
    url: '/',
    siteName: 'Atlas Rail',
    title: TITLE,
    description: DESCRIPTION,
  },
  twitter: {
    card: 'summary_large_image',
    creator: FOUNDER.xHandle,
    title: TITLE,
    description: DESCRIPTION,
  },
};

export const viewport: Viewport = {
  themeColor: '#07070B',
  colorScheme: 'dark',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={spaceGrotesk.variable}>
      <body className="font-sans">
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(ORG_JSON_LD) }} />
        <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-full focus:bg-white focus:px-4 focus:py-2 focus:text-ink">
          Skip to content
        </a>
        {children}
      </body>
    </html>
  );
}
