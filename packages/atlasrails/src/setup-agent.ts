import { randomBytes } from 'node:crypto';
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from '@solana/web3.js';
import { createMint, getOrCreateAssociatedTokenAccount, mintTo } from '@solana/spl-token';
import { SOLANA_DEVNET_CAIP2, createMandate, hashMandate, signMandate, type AgentMandate, type MandateUnusual } from '@atlas-rail/mandate';
import { messageSigner } from './local-voucher';
import { readCloseState } from './channel-flow';
import { createAtlasRail } from './sdk-client';
import { signerAgent } from './signer-agent';
import { AtlasRailError, type AtlasRailClient, type PayRequest, type PaymentResult } from './sdk-types';

/** Where the gate and the signer run. `startLocalServices()` from `atlasrails/local` returns this shape. */
export interface AgentServices {
  apiUrl: string;
  apiToken: string;
  signerUrl: string;
  signerToken?: string;
}

/** All amounts are token base units: 1_000_000n is $1 of a 6-decimal token. */
export interface AgentLimits {
  /** The agent may pay up to this on its own. Above it, the owner is asked. */
  withoutAsking: bigint;
  /** Never more than this in one payment, even if the owner approves. */
  perPayment: bigint;
  /** What the agent may pay on its own in 24 hours. */
  perDay: bigint;
  /** What the agent may pay in total. */
  total: bigint;
}

export interface SetupAgentOptions {
  connection: Connection;
  services: AgentServices;
  /** Signs the rules, holds the deposit and pays the Solana fees. */
  owner: Keypair;
  /** A second person's key. It must differ from the owner's. */
  approver: Keypair;
  /** Signs receipts and stores them on Solana. The owner tops it up with a little devnet SOL. */
  receiptKey: Keypair;
  /** The one address this agent may pay. */
  payTo: string;
  mint: string;
  limits: AgentLimits;
  /**
   * What counts as unusual for this agent. Such a payment waits for the owner even inside the limits.
   * Default: above 5 times its usual payment, above 9 payments in a minute, or the first payment to someone new.
   */
  unusual?: MandateUnusual;
  /** URLs the agent may pay for, for example `https://shop.example/api/*`. */
  resources: string[];
  /** Locked in the payment channel. The agent can never spend more than this. */
  deposit: bigint;
  /** How long the rules last. Default 24 hours. */
  validForSeconds?: number;
  /** How long the seller has to claim signed payments when the owner closes the channel. Default 900. */
  graceSeconds?: number;
  name?: string;
  label?: string;
  /** Local validator only. Default: Solana Devnet. */
  expectedGenesis?: string;
}

export interface AgentPayment {
  /** What this one payment costs, in base units. */
  amount: bigint;
  /** What it is for. Must match one of `resources`. */
  url: string;
  /** From an earlier `denied` result, after the owner signed it. Use the same amount and URL. */
  approvalId?: string;
}

export interface Agent {
  mandate: AgentMandate;
  /** The rules' account on Solana. */
  mandateAddress: string;
  channel: string;
  /** The full client, for `refundRemainder`, `topUp` and `revokeMandate`. */
  atlas: AtlasRailClient;
  /** Checks one payment against the rules, and pays only if it is allowed. One at a time. */
  pay(payment: AgentPayment): Promise<PaymentResult>;
}

const DAY_SECONDS = 86_400;
const RECEIPT_KEY_LAMPORTS = 0.02 * LAMPORTS_PER_SOL;
/** Outlives the 10 minutes an owner has to sign an approval. */
const VOUCHER_SECONDS = 1800;

/** A 6-decimal play token on Devnet, minted to the owner. Worth nothing. */
export async function createTestDollars(connection: Connection, owner: Keypair, amount = 100_000_000n): Promise<string> {
  const mint = await createMint(connection, owner, owner.publicKey, null, 6);
  const account = await getOrCreateAssociatedTokenAccount(connection, owner, mint, owner.publicKey);
  await mintTo(connection, owner, mint, account.address, owner, amount);
  return mint.toBase58();
}

/**
 * Everything one agent needs before its first payment: the rules, signed by the owner, the approver and
 * the agent; the same rules on Solana; and a payment channel holding the deposit. Broadcasts to Devnet.
 * The agent's own key is created in the signer service and never enters this process.
 */
export async function setupAgent(options: SetupAgentOptions): Promise<Agent> {
  const { connection, services, owner, approver, receiptKey, limits } = options;
  if (limits.withoutAsking > limits.perPayment) throw new Error('limits.withoutAsking cannot be above limits.perPayment');

  const atlas = createAtlasRail({
    apiUrl: services.apiUrl,
    apiToken: services.apiToken,
    connection,
    wallet: {
      publicKey: owner.publicKey.toBase58(),
      async signTransaction(transaction) {
        transaction.partialSign(owner);
        return transaction;
      },
    },
    execution: 'autoExecute',
    gate: receiptKey,
    ...(options.expectedGenesis ? { expectedGenesis: options.expectedGenesis } : {}),
  });

  const mandateId = `mnd_${randomBytes(10).toString('hex').toUpperCase()}`;
  const agent = await signerAgent({ signerUrl: services.signerUrl, mandateId, token: services.signerToken });
  const notBefore = Math.floor(Date.now() / 1000) - 60;
  const expiresAt = notBefore + 60 + (options.validForSeconds ?? DAY_SECONDS);
  let mandate = createMandate({
    id: mandateId,
    issuer: { organizationId: 'org_local', name: options.name ?? 'Atlas Rail developer' },
    agent: { publicKey: agent.publicKey, label: options.label ?? 'My agent' },
    delegation: { requiredApprovals: 1 },
    scope: {
      allowedNetworks: [SOLANA_DEVNET_CAIP2],
      allowedAssets: [options.mint],
      allowedPayTo: [options.payTo],
      allowedResources: options.resources,
      limits: {
        mint: options.mint,
        maxPerPayment: limits.perPayment.toString(),
        maxPerWindow: limits.perDay.toString(),
        windowSeconds: DAY_SECONDS,
        maxTotal: limits.total.toString(),
      },
      priceLimits: [],
    },
    escalation: { thresholdBaseUnits: limits.withoutAsking.toString(), approverRoles: ['OWNER'], resources: [], approvalTtlSeconds: 600, ...(options.unusual ? { unusual: options.unusual } : {}) },
    notBefore,
    expiresAt,
  });
  mandate = await signMandate(mandate, { role: 'OWNER', signer: messageSigner(owner, 'owner') });
  mandate = await signMandate(mandate, { role: 'APPROVER', signer: messageSigner(approver, 'approver') });
  mandate = await signMandate(mandate, { role: 'AGENT', signer: agent });

  const created = await atlas.createMandate({
    owner,
    approver,
    agent,
    mandateHash: Uint8Array.from(Buffer.from(hashMandate(mandate), 'hex')),
    gateAuthority: receiptKey.publicKey.toBase58(),
    mint: options.mint,
    maxPerPayment: limits.perPayment,
    maxPerWindow: limits.perDay,
    windowSeconds: BigInt(DAY_SECONDS),
    maxTotal: limits.total,
    escalationThreshold: limits.withoutAsking,
    notBefore: BigInt(notBefore),
    expiresAt: BigInt(expiresAt),
    submit: true,
  });
  if (created.status !== 'confirmed') throw new Error('The rules were not confirmed on Solana');

  if ((await connection.getBalance(receiptKey.publicKey, 'confirmed')) < RECEIPT_KEY_LAMPORTS / 2) {
    const transfer = SystemProgram.transfer({ fromPubkey: owner.publicKey, toPubkey: receiptKey.publicKey, lamports: RECEIPT_KEY_LAMPORTS });
    await sendAndConfirmTransaction(connection, new Transaction().add(transfer), [owner], { commitment: 'confirmed' });
  }

  const opened = await atlas.openChannel({
    payee: options.payTo,
    mint: options.mint,
    agent: agent.publicKey,
    deposit: options.deposit,
    graceSeconds: options.graceSeconds ?? 900,
    submit: true,
  });
  if (opened.status === 'failed' || opened.status === 'unknown') throw new AtlasRailError(opened.error);
  if (opened.status !== 'confirmed') throw new Error('The payment channel was not opened');

  const { channel } = opened;
  const mandateAddress = created.mandatePda;
  // An approval covers one exact voucher, so asking again must repeat its total and expiry.
  const waiting = new Map<string, { payment: AgentPayment; request: PayRequest }>();
  let queue: Promise<unknown> = Promise.resolve();

  async function payNow(payment: AgentPayment): Promise<PaymentResult> {
    if (payment.amount <= 0n) throw new Error('amount must be positive');
    let request: PayRequest;
    if (payment.approvalId) {
      const asked = waiting.get(payment.approvalId);
      if (!asked) throw new Error('This approvalId was not issued to this agent');
      if (asked.payment.amount !== payment.amount || asked.payment.url !== payment.url) throw new Error('This approvalId is for a different amount or URL');
      request = { ...asked.request, approvalId: payment.approvalId };
    } else {
      const account = await connection.getAccountInfo(new PublicKey(channel), 'confirmed');
      if (!account) throw new Error('The payment channel is closed');
      request = {
        mandate,
        channel,
        recipient: options.payTo,
        mint: options.mint,
        amount: readCloseState(account.data).settled + payment.amount, // vouchers carry the running total
        resourceUrl: payment.url,
        network: SOLANA_DEVNET_CAIP2,
        expiresAt: Math.floor(Date.now() / 1000) + VOUCHER_SECONDS,
        mandateAddress,
      };
    }
    const result = await atlas.pay(request);
    if (result.status === 'denied' && result.approvalId) waiting.set(result.approvalId, { payment, request });
    if (result.status === 'paid' && payment.approvalId) waiting.delete(payment.approvalId);
    return result;
  }

  return {
    mandate,
    mandateAddress,
    channel,
    atlas,
    pay(payment) {
      const next = queue.catch(() => undefined).then(() => payNow(payment));
      queue = next;
      return next;
    },
  };
}
