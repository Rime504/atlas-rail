import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalEd25519Signer, SOLANA_DEVNET_CAIP2, createMandate, ownerApprovalText, signMandate, toBase58, type AgentMandate, type OwnerApprovalTerms } from '@atlas-rail/mandate';
import type { ChannelAccount, ChannelVoucherAnswer, OnChainMandate } from '../agent/channel-voucher';
import { startLocalServices } from './local-services';

const usd = (base: number) => `$${(base / 1_000_000).toFixed(2)}`;
const key = () => new LocalEd25519Signer(randomBytes(32));

/**
 * `atlasrails demo`: the real gate and signer over HTTP, with the two Solana reads replaced by
 * made-up accounts. Needs no wallet, network or SOL, and moves no money.
 * Returns whether every answer was the expected one.
 */
export async function runOfflineDemo(out: (line: string) => void = console.log): Promise<boolean> {
  const dir = mkdtempSync(join(tmpdir(), 'atlasrails-demo-'));
  const owner = key();
  const approver = key();
  const shop = key().publicKey;
  const stranger = key().publicKey;
  const mint = key().publicKey;
  const channels = new Map<string, ChannelAccount>();
  let onChain: OnChainMandate | null = null;
  const services = await startLocalServices({
    dir,
    chain: { readChannel: async (id) => channels.get(id) ?? null, readMandate: async () => onChain },
  });
  let allExpected = true;
  try {
    const mandateId = `mnd_${randomBytes(10).toString('hex').toUpperCase()}`;
    const signer = async <T>(path: string, body: unknown): Promise<T> => {
      const response = await fetch(`${services.signerUrl}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${services.signerToken}` }, body: JSON.stringify(body) });
      if (!response.ok) throw new Error(`Signer answered ${response.status}`);
      return (await response.json()) as T;
    };
    const { publicKey: agentKey } = await signer<{ publicKey: string }>('/v1/voucher-key', { mandateId });
    const now = Math.floor(Date.now() / 1000);
    let mandate = createMandate({
      id: mandateId,
      nonce: randomBytes(16).toString('hex'),
      issuer: { organizationId: 'org_demo', name: 'Demo' },
      agent: { publicKey: agentKey, label: 'Demo agent' },
      delegation: { requiredApprovals: 1 },
      scope: {
        allowedNetworks: [SOLANA_DEVNET_CAIP2],
        allowedAssets: [mint],
        allowedPayTo: [shop],
        allowedResources: ['https://shop.example/api/*'],
        limits: { mint, maxPerPayment: '5000000', maxPerWindow: '10000000', windowSeconds: 86_400, maxTotal: '20000000' },
        priceLimits: [],
      },
      escalation: { thresholdBaseUnits: '1000000', approverRoles: ['OWNER'], resources: [], approvalTtlSeconds: 600 },
      notBefore: now - 60,
      expiresAt: now + 3600,
    });
    mandate = await signMandate(mandate, { role: 'OWNER', signer: owner });
    mandate = await signMandate(mandate, { role: 'APPROVER', signer: approver });
    const agentSigner = {
      publicKey: agentKey,
      signMessage: async (message: Uint8Array) => {
        const { signatureBase64 } = await signer<{ signatureBase64: string }>('/v1/sign-message', { messageBase64: Buffer.from(message).toString('base64'), mandateId });
        return Uint8Array.from(Buffer.from(signatureBase64, 'base64'));
      },
    };
    mandate = await signMandate(mandate, { role: 'AGENT', signer: agentSigner });
    onChain = { owner: owner.publicKey, agent: agentKey, mint, revoked: false, revokedAt: 0 };
    const shopChannel = key().publicKey;
    const strangerChannel = key().publicKey;
    channels.set(shopChannel, { payer: owner.publicKey, payee: shop, mint, settled: 0n });
    channels.set(strangerChannel, { payer: owner.publicKey, payee: stranger, mint, settled: 0n });

    const expiresAt = now + 1800;
    const ask = async (channelId: string, recipient: string, cumulative: number, approvalId?: string, rules: AgentMandate = mandate): Promise<ChannelVoucherAnswer> => {
      const response = await fetch(`${services.apiUrl}/v1/channel-voucher`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${services.apiToken}` },
        body: JSON.stringify({ mandate: rules, channelId, cumulativeAmount: String(cumulative), expiresAt, recipient, resourceUrl: 'https://shop.example/api/report', asset: mint, network: SOLANA_DEVNET_CAIP2, feePayer: owner.publicKey, approvalId }),
      });
      const answer = (await response.json()) as ChannelVoucherAnswer & { error?: string };
      if (!response.ok) throw new Error(answer.error ?? `Gate answered ${response.status}`);
      return answer;
    };
    const show = (n: number, what: string, answer: string, ok: boolean) => {
      allExpected &&= ok;
      out(`${n}. ${what}`);
      out(`   ${ok ? '' : 'UNEXPECTED: '}${answer}`);
    };

    out(`The owner's rules: ${usd(1_000_000)} per payment without asking, ${usd(5_000_000)} at most, one shop only.\n`);

    let paid = 0;
    let normal = true;
    for (let i = 0; i < 3; i++) {
      const answer = await ask(shopChannel, shop, paid + 50_000);
      if (answer.signed) paid += 50_000;
      else normal = false;
    }
    show(1, `The agent pays the shop ${usd(50_000)}, three times.`, normal ? 'ALLOWED. The signer signed them. Nobody was asked.' : 'Refused.', normal);

    const other = await ask(strangerChannel, stranger, 50_000);
    show(2, `The agent is tricked into paying a stranger ${usd(50_000)}.`, other.signed ? 'Signed.' : 'REFUSED. The stranger is not in the rules. Nothing was signed.', !other.signed && other.message === 'MandateDeniedError');

    const odd = await ask(shopChannel, shop, paid + 900_000);
    show(3, `The agent tries to pay the shop ${usd(900_000)}. That is inside the rules, but not normal for it.`, odd.signed ? 'Signed.' : `WAITING FOR THE OWNER. ${odd.reason ?? odd.message}`, !odd.signed && Boolean(odd.approvalId));

    const big = await ask(shopChannel, shop, paid + 3_000_000);
    const approvalId = big.signed ? undefined : big.approvalId;
    show(4, `The agent tries to pay the shop ${usd(3_000_000)}.`, big.signed ? 'Signed.' : `WAITING FOR THE OWNER. ${big.reason ?? big.message}`, Boolean(approvalId));

    if (approvalId) {
      const url = `${services.apiUrl}/v1/owner-approvals/${approvalId}`;
      const { terms } = (await (await fetch(url)).json()) as { terms: OwnerApprovalTerms };
      const signature = toBase58(await owner.signMessage(new TextEncoder().encode(ownerApprovalText(terms))));
      await fetch(`${url}/signature`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scheme: 'ed25519', signer: owner.publicKey, signature }) });
      const approved = await ask(shopChannel, shop, paid + 3_000_000, approvalId);
      if (approved.signed) paid += 3_000_000;
      show(5, `The owner signs that one ${usd(3_000_000)} payment, and the agent asks again.`, approved.signed ? 'ALLOWED, once.' : `Refused: ${approved.message}`, approved.signed);
    }

    // The agent writes itself a $50 limit, two ways: a new number in the signed rules, then whole new rules
    // signed by an owner it made up. `readMandate` above answers for any rules, so this is the worst case,
    // where the agent also got its own rules stored on Solana.
    const limit = '50000000';
    const edited: AgentMandate = {
      ...mandate,
      scope: { ...mandate.scope, limits: { ...mandate.scope.limits, maxPerPayment: limit, maxPerWindow: limit, maxTotal: limit } },
      escalation: { ...mandate.escalation, thresholdBaseUnits: limit },
    };
    let forged: AgentMandate = { ...edited, delegationChain: [] };
    forged = await signMandate(forged, { role: 'OWNER', signer: key() });
    forged = await signMandate(forged, { role: 'APPROVER', signer: key() });
    forged = await signMandate(forged, { role: 'AGENT', signer: agentSigner });
    const withEdited = await ask(shopChannel, shop, paid + 4_000_000, undefined, edited);
    const withForged = await ask(shopChannel, shop, paid + 4_000_000, undefined, forged);
    const held = !withEdited.signed && !withForged.signed && withForged.message === 'MandateOwnerIsNotChannelPayer';
    show(6, `The agent raises its own limit to ${usd(50_000_000)} and tries ${usd(4_000_000)}.`, held ? 'REFUSED. Only the owner can change the rules. Nothing was signed.' : 'The agent changed its own rules.', held);

    onChain = { ...onChain, revoked: true, revokedAt: now };
    const after = await ask(shopChannel, shop, paid + 50_000);
    show(7, `The owner cancels the rules. The agent tries ${usd(50_000)}.`, after.signed ? 'Signed.' : 'REFUSED. The rules are cancelled. Nothing was signed.', !after.signed);
    return allExpected;
  } finally {
    await services.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
