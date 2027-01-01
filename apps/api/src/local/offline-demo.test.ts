import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { startLocalServices } from './local-services';
import { runOfflineDemo } from './offline-demo';

describe('local gate and signer', () => {
  it('allows, refuses, asks the owner about an unusual payment, keeps the agent off its own limit and honours a revocation, with no Solana', async () => {
    const lines: string[] = [];
    expect(await runOfflineDemo((line) => lines.push(line))).toBe(true);
    const text = lines.join('\n');
    for (const answer of ['ALLOWED. The signer', 'REFUSED. The stranger', "WAITING FOR THE OWNER. 18x higher than this agent's usual payment.", 'ALLOWED, once', 'REFUSED. Only the owner', 'REFUSED. The rules are cancelled']) expect(text).toContain(answer);
  });

  it('refuses mainnet and callers without the token', async () => {
    await expect(startLocalServices({ rpcUrl: 'https://api.mainnet-beta.solana.com' })).rejects.toThrow(/Mainnet/);
    const dir = mkdtempSync(join(tmpdir(), 'atlas-local-'));
    const services = await startLocalServices({ dir, chain: { readChannel: async () => null, readMandate: async () => null } });
    try {
      expect((await fetch(`${services.apiUrl}/v1/channel-voucher`, { method: 'POST', body: '{}' })).status).toBe(401);
      expect((await fetch(`${services.signerUrl}/v1/voucher-key`, { method: 'POST', body: '{}' })).status).toBe(401);
      expect((await fetch(`${services.apiUrl}/v1/owner-approvals/own_missing`)).status).toBe(404);
    } finally {
      await services.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
