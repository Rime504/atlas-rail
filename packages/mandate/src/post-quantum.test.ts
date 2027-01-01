import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { SIGNATURE_DOMAIN } from './crypto';
import { SignedDecision, buildDecisionRecord, signDecision, verifyDecisionSignature } from './decision';
import { evaluateGate } from './gate';
import { LocalMlDsa44Signer, PostQuantumSignature, checkPostQuantum, verifyPostQuantum, withPostQuantum } from './post-quantum';
import { signedTestMandate, signers, testContext, testOffer } from './testing';

const pqKey = new LocalMlDsa44Signer(new Uint8Array(32).fill(7));
const attackerPqKey = new LocalMlDsa44Signer(new Uint8Array(32).fill(9));
const pinned = { trustedPostQuantumKeys: [pqKey.publicKey] };

async function decision(signer = withPostQuantum(signers.instance, pqKey), id = 'dec_1'): Promise<SignedDecision> {
  const mandate = await signedTestMandate();
  const offer = testOffer();
  const context = testContext();
  const result = evaluateGate(mandate, offer, context);
  return signDecision(buildDecisionRecord({ id, organizationId: 'org_test', mandate, offer, result, context, request: null }), signer);
}

function withCosignature(signed: SignedDecision, postQuantum: PostQuantumSignature | undefined): SignedDecision {
  const { postQuantum: _old, ...instance } = signed.instance;
  void _old;
  return { ...signed, instance: postQuantum ? { ...instance, postQuantum } : instance };
}

describe('post-quantum co-signatures on decisions', () => {
  it('leaves documents unchanged when no post-quantum key is configured', async () => {
    const plain = await decision(signers.instance);
    expect(Object.keys(plain.instance).sort()).toEqual(['publicKey', 'scheme', 'signature']);
    expect(verifyDecisionSignature(plain).ok).toBe(true);
  });

  it('adds a co-signature without changing the hash or the Ed25519 signature', async () => {
    const plain = await decision(signers.instance);
    const signed = await decision();
    expect(signed.decisionHash).toBe(plain.decisionHash);
    expect(signed.instance.signature).toBe(plain.instance.signature);
    expect(verifyDecisionSignature(signed).ok).toBe(true);
    expect(verifyDecisionSignature(signed, pinned).ok).toBe(true);
  });

  it('survives JSON storage', async () => {
    expect(verifyDecisionSignature(JSON.parse(JSON.stringify(await decision())), pinned).ok).toBe(true);
  });

  it('fails when a required co-signature is stripped', async () => {
    const stripped = withCosignature(await decision(), undefined);
    expect(verifyDecisionSignature(stripped).ok).toBe(true); // valid Ed25519, no pin: as before
    expect(verifyDecisionSignature(stripped, pinned)).toMatchObject({ ok: false, message: expect.stringContaining('has none') });
  });

  it('fails when an attacker co-signs with their own key', async () => {
    const swapped = await decision(withPostQuantum(signers.instance, attackerPqKey));
    expect(verifyDecisionSignature(swapped, pinned)).toMatchObject({ ok: false, message: expect.stringContaining('not by a pinned key') });
  });

  it('fails when the pinned key is named but did not sign', async () => {
    const swapped = await decision(withPostQuantum(signers.instance, attackerPqKey));
    const claimed = withCosignature(swapped, { ...swapped.instance.postQuantum!, publicKey: pqKey.publicKey });
    expect(verifyDecisionSignature(claimed, pinned).ok).toBe(false);
    expect(verifyDecisionSignature(claimed).ok).toBe(false);
  });

  it('fails when the co-signature is broken, even if nobody pinned a key', async () => {
    const signed = await decision();
    const cosignature = signed.instance.postQuantum!;
    const flipped = `${cosignature.signature[0] === 'A' ? 'B' : 'A'}${cosignature.signature.slice(1)}`;
    for (const broken of [
      { ...cosignature, signature: flipped },
      { ...cosignature, signature: '' },
      { ...cosignature, signature: 42 },
      { ...cosignature, scheme: 'ml-dsa-65' },
      {},
      null,
    ]) {
      expect(verifyDecisionSignature({ ...signed, instance: { ...signed.instance, postQuantum: broken as never } }).ok).toBe(false);
    }
  });

  it('cannot be moved to another document or another signer', async () => {
    const first = await decision();
    const second = await decision(withPostQuantum(signers.instance, pqKey), 'dec_2');
    expect(verifyDecisionSignature(withCosignature(second, first.instance.postQuantum)).ok).toBe(false);
    const otherSigner = await decision(signers.attacker);
    expect(verifyDecisionSignature(withCosignature(otherSigner, first.instance.postQuantum)).ok).toBe(false);
  });

  it('never replaces the Ed25519 signature', async () => {
    const signed = await decision();
    const forged = { ...signed, instance: { ...signed.instance, signature: (await decision(signers.attacker)).instance.signature } };
    expect(verifyDecisionSignature(forged, pinned).ok).toBe(false);
  });

  it('treats an empty pin list as a failure, not as "no pin"', async () => {
    expect(verifyDecisionSignature(await decision(), { trustedPostQuantumKeys: [] }).ok).toBe(false);
  });
});

describe('post-quantum primitives', () => {
  const vector = JSON.parse(readFileSync(join(__dirname, '../../../spec/test-vectors/post-quantum-v0.1.json'), 'utf8'));

  it('verifies a co-signature made by an independent ML-DSA implementation', () => {
    expect(LocalMlDsa44Signer.fromHexSeed(vector.seedHex).publicKey).toBe(vector.cosignature.publicKey);
    expect(verifyPostQuantum(vector.cosignature, vector.subject)).toBe(true);
  });

  it('binds every part of the subject', () => {
    const changes = { domain: SIGNATURE_DOMAIN.decision, hash: '33'.repeat(32), signerPublicKey: signers.attacker.publicKey, documentHash: '33'.repeat(32) };
    for (const [field, value] of Object.entries(changes)) {
      expect(verifyPostQuantum(vector.cosignature, { ...vector.subject, [field]: value })).toBe(false);
    }
  });

  it('checks nothing when there is no co-signature and no pin', () => {
    expect(checkPostQuantum(undefined, () => vector.subject, undefined)).toBeNull();
  });
});
