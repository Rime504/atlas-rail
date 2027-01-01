import { z } from 'zod';
import { MessageSigner, SIGNATURE_DOMAIN, SIGNATURE_SCHEME, hashCanonical, signDomainHash, verifyDomainHash } from './crypto';
import { JsonValue } from './jcs';
import { X402Offer, X402PaymentRequirementsLike, hashOffer } from './offer';
import { addressSchema, epochSecondsSchema, signatureSchema } from './schema';

/**
 * A seller-signed offer. The wallet that receives the money (`offer.payTo`) signs the hash of the
 * exact offer the gate scores: amount, token, recipient and resource. The buyer can then show the
 * price came from the seller, and the seller can show which price it offered.
 *
 * Optional, because most sellers do not sign yet. A quote that is present and wrong is refused.
 */
export const SELLER_QUOTE_TYPE = 'atlasrail.seller-quote' as const;

/** Where a seller puts the quote in its 402 response: `requirements.extra.atlasQuote`. */
export const SELLER_QUOTE_EXTRA_KEY = 'atlasQuote' as const;

export const sellerQuoteSchema = z
  .object({
    type: z.literal(SELLER_QUOTE_TYPE),
    version: z.literal('0.1'),
    offerHash: z.string().regex(/^[0-9a-f]{64}$/),
    issuedAt: epochSecondsSchema,
    expiresAt: epochSecondsSchema,
    seller: z
      .object({ publicKey: addressSchema, signature: signatureSchema, scheme: z.literal(SIGNATURE_SCHEME) })
      .strict(),
  })
  .strict();

export type SellerQuote = z.infer<typeof sellerQuoteSchema>;

export function hashSellerQuote(quote: Omit<SellerQuote, 'seller'>): string {
  const { type, version, offerHash, issuedAt, expiresAt } = quote;
  return hashCanonical({ type, version, offerHash, issuedAt, expiresAt } as unknown as JsonValue);
}

/** Seller side: signs one offer with the wallet it is paid to. */
export async function signSellerQuote(
  offer: X402Offer,
  validity: { issuedAt: number; expiresAt: number },
  seller: MessageSigner,
): Promise<SellerQuote> {
  if (seller.publicKey !== offer.payTo) throw new Error('A quote must be signed by the wallet the offer pays');
  if (validity.expiresAt <= validity.issuedAt) throw new Error('A quote must expire after it is issued');
  const body = {
    type: SELLER_QUOTE_TYPE,
    version: '0.1' as const,
    offerHash: hashOffer(offer),
    issuedAt: validity.issuedAt,
    expiresAt: validity.expiresAt,
  };
  const signature = await signDomainHash(seller, SIGNATURE_DOMAIN.sellerQuote, hashSellerQuote(body));
  return { ...body, seller: { publicKey: seller.publicKey, signature, scheme: SIGNATURE_SCHEME } };
}

export type SellerQuoteCheck = { ok: true } | { ok: false; reason: string };

/** Buyer or verifier side. `now` is when the offer was accepted. Never throws. */
export function verifySellerQuote(
  input: unknown,
  offer: X402Offer,
  now: number,
  /** How far ahead of ours the seller's clock may run. */
  skewSeconds = 60,
): SellerQuoteCheck {
  const parsed = sellerQuoteSchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: 'seller quote is malformed' };
  const quote = parsed.data;
  if (quote.seller.publicKey !== offer.payTo) return { ok: false, reason: 'seller quote is not signed by the wallet being paid' };
  if (quote.offerHash !== hashOffer(offer)) return { ok: false, reason: 'seller quote is for a different offer' };
  if (quote.expiresAt <= quote.issuedAt) return { ok: false, reason: 'seller quote has no validity window' };
  if (quote.issuedAt > now + skewSeconds) return { ok: false, reason: 'seller quote is dated in the future' };
  if (now >= quote.expiresAt) return { ok: false, reason: 'seller quote has expired' };
  if (!verifyDomainHash(quote.seller.publicKey, SIGNATURE_DOMAIN.sellerQuote, hashSellerQuote(quote), quote.seller.signature)) {
    return { ok: false, reason: 'seller quote signature does not verify' };
  }
  return { ok: true };
}

/**
 * Reads the quote a seller attached to its payment requirements, unverified. `null` when there is
 * none. Pass whatever is there to the gate, which refuses a bad one.
 */
export function sellerQuoteFromRequirements(requirements: X402PaymentRequirementsLike): SellerQuote | null {
  return (requirements.extra?.[SELLER_QUOTE_EXTRA_KEY] ?? null) as SellerQuote | null;
}
