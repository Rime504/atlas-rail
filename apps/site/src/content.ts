// Every link the site uses, in one place. The one market statistic is cited inline with its source link;
// every other number links to the report it comes from.

export const SITE_URL = 'https://atlasrails.xyz';
export const GITHUB = 'https://github.com/Rime504/atlas-rail';
export const PLAYGROUND = 'https://atlas-rail-playground.vercel.app';
export const VERIFY = `${PLAYGROUND}/verify`;
/** "Become a user": the /start page on this site, and the Tally form it opens. */
export const START = '/start';
export const JOIN_FORM = 'https://tally.so/r/Kpz8Zk';
export const SPEC = `${GITHUB}/blob/master/spec/agent-mandate-v0.1.md`;
export const PROGRAM = 'https://explorer.solana.com/address/CnGoTE5Bxc8MFGaeK5LDv5uAZ7pNiktMunYy8JZcLY4k?cluster=devnet';
export const REDTEAM_REPORT = `${GITHUB}/blob/master/reports/redteam-2026-10-10.md`;
export const CONCURRENCY_REPORT = `${REDTEAM_REPORT}#concurrency-100-simultaneous-payments-against-a-5-cap`;
export const LIVE_RUNS_REPORT = `${GITHUB}/blob/master/reports/playground-live-2026-10-08.md`;
export const THREAT_MODEL = `${GITHUB}/blob/master/docs/security/threat-model.md`;
export const SECURITY_LIMITS = `${GITHUB}#status`;
export const INTEGRATE = `${GITHUB}/blob/master/packages/atlasrails/MANUAL.md`;
export const ROADMAP = `${GITHUB}/blob/master/ROADMAP.md`;
/** Atlas Rail on X; also the contact route for platform licensing. */
export const X_URL = 'https://x.com/RimeK05';

/** The founder, credited on the site, in every post and in the structured data search engines read. */
export const FOUNDER = {
  name: 'Rime Khatib',
  role: 'Co-founder & CEO',
  x: X_URL,
  xHandle: '@RimeK05',
  github: 'https://github.com/Rime504',
};

/** One plain sentence, used for search results, link previews and llms.txt. */
export const PLAIN_PITCH =
  'Atlas Rail sets the rules for what your team and your AI agents can spend on Solana. Every payment is checked against those rules before it is signed, and leaves a receipt anyone can verify.';

export const WHY_NOW_SOURCE =
  'https://solanacompass.com/news/solana-processes-76-of-all-x402-ai-agent-transactions-232-million-in-four-weeks';
