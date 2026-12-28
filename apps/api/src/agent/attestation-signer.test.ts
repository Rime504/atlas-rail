import { describe, expect, it } from 'vitest';
import { signers } from '@atlas-rail/mandate/testing';
import { attestationSigner } from './attestation-signer';

describe('attestationSigner', () => {
  it('changes nothing when no seed is set', () => {
    expect(attestationSigner(signers.instance, undefined)).toBe(signers.instance);
    expect(attestationSigner(signers.instance, '')).toBe(signers.instance);
  });

  it('adds the post-quantum key and keeps the Solana key', () => {
    const signer = attestationSigner(signers.instance, '07'.repeat(32));
    expect(signer.publicKey).toBe(signers.instance.publicKey);
    expect(signer.postQuantum?.publicKey).toHaveLength(1752);
  });

  it('refuses a malformed seed without repeating it', () => {
    expect(() => attestationSigner(signers.instance, 'not-a-seed')).toThrow('must be 64 hex characters');
    expect(() => attestationSigner(signers.instance, 'not-a-seed')).not.toThrow(/not-a-seed/);
  });
});
