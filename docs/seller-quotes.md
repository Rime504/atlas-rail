# Seller-signed offers

An approval in Atlas Rail already covers one exact offer: amount, token, recipient and resource. With a seller quote, the seller signs that same offer, using the wallet that gets paid.

- The buyer can show that the price came from the seller.
- The seller can show which price it offered, and when.

It is optional, because most x402 sellers do not sign offers yet. No quote changes nothing. A quote that is wrong is always refused.

## Seller

```ts
import { offerFromRequirements, signSellerQuote } from '@atlas-rail/mandate';

const offer = offerFromRequirements(requirements, resourceUrl);
const now = Math.floor(Date.now() / 1000);
requirements.extra = {
  ...requirements.extra,
  atlasQuote: await signSellerQuote(offer, { issuedAt: now, expiresAt: now + 120 }, payToWallet),
};
```

Sign after `feePayer` and `memo` are set, because the offer includes them. The quote itself is not part of the offer.

## Buyer

Read the quote and pass it in the gate request:

```ts
import { sellerQuoteFromRequirements, signGateRequest } from '@atlas-rail/mandate';

const sellerQuote = sellerQuoteFromRequirements(requirements);
const request = await signGateRequest({ ...body, ...(sellerQuote ? { sellerQuote } : {}) }, agent);
```

The gate checks that the quote is signed by `offer.payTo`, is for this exact offer, and has not expired. If any of these fails, it refuses the request and reserves no budget. A valid quote is stored in the signed decision, so it ends up in the receipt, and `atlas verify` checks it again.

## Limits

- The `payTo` address must be a wallet that can sign. A program address cannot sign a quote.
- The channel-voucher and pay.sh paths do not read seller quotes yet.
- A quote proves what the seller offered. It does not prove the seller delivered.

The exact format is in [the spec, §5.3](../spec/agent-mandate-v0.1.md).
