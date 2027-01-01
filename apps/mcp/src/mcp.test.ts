import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { describeOutcome, dollarsToBaseUnits, startAgentEndpoint, type AgentEndpoint, type PayOutcome } from './agent-endpoint';
import { createMcpServer } from './mcp-server';

const URL_PAID = 'https://shop.example/api/report';
let dir: string;
let file: string;
let endpoint: AgentEndpoint | undefined;
let client: Client;
const pay = vi.fn<(payment: { amount: bigint; url: string; approvalId?: string }) => Promise<PayOutcome>>();

async function startOwnerSide(answerWithinMs?: number) {
  endpoint = await startAgentEndpoint({ agent: { pay }, rules: 'Up to $1.00 without asking.', answerWithinMs });
  writeFileSync(file, JSON.stringify({ url: endpoint.url, token: endpoint.token }));
}
async function call(name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  return { text: (result.content as { text: string }[])[0].text, isError: Boolean(result.isError) };
}

beforeEach(async () => {
  pay.mockReset();
  dir = mkdtempSync(join(tmpdir(), 'atlas-mcp-'));
  file = join(dir, 'agent.json');
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createMcpServer(file, '0.0.0').connect(a);
  client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(b);
});
afterEach(async () => {
  await client.close();
  await endpoint?.close();
  endpoint = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe('the MCP tools', () => {
  it('offers no way to approve a payment or change the rules', async () => {
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['pay', 'payment_status', 'spending_rules']);
  });

  it('pays, and passes the exact amount', async () => {
    await startOwnerSide();
    pay.mockResolvedValue({ status: 'paid', settleSignature: 'sig', receipt: { id: 'rcp_1' } });
    expect((await call('pay', { amount_usd: '0.50', url: URL_PAID })).text).toMatch(/^PAID \$0\.50[\s\S]*rcp_1[\s\S]*tx\/sig/);
    expect(pay).toHaveBeenCalledWith({ amount: 500_000n, url: URL_PAID });
    expect((await call('spending_rules')).text).toBe('Up to $1.00 without asking.');
  });

  it('hands over the approval id, and sends it back with the same payment', async () => {
    await startOwnerSide();
    pay.mockResolvedValue({ status: 'denied', approvalId: 'own_1', reason: 'Over $1.00' });
    expect((await call('pay', { amount_usd: '3', url: URL_PAID })).text).toMatch(/^NOT PAID\. WAITING FOR THE OWNER[\s\S]*Over \$1\.00[\s\S]*own_1/);
    await call('pay', { amount_usd: '3', url: URL_PAID, approval_id: 'own_1' });
    expect(pay).toHaveBeenLastCalledWith({ amount: 3_000_000n, url: URL_PAID, approvalId: 'own_1' });
  });

  it('never asks for a payment with a bad amount or URL', async () => {
    await startOwnerSide();
    for (const amount_usd of ['0', '-1', '1e3', '0.1234567', '', 'NaN', null, 1e-7]) {
      expect(await call('pay', { amount_usd, url: URL_PAID })).toMatchObject({ isError: true, text: expect.stringMatching(/^NOT PAID/) });
    }
    expect((await call('pay', { amount_usd: '1', url: 'file:///etc/passwd' })).isError).toBe(true);
    expect(pay).not.toHaveBeenCalled();
  });

  it('a slow payment is paid once and can be followed', async () => {
    await startOwnerSide(30);
    let finish!: (r: PayOutcome) => void;
    pay.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const { text } = await call('pay', { amount_usd: '0.5', url: URL_PAID });
    expect(text).toMatch(/^STILL WORKING[\s\S]*Do not pay again/);
    const payment_id = /pay_\w+/.exec(text)![0];
    finish({ status: 'paid', settleSignature: 'sig', receipt: { id: 'rcp_1' } });
    expect((await call('payment_status', { payment_id })).text).toMatch(/^PAID/);
    expect(pay).toHaveBeenCalledTimes(1);
  });

  it('says so when the owner side is not running, and picks it up when it starts', async () => {
    expect(await call('pay', { amount_usd: '1', url: URL_PAID })).toMatchObject({ isError: true, text: expect.stringMatching(/nothing was paid/) });
    writeFileSync(file, JSON.stringify({ url: 'http://127.0.0.1:1', token: 'old' }));
    expect((await call('spending_rules')).text).toMatch(/not running/);
    await startOwnerSide();
    expect((await call('spending_rules')).isError).toBe(false);
  });

  it('a payment cut off halfway is not reported as unpaid', async () => {
    await startOwnerSide();
    pay.mockImplementation(async () => { void endpoint!.close(); endpoint = undefined; return new Promise(() => undefined); });
    expect((await call('pay', { amount_usd: '1', url: URL_PAID })).text).toMatch(/^NOT KNOWN[\s\S]*Do not pay again/);
  });
});

describe('the owner side', () => {
  it('refuses a caller without the token', async () => {
    await startOwnerSide();
    const response = await fetch(`${endpoint!.url}/pay`, { method: 'POST', body: JSON.stringify({ amount_usd: '1', url: URL_PAID }) });
    expect(response.status).toBe(401);
    expect(pay).not.toHaveBeenCalled();
  });

  it('only says NOT PAID when that is certain', () => {
    expect(describeOutcome({ status: 'failed', error: { message: 'x' } }, '1')).toMatch(/^NOT PAID/);
    expect(describeOutcome({ status: 'failed', error: { message: 'x', fundsMayHaveMoved: true } }, '1')).toMatch(/^NOT KNOWN/);
    for (const status of ['unknown', 'partial', 'confirmed']) expect(describeOutcome({ status }, '1')).toMatch(/^NOT KNOWN/);
  });

  it('reads dollars without rounding', () => {
    expect(dollarsToBaseUnits('0.000001')).toBe(1n);
    expect(dollarsToBaseUnits(0.1)).toBe(100_000n);
    expect(dollarsToBaseUnits('1.10')).toBe(1_100_000n);
  });
});
