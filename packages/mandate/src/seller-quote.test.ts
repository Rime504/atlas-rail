import { describe, expect, it } from 'vitest';
import { signDomainHash } from './crypto';
import { offerFromRequirements } from './offer';
import { hashSellerQuote, sellerQuoteFromRequirements, signSellerQuote, verifySellerQuote } from './seller-quote';
import { NOW, signers, testOffer } from './testing';

const offer = testOffer();
const validity = { issuedAt: NOW - 10, expiresAt: NOW + 60 };

describe('seller-signed offers', () => {
  it('accepts a quote signed by the wallet being paid', async () => {
    expect(verifySellerQuote(await signSellerQuote(offer, validity, signers.merchant), offer, NOW)).toEqual({ ok: true });
  });

  it('refuses to sign with a wallet the offer does not pay', async () => {
    await expect(signSellerQuote(offer, validity, signers.attacker)).rejects.toThrow('the wallet the offer pays');
  });

  it('refuses a changed amount, recipient or resource', async () => {
    const quote = await signSellerQuote(offer, validity, signers.merchant);
    for (const change of [{ amount: '10001' }, { payTo: signers.attacker.publicKey }, { resourceUrl: 'http://localhost:4402/research/other' }]) {
      expect(verifySellerQuote(quote, testOffer(change), NOW).ok).toBe(false);
    }
  });

  it('refuses an expired quote, exactly at its expiry, and one from the future', async () => {
    const quote = await signSellerQuote(offer, validity, signers.merchant);
    expect(verifySellerQuote(quote, offer, NOW + 59).ok).toBe(true);
    expect(verifySellerQuote(quote, offer, NOW + 60)).toMatchObject({ ok: false, reason: 'seller quote has expired' });
    expect(verifySellerQuote(quote, offer, NOW - 71)).toMatchObject({ ok: false, reason: 'seller quote is dated in the future' });
  });

  it('refuses an extended expiry, a swapped key and extra fields', async () => {
    const quote = await signSellerQuote(offer, validity, signers.merchant);
    expect(verifySellerQuote({ ...quote, expiresAt: NOW + 9999 }, offer, NOW).ok).toBe(false);
    expect(verifySellerQuote({ ...quote, seller: { ...quote.seller, publicKey: signers.attacker.publicKey } }, offer, NOW).ok).toBe(false);
    expect(verifySellerQuote({ ...quote, discount: '1' }, offer, NOW).ok).toBe(false);
    for (const junk of [null, 'quote', {}, []]) expect(verifySellerQuote(junk, offer, NOW).ok).toBe(false);
  });

  it('refuses a signature made for another purpose', async () => {
    const quote = await signSellerQuote(offer, validity, signers.merchant);
    const signature = await signDomainHash(signers.merchant, 'atlasrail/v0.1/agent-request', hashSellerQuote(quote));
    expect(verifySellerQuote({ ...quote, seller: { ...quote.seller, signature } }, offer, NOW).ok).toBe(false);
  });

  it('travels in the payment requirements without changing the offer hash', async () => {
    const quote = await signSellerQuote(offer, validity, signers.merchant);
    const requirements = { scheme: 'exact', network: offer.network, amount: offer.amount, asset: offer.asset, payTo: offer.payTo, extra: { feePayer: offer.feePayer, atlasQuote: quote } };
    expect(verifySellerQuote(sellerQuoteFromRequirements(requirements), offerFromRequirements(requirements, offer.resourceUrl), NOW).ok).toBe(true);
    expect(sellerQuoteFromRequirements({ ...requirements, extra: null })).toBeNull();
  });
});
