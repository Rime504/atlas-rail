import { describe, expect, it } from 'vitest';
import { domainMessage, SIGNATURE_DOMAIN } from '@atlas-rail/mandate';
import { askChannelVoucher, isMandateLinkMessage, mandateIdOk } from './voucher-gate';

describe('voucher gate helpers', () => {
  it('accepts only a mandate id the signer will mint for', () => {
    expect(mandateIdOk('mnd_PLAYGROUNDTEST000001')).toBe(true);
    expect(mandateIdOk('not-a-mandate')).toBe(false);
  });

  it('lets the signer accept only a mandate-link message', () => {
    const link = domainMessage(SIGNATURE_DOMAIN.mandateLink, 'ab'.repeat(32));
    expect(isMandateLinkMessage(link)).toBe(true);
    expect(isMandateLinkMessage(domainMessage(SIGNATURE_DOMAIN.receipt, 'ab'.repeat(32)))).toBe(false);
    expect(isMandateLinkMessage(new TextEncoder().encode('hello'))).toBe(false);
  });

  it('fails closed when the voucher API is not configured', async () => {
    const previous = process.env.ATLAS_API_URL;
    delete process.env.ATLAS_API_URL;
    await expect(askChannelVoucher({ channelId: 'x' })).rejects.toThrow('ATLAS_API_URL is required');
    if (previous === undefined) delete process.env.ATLAS_API_URL;
    else process.env.ATLAS_API_URL = previous;
  });
});
