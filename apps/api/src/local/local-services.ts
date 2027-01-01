import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { InMemoryOwnerApprovalStore, InMemoryVoucherSpendStore, generateUlid } from '@atlas-rail/database';
import type { MessageSigner } from '@atlas-rail/mandate';
import { DevnetKeyring, assertNotMainnet } from '@atlas-rail/solana';
import { GatedSignerAdapter, mandateVoucherKeys, startSignerService } from '@atlas-rail/x402';
import { ZodError } from 'zod';
import { askChannelVoucher, voucherTokenProblem, type AskChannelVoucherDeps } from '../agent/channel-voucher';
import { OwnerApprovals } from '../agent/owner-approvals';

/*
 * The gate and the signer for one developer on one machine: no Postgres, Redis or .env.
 * Every payment goes through the API's own `askChannelVoucher`. What differs from the hosted API:
 * spend memory and approvals live in memory (a restart forgets them), the gate and the signer share
 * one process, and the owner is told in the terminal instead of on Telegram.
 * Shipped inside the `atlasrails` package as `atlasrails/local`. Devnet testing only.
 */

const MAX_BODY_BYTES = 256 * 1024;

export interface LocalServicesOptions {
  /** Where the throw-away keys are kept. Default `.atlasrails` in the current folder. */
  dir?: string;
  /** Solana RPC the gate reads channels and mandates from. Default: public devnet. */
  rpcUrl?: string;
  /** 0 picks a free port (default). */
  port?: number;
  signerPort?: number;
  /** Called with the message the owner would get. */
  onOwnerMessage?: (text: string, approvalId: string | null) => void;
  /** Replaces the chain reads. The offline demo uses this. */
  chain?: Pick<AskChannelVoucherDeps, 'readChannel' | 'readMandate'>;
}

export interface LocalServices {
  apiUrl: string;
  /** Bearer token for the gate. New on every start. */
  apiToken: string;
  signerUrl: string;
  signerToken: string;
  close(): Promise<void>;
}

/** Holds no key: every voucher key belongs to one mandate, so the signer's shared key is never used. */
const noSharedKey = {
  name: 'no-shared-key',
  publicKey: '11111111111111111111111111111111',
  signMessage: () => Promise.reject(new Error('This signer has no shared key')),
  signTransaction: () => Promise.reject(new Error('This signer has no shared key')),
};

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new Error('Request body too large');
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export async function startLocalServices(options: LocalServicesOptions = {}): Promise<LocalServices> {
  const rpcUrl = options.rpcUrl ?? process.env.SOLANA_RPC_URL ?? 'https://api.devnet.solana.com';
  assertNotMainnet(rpcUrl);
  process.env.SOLANA_RPC_URL = rpcUrl;
  process.env.ATLAS_ALLOW_MOCK_SIGNER = 'true'; // throw-away devnet keys; the keyring still refuses production

  const dir = resolve(options.dir ?? '.atlasrails');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, '.gitignore'), '*\n');
  const instance: MessageSigner = DevnetKeyring.load(join(dir, 'gate-key.json')).signer('instance');
  const trusted = [instance.publicKey];

  const signerToken = randomBytes(24).toString('hex');
  const signer = await startSignerService({
    signer: new GatedSignerAdapter({ inner: noSharedKey, trustedInstanceKeys: trusted }),
    voucherKeys: mandateVoucherKeys(DevnetKeyring.load(join(dir, 'signer-keys.json')), trusted),
    port: options.signerPort ?? 0,
    token: signerToken,
  });

  // The owner's notification. OwnerApprovals talks to Telegram's API; here it reaches the terminal.
  const notify = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).endsWith('/sendMessage')) {
      const text = String((JSON.parse(String(init?.body ?? '{}')) as { text?: unknown }).text ?? '');
      options.onOwnerMessage?.(text.replace('atlas approve', 'npx atlasrails approve'), /own_\w+/.exec(text)?.[0] ?? null);
    }
    return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
  }) as typeof fetch;
  const approvals = new OwnerApprovals({
    store: new InMemoryOwnerApprovalStore(),
    telegram: { token: 'local', ownerChatId: 'terminal' },
    clock: () => Math.floor(Date.now() / 1000),
    newId: generateUlid,
    fetch: notify,
  });
  const spends = new InMemoryVoucherSpendStore();
  const apiToken = randomBytes(24).toString('hex');

  const server = createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    const handle = async () => {
      const path = new URL(req.url ?? '/', 'http://gate').pathname;
      if (req.method === 'GET' && path === '/health') return send(200, { status: 'ok' });
      if (req.method === 'POST' && path === '/v1/channel-voucher') {
        const problem = voucherTokenProblem(req.headers.authorization, apiToken);
        if (problem) return send(problem.status, { error: problem.error });
        return send(200, await askChannelVoucher(await readJson(req), { signerUrl: signer.url, token: signerToken, instance, spends, approvals, ...options.chain }));
      }
      // Same two routes as OwnerApprovalsController: the wallet signature is the credential.
      const approval = /^\/v1\/owner-approvals\/([\w-]{1,100})(\/signature)?$/.exec(path);
      if (approval && req.method === 'GET' && !approval[2]) {
        const found = await approvals.toSign(approval[1]);
        if (!found) return send(404, { message: 'No such approval request' });
        const { terms, message } = found;
        return send(200, { id: found.approval.id, status: found.approval.status, reason: found.approval.reason, terms, message, scheme: 'ed25519', signers: found.approval.signers });
      }
      if (approval && req.method === 'POST' && approval[2]) {
        const body = (await readJson(req)) as { signer?: unknown; signature?: unknown } | null;
        if (typeof body?.signer !== 'string' || typeof body.signature !== 'string') return send(400, { message: 'Body must be { scheme: "ed25519", signer, signature } in base58' });
        const result = await approvals.submitSignature(approval[1], { scheme: 'ed25519', signer: body.signer, signature: body.signature });
        return result.ok ? send(200, { id: approval[1], status: result.approval.status, decidedBy: result.approval.decidedBy }) : send(400, { message: result.reason });
      }
      return send(404, { error: 'Not found' });
    };
    handle().catch((error: unknown) => {
      const message = error instanceof ZodError ? 'Invalid voucher request' : error instanceof Error ? error.message : 'Voucher request failed';
      send(/down|too many requests/i.test(message) ? 503 : 400, { error: message, message });
    });
  });
  try {
    await new Promise<void>((done, failed) => {
      server.once('error', failed);
      server.listen(options.port ?? 0, '127.0.0.1', done);
    });
  } catch (error) {
    await signer.close();
    throw error;
  }

  return {
    apiUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    apiToken,
    signerUrl: signer.url,
    signerToken,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
      await signer.close();
    },
  };
}
