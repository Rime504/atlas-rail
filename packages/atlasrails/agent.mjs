// `atlasrails agent`: the owner's side for an assistant that pays through MCP. Devnet only.
// Sets the rules, opens the payment channel and stays open. The assistant never sees a key from here.
import { rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LAMPORTS_PER_SOL } from '@solana/web3.js';
import { connect, createTestDollars, init, keypair, setupAgent } from 'atlasrails';
import { startLocalServices } from 'atlasrails/local';
import { dollarsToBaseUnits, startAgentEndpoint } from './dist/mcp.js';

export async function runAgent(flag) {
  const dollars = (name, fallback) => {
    const value = flag(name) ?? fallback;
    const units = dollarsToBaseUnits(value);
    if (units === null) throw new Error(`${name} must be dollars, for example 0.50`);
    return { units, shown: `$${value}` };
  };
  const askAbove = dollars('--ask-above', '1.00');
  const max = dollars('--max', '5.00');
  const perDay = dollars('--per-day', '10.00');
  if (askAbove.units > max.units || max.units > perDay.units) throw new Error('The limits must grow: --ask-above, then --max, then --per-day');
  const resource = flag('--resource') ?? 'https://shop.example/api/*';
  const rpcUrl = flag('--rpc') ?? process.env.SOLANA_RPC_URL ?? 'https://api.devnet.solana.com';

  const dir = resolve('.atlasrails');
  const key = (name) => {
    init({ path: join(dir, `${name}.json`) }); // creates the key the first time
    return keypair({ path: join(dir, `${name}.json`) });
  };
  const services = await startLocalServices({
    dir,
    rpcUrl,
    port: 3001,
    signerPort: 3012,
    onOwnerMessage: (text) => console.log(`\n${text}\n`),
  });
  const endpointFile = join(dir, 'agent.json');
  let endpoint;
  const close = async () => {
    rmSync(endpointFile, { force: true });
    await endpoint?.close();
    await services.close();
  };
  try {
    const owner = key('owner');
    const payTo = flag('--pay-to') ?? key('seller').publicKey.toBase58();
    const { connection } = connect({ path: join(dir, 'owner.json'), rpcUrl });
    await waitForSol(connection, owner.publicKey);

    console.log('Creating play dollars, the rules and the payment channel…');
    const agent = await setupAgent({
      connection, services, owner,
      approver: key('approver'),
      receiptKey: key('receipts'),
      mint: await createTestDollars(connection, owner, perDay.units),
      payTo,
      resources: [resource],
      limits: { withoutAsking: askAbove.units, perPayment: max.units, perDay: perDay.units, total: perDay.units },
      deposit: perDay.units,
      label: 'MCP assistant',
      ...(process.env.ATLAS_GENESIS ? { expectedGenesis: process.env.ATLAS_GENESIS } : {}), // local validator only
    });
    const rules = [
      'Test money on Solana Devnet only.',
      `Up to ${askAbove.shown} per payment without asking. Above that, the owner has to sign.`,
      `Never more than ${max.shown} in one payment, and ${perDay.shown} in total. The rules end after 24 hours.`,
      `One seller only: ${payTo}`,
      `Only for: ${resource}`,
      'A payment that looks unusual also waits for the owner.',
    ].join('\n');
    endpoint = await startAgentEndpoint({ agent, rules, onPayment: (line) => console.log(line) });
    writeFileSync(endpointFile, JSON.stringify({ url: endpoint.url, token: endpoint.token }), { mode: 0o600 });

    const server = { command: process.execPath, args: [fileURLToPath(new URL('./cli.mjs', import.meta.url)), 'mcp', '--dir', dir] };
    console.log(`\n${rules}\n
Ready. Leave this open. In another terminal, add Atlas Rail to your assistant once.

Claude Code:
  claude mcp add atlasrails -- ${[server.command, ...server.args].map((part) => JSON.stringify(part)).join(' ')}

Other assistants, in their MCP settings:
  ${JSON.stringify({ mcpServers: { atlasrails: server } })}

Then ask it: "Pay $0.50 for ${resource.replace('*', 'report')}"

For testing only: an assistant that can run commands on this computer could also read the owner's
test key. Starting again makes new rules and a new deposit. Ctrl+C to stop.\n`);
  } catch (error) {
    await close();
    throw error;
  }
  return close;
}

async function waitForSol(connection, address) {
  const enough = async () => (await connection.getBalance(address, 'confirmed')) >= 0.1 * LAMPORTS_PER_SOL;
  if (await enough()) return;
  console.log(`Your test wallet needs free Devnet SOL (it has no real value).
  1. Open https://faucet.solana.com and choose Devnet
  2. Paste this address: ${address.toBase58()}
Waiting for it to arrive. Ctrl+C stops, and you can run this again later.`);
  while (!(await enough())) await new Promise((done) => setTimeout(done, 5000));
  console.log('It arrived.\n');
}
