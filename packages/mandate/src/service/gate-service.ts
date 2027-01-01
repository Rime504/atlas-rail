import {
  GateAuthorization,
  SignedAgentGateRequest,
  SignedDecision,
  buildDecisionRecord,
  createGateAuthorization,
  hashGateRequest,
  signDecision,
  verifyGateRequestSignature,
} from '../decision';
import { GateApproval, GateContext, GateResult, GateSimulation, evaluateGate } from '../gate';
import { MessageSigner } from '../crypto';
import { hashOffer } from '../offer';
import { verifySellerQuote } from '../seller-quote';
import {
  AgentEventSink,
  AgentServiceError,
  AgentStore,
  ApprovalRecord,
  MandateRecord,
  PaymentOutcome,
  PaymentOutcomeLookup,
  PaymentSimulator,
  SpendResolution,
  StoredDecision,
} from './ports';

export interface GateServiceOptions {
  store: AgentStore;
  /** Signs decisions and gate authorisations (the Atlas Rail instance attestation key). */
  instanceSigner: MessageSigner;
  /** Simulates the exact transaction the agent will sign. Required unless `requireSimulation` is false. */
  simulator: PaymentSimulator | null;
  /** Epoch seconds. Injected so tests control time. */
  clock: () => number;
  newId: (prefix: string) => string;
  notify?: AgentEventSink;
  /**
   * When set (behind `ATLAS_ONCHAIN=1`), additionally checked on every evaluation: if the on-chain
   * mandate account says revoked, the gate denies even when the database still says active. Returns
   * `null` only when the account is fine (or missing, outside require mode). An RPC failure must
   * return a revocation, so a payment is denied when the chain cannot be read.
   */
  onchainRevocationCheck?: (mandateHash: string) => Promise<{ revokedAt: number; reason: string | null } | null>;
  requireSimulation?: boolean;
  /** Maximum difference between the agent's `requestedAt` and the server clock. */
  requestSkewSeconds?: number;
  /** How long a gate authorisation stays usable by the wallet. */
  authorizationTtlSeconds?: number;
  /**
   * Finds out from the chain what became of an authorised payment. Without it a spend hold can
   * never be released (only settled by a receipt): a held budget is safe, a wrongly freed one is not.
   */
  paymentLookup?: PaymentOutcomeLookup;
}

export interface GateOutcome {
  decision: SignedDecision;
  authorization: GateAuthorization | null;
  approval: ApprovalRecord | null;
  /** Mandate document the decision was evaluated under (for wallet-side ALLOW replay). */
  mandate: MandateRecord['mandate'];
  /** True when this response is a replay of an earlier identical request. */
  replayed: boolean;
}

export class AgentGateService {
  private readonly requireSimulation: boolean;
  private readonly requestSkewSeconds: number;
  private readonly authorizationTtlSeconds: number;

  constructor(private readonly deps: GateServiceOptions) {
    this.requireSimulation = deps.requireSimulation ?? true;
    this.requestSkewSeconds = deps.requestSkewSeconds ?? 120;
    this.authorizationTtlSeconds = deps.authorizationTtlSeconds ?? 120;
    if (this.requireSimulation && !deps.simulator) {
      throw new Error('AgentGateService requires a PaymentSimulator when simulation is required');
    }
  }

  /**
   * Evaluates one agent payment request. The agent proves it is the mandate's agent by signing the
   * request; the outcome is idempotent on (mandate, nonce); evaluation for one mandate is
   * serialised so concurrent requests cannot jointly overspend a cap.
   */
  async evaluate(organizationId: string, request: SignedAgentGateRequest): Promise<GateOutcome> {
    const { store, clock } = this.deps;

    if (!verifyGateRequestSignature(request)) {
      throw new AgentServiceError('BAD_SIGNATURE', 'Gate request signature does not verify');
    }
    const record = await store.mandates.get(organizationId, request.mandateId);
    if (!record) throw new AgentServiceError('NOT_FOUND', 'Mandate not found');
    if (record.mandate.agent.publicKey !== request.agentPublicKey) {
      throw new AgentServiceError('AGENT_MISMATCH', 'Request was not signed by the agent named in the mandate');
    }
    const now = clock();
    if (Math.abs(now - request.requestedAt) > this.requestSkewSeconds) {
      throw new AgentServiceError('CLOCK_SKEW', `requestedAt is more than ${this.requestSkewSeconds}s away from the server clock`);
    }
    const { agentPublicKey: _key, signature: _sig, ...body } = request;
    void _key;
    void _sig;
    const requestHash = hashGateRequest(body);

    return store.runExclusive(`mandate:${request.mandateId}`, async () => {
      const existing = await store.decisions.findByRequest(organizationId, request.mandateId, request.nonce);
      if (existing) {
        if (existing.requestHash !== requestHash) {
          throw new AgentServiceError('NONCE_REUSED', 'This nonce was already used with a different request');
        }
        const approval = existing.approvalId ? await store.approvals.get(organizationId, existing.approvalId) : null;
        return { decision: existing.signed, authorization: existing.authorization, approval, mandate: record.mandate, replayed: true };
      }
      return this.evaluateFresh(organizationId, record, request, requestHash, now);
    });
  }

  private async evaluateFresh(
    organizationId: string,
    record: MandateRecord,
    request: SignedAgentGateRequest,
    requestHash: string,
    now: number,
  ): Promise<GateOutcome> {
    const { store } = this.deps;
    const mandate = record.mandate;
    const offer = request.offer;

    // Optional, but never ignored when wrong: a quote that does not match means the offer the agent
    // brings is not the one the seller made.
    if (request.sellerQuote !== undefined) {
      const quote = verifySellerQuote(request.sellerQuote, offer, now);
      if (!quote.ok) throw new AgentServiceError('INVALID_INPUT', `Refused: ${quote.reason}`);
    }

    const approvalRecord = request.approvalId ? await store.approvals.get(organizationId, request.approvalId) : null;
    const approval = this.toGateApproval(approvalRecord, record, now);

    const limits = mandate.scope.limits;
    const spend = await store.spend.totals(mandate.id, now, limits.windowSeconds);
    const localRevoked = record.revocation ? { revokedAt: record.revocation.revokedAt, reason: record.revocation.reason } : null;

    // Pass 1 uses only the database revocation, so a payment the local rules already deny does not
    // wait on a cluster simulation. An allowed payment needs both the on-chain revoke read and the
    // simulation; those two RPCs do not depend on each other, so they run together.
    const prelim = evaluateGate(mandate, offer, {
      now,
      revoked: localRevoked,
      spend,
      simulation: null,
      requireSimulation: false,
      approval,
    });
    const chainCheck =
      !localRevoked && this.deps.onchainRevocationCheck ? this.deps.onchainRevocationCheck(record.mandateHash) : Promise.resolve(null);
    const simulationCheck =
      prelim.decision !== 'DENY' && request.transactionBase64 && this.deps.simulator
        ? this.deps.simulator.simulate({
            transactionBase64: request.transactionBase64,
            offer,
            payer: mandate.agent.publicKey,
          })
        : Promise.resolve(null);
    const [chainRevoked, speculativeSimulation] = await Promise.all([chainCheck, simulationCheck]);
    const revoked = localRevoked ?? chainRevoked;
    // A positive on-chain revocation denies on its own. Drop the speculative simulation so the
    // recorded decision matches the path that learned about the revocation first.
    const simulation = revoked ? null : speculativeSimulation;

    const baseContext: GateContext = {
      now,
      revoked,
      spend,
      simulation: null,
      requireSimulation: this.requireSimulation,
      approval,
    };

    // Pass 2: the recorded decision, including the simulation of the exact transaction.
    const context: GateContext = { ...baseContext, simulation };
    const result = evaluateGate(mandate, offer, context);

    const decisionId = this.deps.newId('dec');
    const decisionRecord = buildDecisionRecord({
      id: decisionId,
      organizationId,
      mandate,
      offer,
      result,
      context,
      request: { nonce: request.nonce, requestedAt: request.requestedAt, requestHash, agentPublicKey: request.agentPublicKey },
      sellerQuote: request.sellerQuote,
    });
    const signed = await signDecision(decisionRecord, this.deps.instanceSigner);

    let authorization: GateAuthorization | null = null;
    let createdApproval: ApprovalRecord | null = null;

    if (result.decision === 'ALLOW') {
      if (!simulation) throw new Error('invariant: ALLOW without a simulation while simulation is required');
      authorization = await createGateAuthorization(
        {
          type: 'atlasrail.gate-authorization',
          version: '0.1',
          decisionId,
          decisionHash: signed.decisionHash,
          mandateHash: record.mandateHash,
          offerHash: hashOffer(offer),
          txMessageHash: simulation.txMessageHash,
          agentPublicKey: request.agentPublicKey,
          notBefore: now,
          notAfter: now + this.authorizationTtlSeconds,
        },
        this.deps.instanceSigner,
      );
      if (result.kind === 'APPROVED' && request.approvalId) {
        const consumed = await store.approvals.consume(organizationId, request.approvalId);
        if (!consumed) throw new AgentServiceError('INVALID_STATE', 'Approval was already used');
      }
      await store.spend.reserve({
        id: this.deps.newId('spd'),
        organizationId,
        mandateId: mandate.id,
        decisionId,
        amountBaseUnits: offer.amount,
        autonomous: result.kind === 'AUTONOMOUS',
        status: 'RESERVED',
        txSignature: null,
        createdAt: now,
      });
    } else if (result.decision === 'ESCALATE') {
      createdApproval = {
        id: this.deps.newId('apr'),
        organizationId,
        mandateId: mandate.id,
        decisionId,
        offerHash: hashOffer(offer),
        offer,
        status: 'PENDING',
        requiredRoles: result.requiredApproverRoles,
        requestedAt: now,
        expiresAt: now + mandate.escalation.approvalTtlSeconds,
        decidedAt: null,
        decidedBy: null,
        comment: null,
        escalationRules: result.escalationRules,
      };
      await store.approvals.create(createdApproval);
    }

    const stored: StoredDecision = {
      organizationId,
      signed,
      requestHash,
      authorization,
      approvalId: createdApproval?.id ?? request.approvalId ?? null,
      createdAt: now,
    };
    await store.decisions.insert(stored);
    await store.audit.append({
      organizationId,
      actorType: 'AGENT',
      actorId: request.agentPublicKey,
      action: `AGENT_DECISION_${result.decision}`,
      resourceType: 'AGENT_MANDATE',
      resourceId: mandate.id,
      metadata: {
        decisionId,
        decisionHash: signed.decisionHash,
        kind: result.kind,
        failedRule: result.failedRule,
        failedRules: result.failedRules,
        amountBaseUnits: offer.amount,
        payTo: offer.payTo,
        resourceUrl: offer.resourceUrl,
      },
      createdAt: now,
    });

    await this.emit(organizationId, result, decisionId, mandate.id, offer.amount, createdApproval);

    return { decision: signed, authorization, approval: createdApproval, mandate: record.mandate, replayed: false };
  }

  /**
   * Settles or frees the spend held by an ALLOW, from the chain rather than the caller's word: the
   * agent may be compromised, so "it didn't go through" is never taken on trust. The caller presents
   * the authorised transaction; the gate looks for that exact message on-chain.
   * - landed: the spend is marked SETTLED and keeps counting;
   * - landed with an error, or its blockhash expired without it landing: the hold is RELEASED;
   * - anything else (still able to land, chain unreachable): PENDING, the hold stays. Call again later.
   */
  async resolveSpend(organizationId: string, decisionId: string, transactionBase64: string): Promise<SpendResolution> {
    const stored = await this.deps.store.decisions.get(organizationId, decisionId);
    if (!stored) throw new AgentServiceError('NOT_FOUND', 'Decision not found');
    const authorization = stored.authorization;
    if (stored.signed.record.decision !== 'ALLOW' || !authorization) {
      throw new AgentServiceError('INVALID_STATE', 'Only ALLOW decisions hold a spend reservation');
    }
    const lookup = this.deps.paymentLookup;
    if (!lookup) return { status: 'PENDING' };

    let outcome: PaymentOutcome;
    try {
      outcome = await lookup.lookup({
        transactionBase64,
        expectedMessageHash: authorization.txMessageHash,
        payer: authorization.agentPublicKey,
        notBefore: authorization.notBefore,
      });
    } catch {
      return { status: 'PENDING' };
    }

    switch (outcome.status) {
      case 'MISMATCH':
        throw new AgentServiceError('INVALID_INPUT', 'That transaction is not the one this decision authorised');
      case 'LANDED':
        await this.deps.store.spend.markSettled(decisionId, outcome.txSignature);
        return { status: 'SETTLED', txSignature: outcome.txSignature };
      case 'FAILED':
      case 'EXPIRED':
        await this.deps.store.spend.release(decisionId);
        return { status: 'RELEASED' };
      default:
        return { status: 'PENDING' };
    }
  }

  private toGateApproval(approval: ApprovalRecord | null, record: MandateRecord, now: number): GateApproval | null {
    if (!approval || approval.mandateId !== record.mandate.id) return null;
    const status = approval.status === 'PENDING' && now >= approval.expiresAt ? 'EXPIRED' : approval.status;
    return {
      id: approval.id,
      offerHash: approval.offerHash,
      status,
      expiresAt: approval.expiresAt,
      approver: approval.decidedBy,
    };
  }

  private async emit(
    organizationId: string,
    result: GateResult,
    decisionId: string,
    mandateId: string,
    amountBaseUnits: string,
    approval: ApprovalRecord | null,
  ): Promise<void> {
    const notify = this.deps.notify;
    if (!notify) return;
    try {
      const type = `agent.decision.${result.decision.toLowerCase()}` as 'agent.decision.allow';
      await notify({
        type,
        organizationId,
        payload: { decisionId, mandateId, decision: result.decision, kind: result.kind, failedRule: result.failedRule, amountBaseUnits },
      });
      if (approval) {
        await notify({
          type: 'agent.approval.requested',
          organizationId,
          payload: { approvalId: approval.id, mandateId, decisionId, amountBaseUnits, expiresAt: approval.expiresAt, requiredRoles: approval.requiredRoles },
        });
      }
    } catch {
      // Notifications are best-effort; a webhook or queue outage must never change or block a decision.
    }
  }
}
