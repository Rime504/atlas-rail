import {
  SOLANA_DEVNET_CAIP2,
  createMandate,
  hashMandate,
  type AgentMandate,
} from '@atlas-rail/mandate';
import { parsePubkeyList, type MandateFormInput } from './mandate-create';

/** Builds the unsigned off-chain mandate whose hash is the on-chain PDA seed. */
export function buildMandateFromForm(input: {
  form: MandateFormInput;
  mandateId: string;
  nonce: string;
}): AgentMandate {
  const recipients = parsePubkeyList(input.form.allowedRecipients);
  const resources = parsePubkeyList(input.form.allowedResources);
  const label = (input.form.label.trim() || 'My AI agent').slice(0, 120);
  return createMandate({
    id: input.mandateId,
    nonce: input.nonce,
    issuer: { organizationId: 'org_playground', name: label },
    agent: { publicKey: input.form.agentPublicKey.trim(), label },
    scope: {
      allowedNetworks: [SOLANA_DEVNET_CAIP2],
      allowedAssets: [input.form.mint.trim()],
      allowedPayTo: recipients,
      allowedResources: resources,
      limits: {
        mint: input.form.mint.trim(),
        maxPerPayment: input.form.maxPerPayment,
        maxPerWindow: input.form.maxPerWindow,
        windowSeconds: Number(input.form.windowSeconds),
        maxTotal: input.form.maxTotal,
      },
      priceLimits: [],
    },
    escalation: {
      thresholdBaseUnits: input.form.escalationThreshold || '0',
      approverRoles: ['OWNER', 'APPROVER'],
      resources: [],
      approvalTtlSeconds: 900,
    },
    notBefore: Number(input.form.notBefore),
    expiresAt: Number(input.form.expiresAt),
  });
}

export function mandateHashFromForm(input: {
  form: MandateFormInput;
  mandateId: string;
  nonce: string;
}): string {
  return hashMandate(buildMandateFromForm(input));
}

/** Concrete URL the voucher ask scores against the first allowed resource pattern. */
export function resourceUrlForVoucher(patterns: readonly string[]): string {
  const pattern = patterns[0];
  if (!pattern) throw new Error('Mandate has no allowed resource');
  if (pattern.endsWith('/*')) return `${pattern.slice(0, -1)}pay`;
  return pattern;
}
