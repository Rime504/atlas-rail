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

/** Gives the test wallet 1 SOL on the local validator. Returns a function that reads its balance. */
async function fundOwner(rpcUrl) {
  const { init } = createRequire(join(dir, 'package.json'))('atlasrails');
  const { publicKey } = init({ path: join(dir, '.atlasrails', 'owner.json') });
  const rpc = async (method, params) => (await (await fetch(rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json()).result;
  const balance = async () => (await rpc('getBalance', [publicKey, { commitment: 'confirmed' }])).value;
  await rpc('requestAirdrop', [publicKey, 1_000_000_000]);
  while ((await balance()) === 0) await new Promise((r) => setTimeout(r, 200));
  return balance;
}

test('the first payment: allowed, stopped, approved, and proven', async () => {
  const wrote = await run('npx', ['atlasrails', 'init']);
  assert.equal(wrote.code, 0, wrote.output);
  const again = await run('npx', ['atlasrails', 'init']);
  assert.equal(again.code, 1, 'a second init must not overwrite the file');

  const validator = await startLocalValidator();
  const busy = await startRateLimitedRpc(validator.rpcUrl);
  try {
    const balance = await fundOwner(validator.rpcUrl);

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

test('the script in REFERENCE.md does what its comments say', async () => {
  const reference = readFileSync(join(dir, 'node_modules', 'atlasrails', 'REFERENCE.md'), 'utf8');
  const section = reference.slice(reference.indexOf('\n## Try every main function'), reference.indexOf('\n## Commands'));
  const blocks = [...section.matchAll(/```js\n([\s\S]*?)```/g)].map((match) => match[1]);
  assert.equal(blocks.length, 7);

  const validator = await startLocalValidator();
  try {
    const balance = await fundOwner(validator.rpcUrl);
    const funded = await balance();
    // The local validator stands in for Devnet, so it has to answer with Devnet's genesis hash.
    const script = `import { Connection } from '@solana/web3.js';
import { DEVNET_GENESIS } from 'atlasrails';
Connection.prototype.getGenesisHash = async () => DEVNET_GENESIS;
${blocks.join('\n')}`.replace("'https://api.devnet.solana.com'", JSON.stringify(validator.rpcUrl));
    writeFileSync(join(dir, 'try-everything.mjs'), script);
    const { code, output } = await run('node', ['try-everything.mjs']);
    console.log(output);
    assert.equal(code, 0, output);
    for (const line of [
      /inside the rules: paid/,
      /not in the rules: denied MandateDeniedError/,
      /above withoutAsking: denied own_/,
      /after the owner signs: paid/,
      /deposit has left: needs_top_up 1500000/,
      /top up: confirmed 9000000/,
      /above perPayment: failed Payment delta exceeds on-chain maxPerPayment/,
      /^receipt: true/m,
      /changed receipt: false/,
      /transaction alone: NO_PROOF/,
      /voucher: voucher_ready/,
      /settle plan: awaiting_approval 10000/,
      /settle: partial/,
      /payout plan: awaiting_approval/,
      /payout: paid 250000/,
      /stored on Solana: anchored 1/,
      /rules active: true/,
      /cancel the rules: confirmed false/,
      /pay after that: failed Mandate is revoked on-chain/,
      /refund: rent_pending/,
      /signed by 3 keys, hash [0-9a-f]{64}/,
    ]) assert.match(output, line);
    const spent = funded - (await balance());
    console.log(`Cost: ${spent / 1e9} SOL`);
    assert.ok(spent < 100_000_000, 'the page asks for 0.1 SOL, so a run must cost less');
  } finally {
    await validator.stop();
  }
});
