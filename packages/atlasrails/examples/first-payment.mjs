// Your first Atlas Rail payment, on Solana Devnet with play money.
//
//   node first-payment.mjs
//   node first-payment.mjs <rpc-url>     with your own Devnet RPC address, which is faster
//
// It sets the rules for one agent, then makes three payments: one the rules allow, one that needs
// you, and the same one again after you sign it. Keys are created in .atlasrails/ (test keys only).
import { LAMPORTS_PER_SOL } from '@solana/web3.js';
import { Web3ChainClient, connect, createTestDollars, init, keypair, setupAgent, verifyReceipt } from 'atlasrails';
import { approve, startLocalServices } from 'atlasrails/local';

const RPC = process.argv[2] ?? process.env.SOLANA_RPC_URL ?? 'https://api.devnet.solana.com';
const usd = (amount) => `$${(Number(amount) / 1_000_000).toFixed(2)}`;
const key = (name) => {
  init({ path: `.atlasrails/${name}.json` }); // creates the key the first time
  return keypair({ path: `.atlasrails/${name}.json` });
};

// In real use these keys belong to different people and machines. The agent's own key is not here:
// it stays inside the signer.
const owner = key('owner');
const approver = key('approver');
const receiptKey = key('receipts');
const seller = key('seller');

const { connection } = connect({ path: '.atlasrails/owner.json', rpcUrl: RPC });
await waitForSol(owner.publicKey);

const services = await startLocalServices({ rpcUrl: RPC }); // the gate and the signer
try {
  console.log('Creating play dollars, the rules and the payment channel…');
  const mint = await createTestDollars(connection, owner);
  const agent = await setupAgent({
    connection, services, owner, approver, receiptKey, mint,
    payTo: seller.publicKey.toBase58(),
    resources: ['https://shop.example/api/*'],
    limits: { withoutAsking: 1_000_000n, perPayment: 5_000_000n, perDay: 10_000_000n, total: 20_000_000n },
    deposit: 10_000_000n,
    ...(process.env.ATLAS_GENESIS ? { expectedGenesis: process.env.ATLAS_GENESIS } : {}), // local validator only
  });
  console.log(`Rules: up to ${usd(1_000_000)} without asking, never more than ${usd(5_000_000)}, this seller only.\n`);

  const url = 'https://shop.example/api/report';
  const small = { amount: 500_000n, url };
  show('1. The agent pays $0.50', await agent.pay(small));

  const big = { amount: 3_000_000n, url };
  const asked = await agent.pay(big);
  show('2. The agent tries to pay $3.00', asked);

  if (asked.approvalId) {
    await approve({ id: asked.approvalId, apiUrl: services.apiUrl, owner });
    const paid = await agent.pay({ ...big, approvalId: asked.approvalId });
    show('3. You sign that one payment, and the agent asks again', paid);

    if (paid.status === 'paid') {
      const check = await verifyReceipt(paid.receipt, {
        chain: new Web3ChainClient(connection),
        trustedInstanceKeys: [receiptKey.publicKey.toBase58()],
      });
      console.log(`4. The receipt, checked against Solana: ${check.pass ? 'PASS' : 'FAIL'}`);
      if (!check.pass) process.exitCode = 1;
    }
  }
} catch (error) {
  console.error(`Stopped: ${error.message}`);
  process.exitCode = 1;
} finally {
  await services.close();
}

function show(title, result) {
  console.log(title);
  if (result.status === 'paid') {
    console.log(`   PAID. Receipt ${result.receipt.id}`);
    console.log(`   https://explorer.solana.com/tx/${result.settleSignature}?cluster=devnet`);
    if (result.anchorError) console.log(`   The receipt is not stored on Solana yet: ${result.anchorError}`);
  } else if (result.status === 'denied') {
    console.log(`   NOT PAID. ${result.reason ?? result.message}`);
  } else {
    console.log(`   ${result.status.toUpperCase()}. ${result.error?.message ?? result.message ?? ''}`);
    process.exitCode = 1;
  }
}

async function waitForSol(address) {
  const needed = 0.1 * LAMPORTS_PER_SOL;
  if ((await connection.getBalance(address, 'confirmed')) >= needed) return;
  console.log('Your test wallet needs free Devnet SOL (it has no real value).');
  console.log(`  1. Open https://faucet.solana.com and choose Devnet`);
  console.log(`  2. Paste this address: ${address.toBase58()}`);
  console.log('Waiting for it to arrive. Ctrl+C stops, and you can run this again later.');
  while ((await connection.getBalance(address, 'confirmed')) < needed) await new Promise((done) => setTimeout(done, 5000));
  console.log('It arrived.\n');
}
