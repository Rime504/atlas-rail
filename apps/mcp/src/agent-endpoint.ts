import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';

/*
 * The owner's side. `atlasrails agent` runs this next to the gate and the signer, and the MCP server
 * (a separate process that the assistant starts) reaches it over localhost. It offers "ask to pay",
 * "what happened to that payment" and "what are the rules". It has no way to approve a payment, to
 * change the rules or to read a key.
 */

const MAX_BODY_BYTES = 16 * 1024;
/** Assistants give up on slow tools, so an answer never takes longer than this. */
const ANSWER_WITHIN_MS = 40_000;
const KEEP_PAYMENTS = 500;

/** The part of `setupAgent`'s result this needs. */
export interface PayingAgent {
  pay(payment: { amount: bigint; url: string; approvalId?: string }): Promise<PayOutcome>;
}

/** The fields of atlasrails' `PaymentResult` that the answers use. */
export interface PayOutcome {
  status: string;
  message?: string;
  reason?: string;
  approvalId?: string;
  settleSignature?: string;
  receipt?: { id: string };
  anchorError?: string | null;
  error?: { message: string; nextAction?: string; fundsMayHaveMoved?: boolean };
}

export interface AgentEndpoint {
  url: string;
  token: string;
  close(): Promise<void>;
}

export interface AgentEndpointOptions {
  agent: PayingAgent;
  /** Shown to the assistant as they are. */
  rules: string;
  /** Called with one line per finished payment, for the owner's terminal. */
  onPayment?: (line: string) => void;
  answerWithinMs?: number;
}

/** "$0.50" is "0.50". Strings only reach here through this check, so no rounding can change a price. */
export function dollarsToBaseUnits(value: unknown): bigint | null {
  const match = /^(\d{1,9})(?:\.(\d{1,6}))?$/.exec(typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '');
  if (!match) return null;
  const units = BigInt(match[1]) * 1_000_000n + BigInt((match[2] ?? '').padEnd(6, '0'));
  return units > 0n ? units : null;
}

/** What the assistant reads. It must be impossible to mistake "not paid" or "not known" for "paid". */
export function describeOutcome(result: PayOutcome, amount: string): string {
  if (result.status === 'paid') {
    return [
      `PAID $${amount} in test money on Solana Devnet.`,
      `Receipt: ${result.receipt?.id ?? 'missing'}`,
      `Transaction: https://explorer.solana.com/tx/${result.settleSignature}?cluster=devnet`,
      ...(result.anchorError ? [`The receipt is not stored on Solana yet: ${result.anchorError}`] : []),
    ].join('\n');
  }
  if (result.status === 'denied' && result.approvalId) {
    return [
      `NOT PAID. WAITING FOR THE OWNER. Nothing was signed.`,
      `Why: ${result.reason ?? result.message ?? 'The rules ask for the owner.'}`,
      `Tell the owner that approval ${result.approvalId} is waiting. The command to sign it is in their Atlas Rail terminal. Only the owner may run it.`,
      `After the owner says it is signed, call pay again with the same amount_usd and url, and approval_id "${result.approvalId}".`,
    ].join('\n');
  }
  if (result.status === 'denied') {
    return `NOT PAID. REFUSED by the owner's rules. Nothing was signed. Do not try again.\nWhy: ${result.reason ?? result.message ?? 'Against the rules.'}`;
  }
  if (result.status === 'needs_top_up') {
    return `NOT PAID. The deposit cannot cover this payment. Only the owner can add to it.\n${result.message ?? ''}`.trim();
  }
  const detail = [result.error?.message ?? result.message, result.error?.nextAction].filter(Boolean).join(' ');
  if (result.status === 'failed' && !result.error?.fundsMayHaveMoved) return `NOT PAID. The payment failed. ${detail}`.trim();
  return `NOT KNOWN. The payment may have gone through. Do not pay again. Ask the owner to check the chain. ${detail}`.trim();
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new Error('Request body too large');
    chunks.push(chunk as Buffer);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  if (!body || typeof body !== 'object') throw new Error('Body must be an object');
  return body as Record<string, unknown>;
}

export async function startAgentEndpoint(options: AgentEndpointOptions): Promise<AgentEndpoint> {
  const token = randomBytes(24).toString('hex');
  const expected = Buffer.from(`Bearer ${token}`);
  const payments = new Map<string, { answer: string | null; done: Promise<string> }>();

  function start(amount: bigint, url: string, approvalId?: string): string {
    const id = `pay_${randomBytes(8).toString('hex')}`;
    const shown = `${amount / 1_000_000n}.${(amount % 1_000_000n).toString().padStart(6, '0').replace(/0{1,4}$/, '')}`;
    const done = options.agent
      .pay({ amount, url, ...(approvalId ? { approvalId } : {}) })
      // An exception says nothing about whether a transaction was already sent.
      .catch((error: unknown): PayOutcome => ({ status: 'unknown', message: error instanceof Error ? error.message : String(error) }))
      .then((result) => {
        const answer = describeOutcome(result, shown);
        payment.answer = answer;
        options.onPayment?.(`$${shown} for ${url}: ${answer.split('\n')[0]}`);
        return answer;
      });
    const payment: { answer: string | null; done: Promise<string> } = { answer: null, done };
    payments.set(id, payment);
    for (const [old, { answer }] of payments) {
      if (payments.size <= KEEP_PAYMENTS) break;
      if (answer !== null) payments.delete(old);
    }
    return id;
  }

  async function answer(id: string): Promise<string> {
    const payment = payments.get(id);
    if (!payment) return `NOT KNOWN. No payment ${id} here. Ask the owner to check their Atlas Rail terminal before paying again.`;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<string>((resolve) => {
      timer = setTimeout(() => resolve(`STILL WORKING. Not finished yet. Do not pay again. Call payment_status with payment_id "${id}".`), options.answerWithinMs ?? ANSWER_WITHIN_MS);
    });
    try {
      return await Promise.race([payment.done, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  const server = createServer((req, res) => {
    const send = (status: number, text: string) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ text }));
    };
    const handle = async () => {
      const given = Buffer.from(req.headers.authorization ?? '');
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return send(401, 'Wrong token');
      if (req.method === 'GET' && req.url === '/rules') return send(200, options.rules);
      if (req.method === 'POST' && req.url === '/pay') {
        const body = await readJson(req);
        const amount = dollarsToBaseUnits(body.amount_usd);
        if (amount === null) return send(400, 'NOT PAID. amount_usd must be dollars such as "0.50", above zero, with at most 6 decimals.');
        if (typeof body.url !== 'string' || !/^https?:\/\//.test(body.url)) return send(400, 'NOT PAID. url must be an http(s) address.');
        if (body.approval_id !== undefined && typeof body.approval_id !== 'string') return send(400, 'NOT PAID. approval_id must be text.');
        return send(200, await answer(start(amount, body.url, body.approval_id || undefined)));
      }
      if (req.method === 'POST' && req.url === '/status') return send(200, await answer(String((await readJson(req)).payment_id)));
      return send(404, 'Not found');
    };
    handle().catch((error: unknown) => send(400, error instanceof Error ? error.message : 'Bad request'));
  });
  await new Promise<void>((done, failed) => {
    server.once('error', failed);
    server.listen(0, '127.0.0.1', done);
  });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    token,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}
