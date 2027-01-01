/**
 * What a new developer does, in an empty folder outside this repo: install the tarball, run the demo,
 * write first-payment.mjs and run it. The payments run on a local validator with Devnet's programs,
 * behind a proxy with the request limits of Solana's public Devnet server.
 *
 *   pnpm pack:atlasrails && pnpm test:package
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startLocalValidator } from './local-validator.mjs';
import { startRateLimitedRpc } from './rate-limited-rpc.mjs';

const tarball = join(dirname(fileURLToPath(import.meta.url)), '..', '.tmp', 'package', 'atlasrails.tgz');
const dir = mkdtempSync(join(tmpdir(), 'atlasrails-new-dev-'));

function run(command, args, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: dir, env: { ...process.env, ...env } });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.on('close', (code) => resolve({ code, output }));
  });
}

before(async () => {
  assert.ok(existsSync(tarball), 'Run `pnpm pack:atlasrails` first');
  writeFileSync(join(dir, 'package.json'), '{ "private": true }\n');
  const installed = await run('npm', ['install', '--no-audit', '--no-fund', tarball]);
  assert.equal(installed.code, 0, installed.output);
});
after(() => rmSync(dir, { recursive: true, force: true }));

test('the demo runs with no wallet and no Solana', async () => {
  const { code, output } = await run('npx', ['atlasrails', 'demo'], { SOLANA_RPC_URL: 'http://127.0.0.1:1' });
  assert.equal(code, 0, output);
  assert.match(output, /REFUSED\. The stranger is not in the rules/);
  assert.doesNotMatch(output, /UNEXPECTED/);
});

test('the types resolve in a TypeScript project', async () => {
  writeFileSync(join(dir, 'check.mts'), `
    import { setupAgent, type Agent, type PaymentResult } from 'atlasrails';
    import { startLocalServices } from 'atlasrails/local';
    export async function pay(agent: Agent): Promise<PaymentResult> { return agent.pay({ amount: 1n, url: 'https://a.example/' }); }
    export const mandateId = (agent: Agent): string => agent.mandate.id;
    void setupAgent; void startLocalServices;
    // @ts-expect-error amounts are bigint: this only errors when the types really resolve
    export const wrong = (agent: Agent) => agent.pay({ amount: 1, url: '' });`);
  const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
  const { code, output } = await run(process.execPath, [tsc, '--noEmit', '--strict', '--skipLibCheck', '--target', 'es2022', '--module', 'nodenext', 'check.mts']);
  assert.equal(code, 0, output);
});

test('the first payment: allowed, stopped, approved, and proven', async () => {
  const wrote = await run('npx', ['atlasrails', 'init']);
  assert.equal(wrote.code, 0, wrote.output);
  const again = await run('npx', ['atlasrails', 'init']);
  assert.equal(again.code, 1, 'a second init must not overwrite the file');

  const validator = await startLocalValidator();
  const busy = await startRateLimitedRpc(validator.rpcUrl);
  try {
    const { init } = createRequire(join(dir, 'package.json'))('atlasrails');
    const { publicKey } = init({ path: join(dir, '.atlasrails', 'owner.json') });
    const rpc = async (method, params) => (await (await fetch(validator.rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json()).result;
    const balance = async () => (await rpc('getBalance', [publicKey, { commitment: 'confirmed' }])).value;
    await rpc('requestAirdrop', [publicKey, 1_000_000_000]);
    while ((await balance()) === 0) await new Promise((r) => setTimeout(r, 200));

    const { code, output } = await run('node', ['first-payment.mjs', busy.url], { ATLAS_GENESIS: validator.genesis });
    console.log(output);
    assert.equal(code, 0, output);
    assert.match(output, /1\. The agent pays \$0\.50\n\s+PAID/);
    assert.match(output, /2\. The agent tries to pay \$3\.00\n\s+NOT PAID/);
    assert.match(output, /3\. You sign that one payment.*\n\s+PAID/);
    assert.match(output, /checked against Solana: PASS/);
    assert.doesNotMatch(output, /not stored on Solana yet/);
    assert.ok(busy.stats().refused > 0, 'the limits were never reached, so this run did not test waiting');
    const spent = 1_000_000_000 - (await balance());
    console.log(`Cost: ${spent / 1e9} SOL`);
    assert.ok(spent < 100_000_000, 'the script asks for 0.1 SOL, so a run must cost less');
    assert.equal(readFileSync(join(dir, '.atlasrails', '.gitignore'), 'utf8'), '*\n');
  } finally {
    await busy.close();
    await validator.stop();
  }
});

test('an assistant pays through MCP, and only the owner can let a big payment through', async () => {
  const validator = await startLocalValidator();
  const env = { ...process.env, ATLAS_GENESIS: validator.genesis, SOLANA_RPC_URL: validator.rpcUrl };
  const bin = join(dir, 'node_modules', 'atlasrails', 'cli.mjs');
  const mcp = spawn(process.execPath, [bin, 'mcp', '--dir', join(dir, '.atlasrails')], { cwd: tmpdir(), env });
  let owner;
  try {
    // A plain MCP client: one JSON message per line.
    const waiting = new Map();
    let rest = '';
    mcp.stdout.on('data', (chunk) => {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop();
      for (const line of lines) {
        const message = JSON.parse(line); // throws if anything but MCP reaches stdout
        waiting.get(message.id)?.(message.result);
      }
    });
    let id = 0;
    const ask = (method, params) => new Promise((resolve) => {
      waiting.set(++id, resolve);
      mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
    const tool = async (name, args = {}) => (await ask('tools/call', { name, arguments: args })).content[0].text;
    await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    mcp.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');

    const url = 'https://shop.example/api/report';
    assert.match(await tool('pay', { amount_usd: '0.50', url }), /not running, so nothing was paid/);

    const { init } = createRequire(join(dir, 'package.json'))('atlasrails');
    const { publicKey } = init({ path: join(dir, '.atlasrails', 'owner.json') });
    await fetch(validator.rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'requestAirdrop', params: [publicKey, 1_000_000_000] }) });
    owner = spawn(process.execPath, [bin, 'agent'], { cwd: dir, env });
    let seen = '';
    owner.stdout.on('data', (chunk) => { seen += chunk; });
    owner.stderr.on('data', (chunk) => { seen += chunk; });
    while (!seen.includes('Ready.')) {
      assert.equal(owner.exitCode, null, seen);
      await new Promise((r) => setTimeout(r, 200));
    }

    assert.match(await tool('spending_rules'), /Up to \$1\.00 per payment without asking/);
    const paid = await tool('pay', { amount_usd: '0.50', url });
    console.log(paid);
    assert.match(paid, /^PAID \$0\.50/);
    assert.match(await tool('pay', { amount_usd: '0.50', url: 'https://evil.example/' }), /^NOT PAID\. REFUSED/);
    assert.match(await tool('pay', { amount_usd: '6', url }), /^NOT PAID[\s\S]*maxPerPayment/);

    const big = await tool('pay', { amount_usd: '3', url });
    console.log(big);
    assert.match(big, /^NOT PAID\. WAITING FOR THE OWNER/);
    const approval_id = /own_\w+/.exec(big)[0];
    assert.match(await tool('pay', { amount_usd: '3', url, approval_id }), /^NOT PAID/, 'the assistant cannot approve itself');
    const signed = await run('npx', ['atlasrails', 'approve', approval_id, '--yes']);
    assert.equal(signed.code, 0, signed.output);
    assert.match(await tool('pay', { amount_usd: '3', url, approval_id }), /^PAID \$3\.00/);
    assert.doesNotMatch(await tool('pay', { amount_usd: '3', url, approval_id }), /^PAID/, 'one signature, one payment');

    owner.kill('SIGTERM');
    await new Promise((r) => owner.once('exit', r));
    assert.ok(!existsSync(join(dir, '.atlasrails', 'agent.json')));
    assert.match(await tool('pay', { amount_usd: '0.50', url }), /nothing was paid/);
  } finally {
    mcp.kill();
    owner?.kill('SIGKILL');
    await validator.stop();
  }
});
