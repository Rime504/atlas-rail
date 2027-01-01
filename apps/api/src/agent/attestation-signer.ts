import { LocalMlDsa44Signer, MessageSigner, withPostQuantum } from '@atlas-rail/mandate';

/**
 * The key that signs decisions and receipts. With `ATLAS_INSTANCE_ML_DSA_SEED` set (64 hex
 * characters, a fresh random seed) they also get an ML-DSA-44 co-signature; unset, nothing changes.
 * A malformed seed throws, so a typo cannot silently turn the co-signature off.
 *
 * Only for signing evidence. Solana transactions keep using the Ed25519 signer directly.
 */
export function attestationSigner(instance: MessageSigner, seed = process.env.ATLAS_INSTANCE_ML_DSA_SEED): MessageSigner {
  return seed ? withPostQuantum(instance, LocalMlDsa44Signer.fromHexSeed(seed)) : instance;
}
