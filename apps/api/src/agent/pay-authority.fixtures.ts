import { NOW, TEST_MINT, TEST_ORIGIN, signedTestMandate, signers } from '@atlas-rail/mandate/testing';
import { InMemoryOwnerApprovalStore, InMemoryPayOperationStore, InMemoryVoucherSpendStore } from '@atlas-rail/database';
import { InMemoryDecisionReceiptStore } from '@atlas-rail/receipt';
import { OwnerApprovals } from './owner-approvals';
import { DEVNET_CAIP2, PayAuthority } from './pay-authority';

const OWNER_CHAT = '777';

/** A pay.sh authority on in-memory stores, with a clock the test moves. */
export async function setup(options: { telegram?: boolean; readMandate?: () => Promise<{ revoked: boolean; revokedAt: number } | null> } = {}) {
  let now = NOW;
  let n = 0;
  const mandate = await signedTestMandate();
  const receipts = new InMemoryDecisionReceiptStore();
  const spends = new InMemoryVoucherSpendStore();
  const approvals = new OwnerApprovals({
    store: new InMemoryOwnerApprovalStore(),
    telegram: options.telegram ? { token: 't', ownerChatId: OWNER_CHAT } : null,
    clock: () => now,
    newId: (p) => `${p}_${++n}`,
    fetch: async (input) => new Response(JSON.stringify({ ok: true, result: String(input).endsWith('sendMessage') ? { message_id: 1 } : true })),
  });
  const authority = new PayAuthority({
    callers: async (id) => (id === 'research-agent' ? { mandate } : null),
    instance: signers.instance,
    spends,
    operations: new InMemoryPayOperationStore(),
    saveReceipt: (receipt) => receipts.insert(receipt),
    approvals,
    readMandate: options.readMandate ?? (async () => ({ revoked: false, revokedAt: 0 })),
    clock: () => now,
    newId: (p) => `${p}_${++n}`,
  });
  return { authority, receipts, approvals, spends, mandate, advance: (s: number) => (now += s) };
}

/** pay's SpendRequest for a 0.01 payment to the merchant, with any field overridden. */
export function spend(overrides: Record<string, unknown> = {}, offer: Record<string, unknown> = {}) {
  const amount = (overrides.amount_atomic as string) ?? '10000';
  const recipient = (overrides.recipient as string) ?? signers.merchant.publicKey;
  return {
    operation_id: 'op-1',
    attempt_id: 'attempt-1',
    caller_id: 'research-agent',
    request: { method: 'GET', url: `${TEST_ORIGIN}/research/summary`, headers: [['accept', 'application/json']], body: null },
    amount_atomic: amount,
    asset: TEST_MINT,
    network: DEVNET_CAIP2,
    execution_network: 'devnet',
    recipient,
    accepted: { scheme: 'exact', network: DEVNET_CAIP2, amount, asset: TEST_MINT, payTo: recipient, maxTimeoutSeconds: 60, extra: { decimals: 6 }, ...offer },
    ...overrides,
  };
}
