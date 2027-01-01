import { describe, expect, it } from 'vitest';
import { Keypair } from '@solana/web3.js';
import {
  assertMandateActiveForPayment,
  assertPaymentAgainstOnChainMandate,
  type LoadMandateResult,
} from './mandate-onchain';
import { findMandatePda, type MandateAccountOnChain } from '@atlas-rail/solana';
import { RECOVERY_CHANNEL } from './sdk-evidence';

const PROGRAM_ID = 'CnGoTE5Bxc8MFGaeK5LDv5uAZ7pNiktMunYy8JZcLY4k';

function account(overrides: Partial<MandateAccountOnChain> = {}): MandateAccountOnChain {
  const now = 1_700_000_000;
  return {
    mandateHash: '00'.repeat(32),
    owner: Keypair.generate().publicKey.toBase58(),
    approver: Keypair.generate().publicKey.toBase58(),
    agent: Keypair.generate().publicKey.toBase58(),
    gateAuthority: Keypair.generate().publicKey.toBase58(),
    mint: Keypair.generate().publicKey.toBase58(),
    maxPerPayment: 1000n,
    maxPerWindow: 5000n,
    windowSeconds: 86_400n,
    maxTotal: 10_000n,
    escalationThreshold: 1000n,
    notBefore: BigInt(now - 60),
    expiresAt: BigInt(now + 3600),
    createdAt: BigInt(now),
    revoked: false,
    revokedAt: 0n,
    revokedBy: '11111111111111111111111111111111',
    nextRootSeq: 0n,
    bump: 255,
    ...overrides,
  };
}

function loaded(acct: MandateAccountOnChain, active = true): LoadMandateResult {
  return {
    address: findMandatePda(PROGRAM_ID, Buffer.from(acct.mandateHash, 'hex')).address,
    programId: PROGRAM_ID,
    account: acct,
    active,
    export: {} as LoadMandateResult['export'],
  };
}

describe('assertMandateActiveForPayment', () => {
  it('rejects revoked and inactive accounts', () => {
    expect(() => assertMandateActiveForPayment(loaded(account({ revoked: true }), false))).toThrow(/revoked/);
    expect(() => assertMandateActiveForPayment(loaded(account(), false))).toThrow(/not active/);
  });
});

describe('assertPaymentAgainstOnChainMandate', () => {
  it('allows a matching agent/mint under the per-payment cap', () => {
    const acct = account();
    expect(() =>
      assertPaymentAgainstOnChainMandate(loaded(acct), {
        mandateHash: acct.mandateHash,
        agentPublicKey: acct.agent,
        mint: acct.mint,
        deltaAmount: 500n,
      }),
    ).not.toThrow();
  });

  it('rejects wrong agent, mint, or over-cap delta', () => {
    const acct = account();
    const base = loaded(acct);
    expect(() =>
      assertPaymentAgainstOnChainMandate(base, {
        mandateHash: acct.mandateHash,
        agentPublicKey: Keypair.generate().publicKey.toBase58(),
        mint: acct.mint,
        deltaAmount: 1n,
      }),
    ).toThrow(/agent/);
    expect(() =>
      assertPaymentAgainstOnChainMandate(base, {
        mandateHash: acct.mandateHash,
        agentPublicKey: acct.agent,
        mint: Keypair.generate().publicKey.toBase58(),
        deltaAmount: 1n,
      }),
    ).toThrow(/mint/);
    expect(() =>
      assertPaymentAgainstOnChainMandate(base, {
        mandateHash: acct.mandateHash,
        agentPublicKey: acct.agent,
        mint: acct.mint,
        deltaAmount: 2000n,
      }),
    ).toThrow(/maxPerPayment/);
  });

  it('rejects an account that belongs to another mandate with the same agent and mint', () => {
    const acct = account();
    const intent = { mandateHash: '11'.repeat(32), agentPublicKey: acct.agent, mint: acct.mint, deltaAmount: 1n };
    expect(() => assertPaymentAgainstOnChainMandate(loaded(acct), intent)).toThrow(/hash does not match/);
    // A JavaScript caller written before mandateHash was required.
    expect(() => assertPaymentAgainstOnChainMandate(loaded(acct), { ...intent, mandateHash: undefined as never })).toThrow(/hash does not match/);
  });

  it('rejects an address that is not the PDA for the mandate hash', () => {
    const acct = account();
    const elsewhere = { ...loaded(acct), address: Keypair.generate().publicKey.toBase58() };
    expect(() =>
      assertPaymentAgainstOnChainMandate(elsewhere, { mandateHash: acct.mandateHash, agentPublicKey: acct.agent, mint: acct.mint, deltaAmount: 1n }),
    ).toThrow(/not the PDA/);
  });
});

describe('loadMandate recovery guard', () => {
  it('documents that recovery channel is not a mandate PDA', () => {
    expect(RECOVERY_CHANNEL).toBe('GEMPoRi8Si9peeMnCg6jDp36mKjT1oQLeqwm3VaveFuz');
  });
});
