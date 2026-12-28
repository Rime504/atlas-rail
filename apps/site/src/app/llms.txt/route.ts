import { FOUNDER, GITHUB, PLAIN_PITCH, PLAYGROUND, SITE_URL, SPEC, VERIFY } from '@/content';
import { POSTS } from '@/posts';

export const dynamic = 'force-static';

// llms.txt: a plain map of the site for AI assistants and agents (https://llmstxt.org).
export function GET() {
  const body = `# Atlas Rail

> ${PLAIN_PITCH}

Atlas Rail is spending controls for AI agents and teams paying in stablecoins (USDC) on Solana, including x402 agent payments. The owner signs a mandate (the rules: how much, to whom, how often, and when a human must approve). A gate checks every payment against the mandate before any wallet signs. Each decision gets a signed receipt that anyone can verify on-chain.

Status: live on Solana devnet, open source (Apache 2.0), not yet audited.
Founder: ${FOUNDER.name}, ${FOUNDER.role.toLowerCase()} (X: ${FOUNDER.x}, GitHub: ${FOUNDER.github})

## Try it
- [Playground](${PLAYGROUND}): try to make an agent overspend, no wallet needed
- [Verify a payment](${VERIFY}): check a real receipt from the chain
- [Become a user](${SITE_URL}/start)

## Build
- [Source code](${GITHUB})
- [Agent mandate spec v0.1](${SPEC})

## Blog
${POSTS.map((p) => `- [${p.title}](${SITE_URL}/blog/${p.slug}): ${p.subtitle}`).join('\n')}
`;
  return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}
