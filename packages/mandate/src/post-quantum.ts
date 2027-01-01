import { ml_dsa44 } from '@noble/post-quantum/ml-dsa';
import { base64 } from '@scure/base';
import { utf8ToBytes } from '@noble/hashes/utils';
import { MessageSigner, PostQuantumSigner, SignatureDomain, isSha256Hex } from './crypto';

/**
 * Post-quantum co-signatures.
 *
 * Decisions and receipts are kept for years as evidence, so they can carry a second signature that
 * still holds once a quantum computer can forge Ed25519: ML-DSA-44 (FIPS 204), next to the Ed25519
 * one and never instead of it. It is optional. A document without it verifies exactly as before,
 * and a verifier that predates it ignores the extra field.
 *
 * The co-signature sits outside the document hash, so on its own it cannot prove it was ever there.
 * What makes removing or replacing it fail is the verifier pinning the ML-DSA key
 * (`trustedPostQuantumKeys`): someone who can forge Ed25519 can drop the field or attach a key of
 * their own, but cannot sign with the pinned key.
 */

/** The library's own type leaves out the FIPS 204 context argument that both calls take. */
const mlDsa = ml_dsa44 as unknown as {
  keygen(seed: Uint8Array): { publicKey: Uint8Array; secretKey: Uint8Array };
  sign(secretKey: Uint8Array, message: Uint8Array, context: Uint8Array): Uint8Array;
  verify(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array, context: Uint8Array): boolean;
};

export const POST_QUANTUM_SCHEME = 'ml-dsa-44' as const;
export type PostQuantumScheme = typeof POST_QUANTUM_SCHEME;

/** FIPS 204 context string: separates these signatures from any other use of the same ML-DSA key. */
const CONTEXT = utf8ToBytes('atlasrail/v0.1/post-quantum');
const PUBLIC_KEY_BYTES = 1312;
const SIGNATURE_BYTES = 2420;

export interface PostQuantumSignature {
  scheme: PostQuantumScheme;
  /** Base64 ML-DSA-44 public key (1,312 bytes). */
  publicKey: string;
  /** Base64 ML-DSA-44 signature (2,420 bytes). */
  signature: string;
}

/** What one co-signature covers. */
export interface PostQuantumSubject {
  domain: SignatureDomain;
  /** The hash the Ed25519 key signed. */
  hash: string;
  /** The Ed25519 key it accompanies, so it cannot be moved next to another signer. */
  signerPublicKey: string;
  /** Hash of everything in the document except its own `instance` and later `anchor`. */
  documentHash: string;
}

/** The exact bytes a co-signature covers: four lines, UTF-8, no trailing newline. */
export function postQuantumMessage(subject: PostQuantumSubject): Uint8Array {
  if (!isSha256Hex(subject.hash) || !isSha256Hex(subject.documentHash)) {
    throw new Error('postQuantumMessage expects lowercase hex SHA-256 digests');
  }
  return utf8ToBytes([subject.domain, subject.hash, subject.signerPublicKey, subject.documentHash].join('\n'));
}

/** Co-signs when `signer` carries a post-quantum key; returns undefined when it does not. */
export async function signPostQuantum(
  signer: MessageSigner,
  subject: Omit<PostQuantumSubject, 'signerPublicKey'>,
): Promise<PostQuantumSignature | undefined> {
  const pq = signer.postQuantum;
  if (!pq) return undefined;
  const signature = await pq.signMessage(postQuantumMessage({ ...subject, signerPublicKey: signer.publicKey }), CONTEXT);
  if (signature.length !== SIGNATURE_BYTES) throw new Error('Signer returned a malformed ML-DSA-44 signature');
  return { scheme: POST_QUANTUM_SCHEME, publicKey: pq.publicKey, signature: base64.encode(signature) };
}

/** Checks one co-signature against the key it names. Never throws: malformed input is "not valid". */
export function verifyPostQuantum(cosignature: PostQuantumSignature, subject: PostQuantumSubject): boolean {
  try {
    if (cosignature.scheme !== POST_QUANTUM_SCHEME) return false;
    const publicKey = base64.decode(cosignature.publicKey);
    const signature = base64.decode(cosignature.signature);
    if (publicKey.length !== PUBLIC_KEY_BYTES || signature.length !== SIGNATURE_BYTES) return false;
    return mlDsa.verify(publicKey, postQuantumMessage(subject), signature, CONTEXT);
  } catch {
    return false;
  }
}

export interface PostQuantumCheck {
  ok: boolean;
  message: string;
}

/**
 * The verifier's rule, shared by decisions and receipts:
 * - no co-signature and no pinned key: nothing to check (`null`);
 * - a co-signature that is present must verify, pinned or not;
 * - once keys are pinned, a co-signature by one of them is required. An empty list fails, so a pin
 *   lost to a configuration mistake is an error and not a silent downgrade.
 */
export function checkPostQuantum(
  cosignature: PostQuantumSignature | null | undefined,
  subject: () => PostQuantumSubject,
  trustedKeys: readonly string[] | undefined,
): PostQuantumCheck | null {
  if (cosignature === undefined && trustedKeys === undefined) return null;
  if (!cosignature) {
    return { ok: false, message: 'A post-quantum co-signature is required and this document has none' };
  }
  let valid = false;
  try {
    valid = verifyPostQuantum(cosignature, subject());
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, message: 'Post-quantum co-signature does not verify' };
  if (trustedKeys === undefined) {
    return { ok: true, message: 'Valid ML-DSA-44 co-signature by the key inside the document. Pin that key to rely on it.' };
  }
  return trustedKeys.includes(cosignature.publicKey)
    ? { ok: true, message: 'Valid ML-DSA-44 co-signature by a pinned key' }
    : { ok: false, message: 'Post-quantum co-signature is not by a pinned key' };
}

/** True for a base64 string that decodes to an ML-DSA-44 public key. */
export function isPostQuantumPublicKey(value: string): boolean {
  try {
    return base64.decode(value).length === PUBLIC_KEY_BYTES;
  } catch {
    return false;
  }
}

/** Adds a post-quantum key to any signer. Everything it signed before, it signs the same way. */
export function withPostQuantum(signer: MessageSigner, postQuantum: PostQuantumSigner): MessageSigner {
  return {
    publicKey: signer.publicKey,
    signMessage: (message) => signer.signMessage(message),
    postQuantum,
  };
}

/** In-process ML-DSA-44 signer for tests and devnet. Production keys belong in an HSM or KMS. */
export class LocalMlDsa44Signer implements PostQuantumSigner {
  readonly publicKey: string;
  readonly #secretKey: Uint8Array;

  /** @param seed 32 random bytes. Use a fresh seed, never one derived from the Ed25519 key. */
  constructor(seed: Uint8Array) {
    if (seed.length !== 32) throw new Error('LocalMlDsa44Signer expects a 32-byte seed');
    const keys = mlDsa.keygen(seed);
    this.publicKey = base64.encode(keys.publicKey);
    this.#secretKey = keys.secretKey;
  }

  /** @param hex 64 lowercase or uppercase hex characters. The error never repeats the value. */
  static fromHexSeed(hex: string): LocalMlDsa44Signer {
    if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new Error('An ML-DSA-44 seed must be 64 hex characters');
    return new LocalMlDsa44Signer(Uint8Array.from(hex.match(/../g)!, (byte) => parseInt(byte, 16)));
  }

  async signMessage(message: Uint8Array, context: Uint8Array): Promise<Uint8Array> {
    return mlDsa.sign(this.#secretKey, message, context);
  }
}
