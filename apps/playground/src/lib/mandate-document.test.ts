import { describe, expect, it } from 'vitest';
import { Keypair } from '@solana/web3.js';
import { hashMandate } from '@atlas-rail/mandate';
import { buildMandateFromForm, mandateHashFromForm, resourceUrlForVoucher } from './mandate-document';
import type { MandateFormInput } from './mandate-create';

function form(overrides: Partial<MandateFormInput> = {}): MandateFormInput {
  const now = 1_700_000_000;
  return {
    label: 'Playground agent',
    agentPublicKey: Keypair.generate().publicKey.toBase58(),
    approverPublicKey: Keypair.generate().publicKey.toBase58(),
    gateAuthority: Keypair.generate().publicKey.toBase58(),
    mint: Keypair.generate().publicKey.toBase58(),
    maxPerPayment: '1000',
    maxPerWindow: '5000',
    windowSeconds: '86400',
    maxTotal: '10000',
    escalationThreshold: '1000',
    notBefore: String(now),
    expiresAt: String(now + 3600),
    allowedRecipients: Keypair.generate().publicKey.toBase58(),
    allowedResources: 'http://localhost:4402/research/*',
    mandateHashHex: '',
    ...overrides,
  };
}

describe('buildMandateFromForm', () => {
  it('hashes the off-chain body that the PDA seed uses', () => {
    const mandateId = 'mnd_PLAYGROUNDTEST000001';
    const nonce = '00112233445566778899aabbccddeeff';
    const input = { form: form(), mandateId, nonce };
    const mandate = buildMandateFromForm(input);
    expect(mandate.id).toBe(mandateId);
    expect(mandate.scope.allowedPayTo).toHaveLength(1);
    expect(mandate.scope.allowedResources).toEqual(['http://localhost:4402/research/*']);
    expect(mandateHashFromForm(input)).toBe(hashMandate(mandate));
    expect(mandateHashFromForm(input)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('turns a prefix resource pattern into a URL the gate can score', () => {
    expect(resourceUrlForVoucher(['http://localhost:4402/research/*'])).toBe('http://localhost:4402/research/pay');
    expect(resourceUrlForVoucher(['http://localhost:4402/research/summary'])).toBe('http://localhost:4402/research/summary');
  });
});
