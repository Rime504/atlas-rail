import {
  MessageSigner,
  SIGNATURE_DOMAIN,
  SIGNATURE_SCHEME,
  SignatureScheme,
  hashCanonical,
  isSha256Hex,
  signDomainHash,
  verifyDomainHash,
} from './crypto';
import { JsonValue, canonicalize } from './jcs';
import { PostQuantumSignature, checkPostQuantum, signPostQuantum } from './post-quantum';
import { SellerQuote } from './seller-quote';
import {
  DecisionKind,
  GateApproval,
  GateContext,
  GateDecision,
  GateResult,
  GateSimulation,
  OwnerReview,
  RuleId,
  RuleResult,
  evaluateGate,
} from './gate';
import { VerificationCheck, hashMandate, verifyMandateChain } from './mandate';
import { X402Offer, hashOffer } from './offer';
import { AgentMandate } from './schema';

/* -------------------------------------------------------------------------------------------------
 * Agent gate request: proof that the agent key itself is asking
 * -----------------------------------------------------------------------------------------------*/

export interface AgentGateRequestBody {
  type: 'atlasrail.gate-request';
  version: '0.1';
  mandateId: string;
  offer: X402Offer;
  /** Base64 transaction the agent intends to sign (fee-payer signature slot empty). */
  transactionBase64: string | null;
  approvalId: string | null;
  /** Client-chosen, unique per request. Makes the gate idempotent and defeats replay. */
  nonce: string;
  requestedAt: number;
  /** The seller's signature over `offer`, when it gave one. The gate refuses a request whose quote is wrong. */
  sellerQuote?: SellerQuote;
}

export interface SignedAgentGateRequest extends AgentGateRequestBody {
  agentPublicKey: string;
  signature: string;
}

export function hashGateRequest(body: AgentGateRequestBody): string {
  return hashCanonical(body as unknown as JsonValue);
}

export async function signGateRequest(
  body: AgentGateRequestBody,
  agent: MessageSigner,
): Promise<SignedAgentGateRequest> {
  const signature = await signDomainHash(agent, SIGNATURE_DOMAIN.agentRequest, hashGateRequest(body));
  return { ...body, agentPublicKey: agent.publicKey, signature };
}

export function verifyGateRequestSignature(request: SignedAgentGateRequest): boolean {
  const { agentPublicKey, signature, ...body } = request;
  return verifyDomainHash(
    agentPublicKey,
    SIGNATURE_DOMAIN.agentRequest,
    hashGateRequest(body as AgentGateRequestBody),
    signature,
  );
}

/* -------------------------------------------------------------------------------------------------
 * Decision record: everything needed to re-run and audit a gate decision
 * -----------------------------------------------------------------------------------------------*/

export interface DecisionContextSnapshot {
  evaluatedAt: number;
  revoked: { revokedAt: number; reason: string | null } | null;
  spend: { windowAutonomousBaseUnits: string; totalBaseUnits: string };
  simulation: GateSimulation | null;
  requireSimulation: boolean;
  approval: GateApproval | null;
  /** Present only when the voucher ask compared a fee payer to the channel account. */
  channelPayer?: string;
  /** Present only when the owner was asked: why, and who approved. */
  review?: OwnerReview;
}

export interface DecisionRecord {
  type: 'atlasrail.decision';
  version: '0.1';
  id: string;
  organizationId: string;
  mandateId: string;
  mandateHash: string;
  offer: X402Offer;
  offerHash: string;
  decision: GateDecision;
  kind: DecisionKind | null;
  rulesEvaluated: RuleResult[];
  failedRule: RuleId | null;
  failedRules: RuleId[];
  escalationRules: RuleId[];
  reason: string;
  context: DecisionContextSnapshot;
  request: { nonce: string; requestedAt: number; requestHash: string; agentPublicKey: string } | null;
  /** Present only when the seller signed the offer. Checked by the gate before the decision was made. */
  sellerQuote?: SellerQuote;
}

export interface SignedDecision {
  record: DecisionRecord;
  decisionHash: string;
  /** `scheme` missing means `ed25519`. Not part of `decisionHash`. */
  instance: { publicKey: string; signature: string; scheme?: SignatureScheme; postQuantum?: PostQuantumSignature };
}

export function contextToSnapshot(context: GateContext): DecisionContextSnapshot {
  return {
    evaluatedAt: context.now,
    revoked: context.revoked ? { revokedAt: context.revoked.revokedAt, reason: context.revoked.reason ?? null } : null,
    spend: { ...context.spend },
    simulation: context.simulation,
    requireSimulation: context.requireSimulation,
    approval: context.approval,
    ...(context.channelPayer ? { channelPayer: context.channelPayer } : {}),
    ...(context.review ? { review: context.review } : {}),
  };
}

export function snapshotToContext(snapshot: DecisionContextSnapshot): GateContext {
  return {
    now: snapshot.evaluatedAt,
    revoked: snapshot.revoked,
    spend: { ...snapshot.spend },
    simulation: snapshot.simulation,
    requireSimulation: snapshot.requireSimulation,
    approval: snapshot.approval,
    ...(snapshot.channelPayer ? { channelPayer: snapshot.channelPayer } : {}),
  };
}

export interface BuildDecisionRecordInput {
  id: string;
  organizationId: string;
  mandate: AgentMandate;
  offer: X402Offer;
  result: GateResult;
  context: GateContext;
  request: DecisionRecord['request'];
  sellerQuote?: SellerQuote;
}

export function buildDecisionRecord(input: BuildDecisionRecordInput): DecisionRecord {
  const { result } = input;
  return {
    type: 'atlasrail.decision',
    version: '0.1',
    id: input.id,
    organizationId: input.organizationId,
    mandateId: input.mandate.id,
    mandateHash: hashMandate(input.mandate),
    offer: input.offer,
    offerHash: hashOffer(input.offer),
    decision: result.decision,
    kind: result.kind,
    rulesEvaluated: result.rulesEvaluated,
    failedRule: result.failedRule,
    failedRules: result.failedRules,
    escalationRules: result.escalationRules,
    reason: result.reason,
    context: contextToSnapshot(input.context),
    request: input.request,
    ...(input.sellerQuote ? { sellerQuote: input.sellerQuote } : {}),
  };
}

export function hashDecisionRecord(record: DecisionRecord): string {
  return hashCanonical(record as unknown as JsonValue);
}

export async function signDecision(record: DecisionRecord, instanceSigner: MessageSigner): Promise<SignedDecision> {
  const decisionHash = hashDecisionRecord(record);
  const signature = await signDomainHash(instanceSigner, SIGNATURE_DOMAIN.decision, decisionHash);
  // `decisionHash` already covers the whole record, so it is the document hash too.
  const postQuantum = await signPostQuantum(instanceSigner, { domain: SIGNATURE_DOMAIN.decision, hash: decisionHash, documentHash: decisionHash });
  return {
    record,
    decisionHash,
    instance: { publicKey: instanceSigner.publicKey, signature, scheme: SIGNATURE_SCHEME, ...(postQuantum ? { postQuantum } : {}) },
  };
}

export interface VerifyDecisionSignatureOptions {
  /** Base64 ML-DSA-44 keys. When set, a post-quantum co-signature by one of them is required. */
  trustedPostQuantumKeys?: readonly string[];
}

export function verifyDecisionSignature(signed: SignedDecision, options: VerifyDecisionSignatureOptions = {}): VerificationCheck {
  const recomputed = hashDecisionRecord(signed.record);
  if (recomputed !== signed.decisionHash) {
    return { id: 'DECISION_HASH', ok: false, message: 'Decision record does not match its recorded hash' };
  }
  if ((signed.instance.scheme ?? SIGNATURE_SCHEME) !== SIGNATURE_SCHEME) {
    return { id: 'DECISION_SIGNATURE', ok: false, message: `Decision signature scheme ${String(signed.instance.scheme)} is not supported` };
  }
  const ok = verifyDomainHash(
    signed.instance.publicKey,
    SIGNATURE_DOMAIN.decision,
    signed.decisionHash,
    signed.instance.signature,
  );
  const postQuantum = checkPostQuantum(
    signed.instance.postQuantum,
    () => ({
      domain: SIGNATURE_DOMAIN.decision,
      hash: signed.decisionHash,
      signerPublicKey: signed.instance.publicKey,
      documentHash: signed.decisionHash,
    }),
    options.trustedPostQuantumKeys,
  );
  if (ok && postQuantum && !postQuantum.ok) {
    return { id: 'DECISION_SIGNATURE', ok: false, message: postQuantum.message };
  }
  return {
    id: 'DECISION_SIGNATURE',
    ok,
    message: ok
      ? 'Decision record is signed by the Atlas Rail instance key'
      : 'Decision signature does not verify against the instance key',
  };
}

/**
 * Re-runs the gate on the recorded inputs and checks the recorded outcome is exactly what the
 * mandate's scope produces. This is what lets a third party confirm "the decision matches the scope"
 * without trusting the instance's judgement.
 */
export function verifyDecisionMatchesScope(mandate: AgentMandate, signed: SignedDecision): VerificationCheck {
  const { record } = signed;
  if (record.mandateHash !== hashMandate(mandate)) {
    return { id: 'DECISION_MATCHES_SCOPE', ok: false, message: 'Decision was made under a different mandate' };
  }
  if (record.offerHash !== hashOffer(record.offer)) {
    return { id: 'DECISION_MATCHES_SCOPE', ok: false, message: 'Recorded offer does not match its hash' };
  }
  const replay = evaluateGate(mandate, record.offer, snapshotToContext(record.context));
  const same =
    replay.decision === record.decision &&
    replay.kind === record.kind &&
    // Canonical (key-sorted) comparison: JSONB storage reorders object keys, so a plain stringify would
    // wrongly flag every decision that has been through Postgres.
    canonicalize(replay.rulesEvaluated) === canonicalize(record.rulesEvaluated);
  return {
    id: 'DECISION_MATCHES_SCOPE',
    ok: same,
    message: same
      ? `Re-evaluating the mandate scope on the recorded inputs reproduces the ${record.decision} decision and all ${record.rulesEvaluated.length} rule results`
      : `Re-evaluation yields ${replay.decision}${replay.failedRule ? ` (${replay.failedRule})` : ''}, but the record says ${record.decision}`,
  };
}

/* -------------------------------------------------------------------------------------------------
 * Gate authorization: what a wallet checks before it signs
 * -----------------------------------------------------------------------------------------------*/

export interface GateAuthorizationBody {
  type: 'atlasrail.gate-authorization';
  version: '0.1';
  decisionId: string;
  decisionHash: string;
  mandateHash: string;
  offerHash: string;
  /** SHA-256 (hex) of the serialised transaction message the authorisation covers. */
  txMessageHash: string;
  agentPublicKey: string;
  notBefore: number;
  notAfter: number;
}

export interface GateAuthorization extends GateAuthorizationBody {
  instance: { publicKey: string; signature: string; scheme?: SignatureScheme };
}

export function hashGateAuthorization(body: GateAuthorizationBody): string {
  return hashCanonical(body as unknown as JsonValue);
}

export async function createGateAuthorization(
  body: GateAuthorizationBody,
  instanceSigner: MessageSigner,
): Promise<GateAuthorization> {
  const signature = await signDomainHash(instanceSigner, SIGNATURE_DOMAIN.gateAuthorization, hashGateAuthorization(body));
  return { ...body, instance: { publicKey: instanceSigner.publicKey, signature, scheme: SIGNATURE_SCHEME } };
}

export interface GateAuthorizationCheck {
  ok: boolean;
  error: string | null;
}

/** What a wallet-side signer runs before producing a signature. Fails closed on every mismatch. */
export function verifyGateAuthorization(
  authorization: GateAuthorization,
  expected: {
    trustedInstanceKeys: readonly string[];
    now: number;
    txMessageHash: string;
    agentPublicKey: string;
    /** The signed ALLOW decision the authorization claims to reference. */
    decision: SignedDecision;
    /** The mandate document the decision was evaluated under (owner/approver/agent chain). */
    mandate: AgentMandate;
  },
): GateAuthorizationCheck {
  const { instance, ...body } = authorization;
  if (!expected.trustedInstanceKeys.includes(instance.publicKey)) {
    return { ok: false, error: 'Authorization was not issued by a trusted Atlas Rail instance key' };
  }
  if (!isSha256Hex(body.txMessageHash) || body.txMessageHash !== expected.txMessageHash) {
    return { ok: false, error: 'Authorization does not cover this transaction' };
  }
  if (body.agentPublicKey !== expected.agentPublicKey) {
    return { ok: false, error: 'Authorization was issued to a different agent key' };
  }
  if (expected.now < body.notBefore || expected.now >= body.notAfter) {
    return { ok: false, error: 'Authorization is outside its validity window' };
  }
  const valid = verifyDomainHash(
    instance.publicKey,
    SIGNATURE_DOMAIN.gateAuthorization,
    hashGateAuthorization(body),
    instance.signature,
  );
  if (!valid) return { ok: false, error: 'Authorization signature does not verify' };

  const { decision, mandate } = expected;
  if (decision.record.decision !== 'ALLOW') {
    return { ok: false, error: 'Authorization does not reference an ALLOW decision' };
  }
  if (decision.record.id !== body.decisionId || decision.decisionHash !== body.decisionHash) {
    return { ok: false, error: 'Authorization does not match the referenced decision' };
  }
  if (decision.instance.publicKey !== instance.publicKey) {
    return { ok: false, error: 'Decision and authorization were not issued by the same instance key' };
  }
  if (!expected.trustedInstanceKeys.includes(decision.instance.publicKey)) {
    return { ok: false, error: 'Decision was not issued by a trusted Atlas Rail instance key' };
  }
  if (body.mandateHash !== decision.record.mandateHash || body.mandateHash !== hashMandate(mandate)) {
    return { ok: false, error: 'Authorization mandate hash does not match the decision or mandate' };
  }
  if (body.offerHash !== decision.record.offerHash) {
    return { ok: false, error: 'Authorization offer hash does not match the decision' };
  }
  const decisionSig = verifyDecisionSignature(decision);
  if (!decisionSig.ok) return { ok: false, error: decisionSig.message };
  if (!verifyMandateChain(mandate).valid) {
    return { ok: false, error: 'Mandate delegation chain is not valid' };
  }
  const scope = verifyDecisionMatchesScope(mandate, decision);
  if (!scope.ok) return { ok: false, error: scope.message };
  return { ok: true, error: null };
}
