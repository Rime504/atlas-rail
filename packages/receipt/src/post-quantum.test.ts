import { describe, expect, it } from 'vitest';
import {
  LocalMlDsa44Signer,
  MessageSigner,
  SellerQuote,
  buildDecisionRecord,
  evaluateGate,
  signDecision,
  signSellerQuote,
  withPostQuantum,
} from '@atlas-rail/mandate';
import { NOW, signedTestMandate, signers, testContext, testOffer } from '@atlas-rail/mandate/testing';
import { buildDecisionReceipt, verifyDecisionReceipt } from './decision-receipt';
import { proveBlockedAttempt } from './proof';
import { BoundReceipt, ReceiptVerification, buildReceipt, verifyReceipt } from './receipt';

const pqKey = new LocalMlDsa44Signer(new Uint8Array(32).fill(7));
const attackerPqKey = new LocalMlDsa44Signer(new Uint8Array(32).fill(9));
const instance = withPostQuantum(signers.instance, pqKey);
const trusted = { trustedInstanceKeys: [signers.instance.publicKey] };
const pinned = { ...trusted, trustedPostQuantumKeys: [pqKey.publicKey] };

async function decide(signer: MessageSigner, sellerQuote?: SellerQuote, offer = testOffer()) {
  const mandate = await signedTestMandate();
  const context = testContext();
  const result = evaluateGate(mandate, offer, context);
  const record = buildDecisionRecord({ id: 'dec_1', organizationId: 'org_test', mandate, offer, result, context, request: null, sellerQuote });
  return { mandate, decision: await signDecision(record, signer) };
}

async function receiptBy(signer: MessageSigner, sellerQuote?: SellerQuote): Promise<BoundReceipt> {
  return buildReceipt(
    {
      id: 'rcp_1',
      ...(await decide(signer, sellerQuote)),
      settlement: { txSignature: 'S'.repeat(88), network: 'solana-devnet', payer: signers.agent.publicKey, settledAt: NOW, slot: 1 },
      response: { status: 200, bodySha256: 'ab'.repeat(32), contentType: 'application/json' },
      issuedAt: NOW,
    },
    signer,
  );
}

const status = (result: ReceiptVerification, id: string) => result.checks.find((c) => c.id === id)?.status;

describe('post-quantum co-signed receipts', () => {
  it('adds no check to a receipt without a co-signature', async () => {
    const result = await verifyReceipt(await receiptBy(signers.instance), trusted);
    expect(result.pass).toBe(true);
    expect(status(result, 'POST_QUANTUM_SIGNATURE')).toBeUndefined();
  });

  it('keeps the receipt hash and passes with and without a pinned key, after JSON storage', async () => {
    const receipt = JSON.parse(JSON.stringify(await receiptBy(instance))) as BoundReceipt;
    expect(receipt.receiptHash).toBe((await receiptBy(signers.instance)).receiptHash);
    for (const options of [trusted, pinned]) {
      const result = await verifyReceipt(receipt, options);
      expect(result.checks.filter((c) => c.status === 'FAIL')).toEqual([]);
      expect(status(result, 'POST_QUANTUM_SIGNATURE')).toBe('PASS');
    }
  });

  it('fails with a pinned key when the co-signature is missing or by another key', async () => {
    for (const signer of [signers.instance, withPostQuantum(signers.instance, attackerPqKey)]) {
      const result = await verifyReceipt(await receiptBy(signer), pinned);
      expect(result.pass).toBe(false);
      expect(status(result, 'POST_QUANTUM_SIGNATURE')).toBe('FAIL');
    }
  });

  it('covers what the receipt hash leaves out, and not the anchor added later', async () => {
    const receipt = await receiptBy(instance);
    const chain = receipt.mandate.delegationChain;
    const tampered: BoundReceipt[] = [
      { ...receipt, id: 'rcp_other' },
      { ...receipt, settlement: { ...receipt.settlement, payer: signers.attacker.publicKey } },
      { ...receipt, mandate: { ...receipt.mandate, delegationChain: [{ ...chain[0], publicKey: signers.attacker.publicKey }, ...chain.slice(1)] } },
    ];
    for (const changed of tampered) {
      expect(status(await verifyReceipt(changed, trusted), 'POST_QUANTUM_SIGNATURE')).toBe('FAIL');
    }
    const anchored = { ...receipt, anchor: { batchId: 'b' } as never };
    expect(status(await verifyReceipt(anchored, pinned).catch(() => ({ pass: false, checks: [] })), 'POST_QUANTUM_SIGNATURE')).toBe('PASS');
  });

  it('covers pay.sh decision receipts', async () => {
    const answer = { decision: 'allow' as const, reason: 'ok', operation_id: 'o', attempt_id: 'a', caller_id: 'c', request_sha256: '0'.repeat(64), offer_hash: '0'.repeat(64) };
    const build = async (signer: MessageSigner) => buildDecisionReceipt({ id: 'drc_1', ...(await decide(signer)), answer, issuedAt: NOW }, signer);
    expect((await verifyDecisionReceipt(await build(instance), pinned)).pass).toBe(true);
    expect((await verifyDecisionReceipt(await build(signers.instance), trusted)).pass).toBe(true);
    expect((await verifyDecisionReceipt(await build(signers.instance), pinned)).pass).toBe(false);
    expect((await verifyDecisionReceipt({ ...(await build(instance)), id: 'drc_2' }, trusted)).pass).toBe(false);
  });

  it('covers blocked attempts', async () => {
    const offer = testOffer({ payTo: signers.attacker.publicKey });
    const keys = [signers.instance.publicKey];
    expect(proveBlockedAttempt(await decide(instance, undefined, offer), keys, [pqKey.publicKey]).verdict).toBe('BLOCKED');
    expect(proveBlockedAttempt(await decide(signers.instance, undefined, offer), keys, [pqKey.publicKey]).verdict).toBe('INVALID');
  });
});

describe('seller quotes on receipts', () => {
  const validity = { issuedAt: NOW - 10, expiresAt: NOW + 60 };

  it('re-checks the quote inside the signed decision', async () => {
    const quote = await signSellerQuote(testOffer(), validity, signers.merchant);
    const result = await verifyReceipt(await receiptBy(signers.instance, quote), trusted);
    expect(result.pass).toBe(true);
    expect(status(result, 'SELLER_QUOTE')).toBe('PASS');
  });

  it('fails a receipt whose quote is for another price', async () => {
    const quote = await signSellerQuote(testOffer({ amount: '9999' }), validity, signers.merchant);
    const result = await verifyReceipt(await receiptBy(signers.instance, quote), trusted);
    expect(result.pass).toBe(false);
    expect(status(result, 'SELLER_QUOTE')).toBe('FAIL');
  });

  it('detects a quote removed after the decision was signed', async () => {
    const receipt = await receiptBy(signers.instance, await signSellerQuote(testOffer(), validity, signers.merchant));
    const { sellerQuote: _quote, ...record } = receipt.decision.record;
    void _quote;
    const result = await verifyReceipt({ ...receipt, decision: { ...receipt.decision, record } }, trusted);
    expect(status(result, 'DECISION_SIGNATURE')).toBe('FAIL');
  });
});
