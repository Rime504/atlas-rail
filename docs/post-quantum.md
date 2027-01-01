# Post-quantum receipts

Atlas Rail signs every decision and receipt with Ed25519, the signature Solana uses. A large enough quantum computer could forge Ed25519. Nobody has one today, but a receipt is evidence people may check years from now.

So a decision or receipt can carry a second signature, **ML-DSA-44** (FIPS 204, the NIST post-quantum standard), next to the Ed25519 one. It is off by default.

## Turn it on

Generate a fresh 32-byte seed, keep it secret, and set it on the API:

```bash
export ATLAS_INSTANCE_ML_DSA_SEED=$(openssl rand -hex 32)
```

Do not derive it from the Ed25519 key. Losing the seed means you cannot co-sign with that key again; old receipts still verify with its public key.

`GET /v1/agent/instance` then also returns `postQuantum.publicKey`. Publish that key where your users can find it, because they need to pin it.

In code, wrap the instance signer:

```ts
import { LocalMlDsa44Signer, withPostQuantum } from '@atlas-rail/mandate';

const instance = withPostQuantum(ed25519Signer, LocalMlDsa44Signer.fromHexSeed(seed));
```

`LocalMlDsa44Signer` keeps the key in memory. For production, implement `PostQuantumSigner` on top of an HSM or KMS.

## Verify it

```bash
node apps/cli/dist/main.js verify receipt.json --trusted-key <instance key> --trusted-pq-key <file with the ML-DSA key>
```

In code, pass `trustedPostQuantumKeys` to `verifyReceipt`, `verifyDecisionReceipt`, `provePayment` or `verifyDecisionSignature`.

| Receipt | No ML-DSA key pinned | ML-DSA key pinned |
|---|---|---|
| No co-signature | Same result as before | FAIL |
| Valid, by the pinned key | PASS | PASS |
| Valid, by another key | PASS, and the message says to pin | FAIL |
| Broken | FAIL | FAIL |

**The protection comes from pinning the key.** Someone who can forge Ed25519 can also delete the co-signature or add one with their own key. Only a verifier that pins the ML-DSA key notices.

## What it does not cover

- **Solana.** Transactions, anchors and wallets still use Ed25519.
- **The people signing a mandate.** Owner, approver and agent signatures stay Ed25519 until wallets support post-quantum keys. A co-signed receipt does fix which signatures the instance saw, so they cannot be swapped afterwards.
- **Gate authorisations.** They expire within minutes, so they are not long-term evidence.
- **Old receipts.** A receipt issued before the key was set has no co-signature.

A co-signature adds about 5 KB to a document. The ML-DSA code is [`@noble/post-quantum`](https://github.com/paulmillr/noble-post-quantum) 0.4.1, which has not been independently audited. This repository checks it against a signature made by a different implementation. Atlas Rail itself is devnet only and not audited.

The exact format is in [the spec, §5.2](../spec/agent-mandate-v0.1.md).
