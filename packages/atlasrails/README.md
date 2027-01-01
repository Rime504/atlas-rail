# atlasrails

Rules for what an AI agent may pay. Every payment is checked before it is signed, and every payment gets a receipt anyone can check on Solana.

**Solana Devnet only. Not audited. Not for real money.** A mainnet connection is refused.

## Start

You need Node 22 or newer. Nothing else.

```bash
npm install --allow-remote=root https://github.com/Rime504/atlas-rail/releases/download/v0.3.1/atlasrails.tgz
npx atlasrails demo
```

`demo` takes a few seconds and needs no wallet. The real gate and signer answer seven times: normal payments go through with no questions, a stranger is refused, an unusual payment and one that is too big wait for the owner, the owner signs one, the agent fails to raise its own limit, and nothing is paid once the rules are cancelled.

Then make a real test payment on Solana Devnet:

```bash
npx atlasrails init       # writes first-payment.mjs
node first-payment.mjs
```

The script creates a test wallet and waits while you send it free Devnet SOL from [faucet.solana.com](https://faucet.solana.com). One run uses about 0.04 SOL. It prints a Solana Explorer link for each payment and checks the receipt against the chain. Edit the file to fit your agent.

Solana's free Devnet server limits how many requests you can make, so the script sometimes pauses and then carries on. To avoid that, pass a Devnet RPC address of your own, for example from a free [Helius](https://www.helius.dev) account: `node first-payment.mjs <rpc-url>`. Keep that address private, because it contains your key.

## In your agent

```js
import { setupAgent } from 'atlasrails';

const agent = await setupAgent({
  connection, services,          // Solana Devnet, and where the gate and the signer run
  owner, approver, receiptKey,   // three test keys
  mint, payTo,                   // the token, and the one address the agent may pay
  resources: ['https://shop.example/api/*'],
  limits: { withoutAsking: 1_000_000n, perPayment: 5_000_000n, perDay: 10_000_000n, total: 20_000_000n },
  deposit: 10_000_000n,
});

const result = await agent.pay({ amount: 500_000n, url: 'https://shop.example/api/report' });

if (result.status === 'paid') console.log('paid, receipt', result.receipt.id);
else console.log('not paid:', result.reason ?? result.message ?? result.error?.message);
```

`first-payment.mjs` is this code, complete and runnable. Amounts are the token's smallest unit: `1_000_000n` is $1.

| `result.status` | What happened | What to do |
| --- | --- | --- |
| `paid` | Allowed and paid. `result.receipt` is the proof. | Carry on. |
| `denied`, with `approvalId` | Nothing was signed. The owner is asked. | After the owner signs, call `pay` again with the same amount, URL and `approvalId`. |
| `denied` | Against the rules. Nothing was signed. | Do not retry. |
| `needs_top_up` | The deposit is used up. | The owner calls `agent.atlas.topUp`. |
| `failed` | Nothing was paid, unless `result.error.fundsMayHaveMoved` is true. | Read `result.error.message` and `nextAction`. |
| `unknown` | It was sent, and the outcome is not known. | Check the chain before trying again. |

## The two services

Your agent never holds its own payment key. The **gate** checks the rules, and the **signer** holds the key and signs only what the gate allowed.

- In a test script: `startLocalServices()` from `atlasrails/local` runs both.
- In a second terminal: `npx atlasrails dev` runs both and prints the settings your agent needs.

Both are for testing. They run in one process and forget spending totals when they stop. The full API keeps them in Postgres; see the [repository](https://github.com/Rime504/atlas-rail).

To approve a payment that is waiting: `npx atlasrails approve <id>` shows what you would sign, and `--yes` signs it.

## Good to know

- `bigint: Failed to load bindings, pure JS will be used` is harmless. It comes from a Solana dependency.
- `--allow-remote=root` lets npm 12 install from a link. npm 12 blocks that by default.
- `.atlasrails/` holds test keys. It ignores itself in git.
- An unusual payment also waits for the owner, even inside the limits. By default that is one above 5 times this agent's usual payment, more than 9 payments in a minute, or the first payment to someone new. Amounts are judged after 3 payments. To choose your own, pass `unusual` to `setupAgent`, for example `unusual: { timesUsual: 3, paymentsPerMinute: 20, newRecipient: true }`.
- The agent cannot raise its own limit. The gate only accepts rules signed by the wallet that funded the payment channel.

More: [MANUAL.md](./MANUAL.md) has every step and option, [SDK.md](./SDK.md) has the method table and the trust boundary. Problems and questions: [open an issue](https://github.com/Rime504/atlas-rail/issues).
