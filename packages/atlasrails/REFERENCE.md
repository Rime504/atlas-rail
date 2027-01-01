# atlasrails reference

Every command and function in the `atlasrails` package: what it does, what you pass, and what comes back.

New here? Do the [README](./README.md) first. It takes you to a first payment in a few minutes. This page is for when you want to try the rest.

**Solana Devnet only. Not audited. Not for real money.**

- [Try every main function](#try-every-main-function): one script you can paste and run
- [Commands](#commands)
- [Set up an agent and pay](#set-up-an-agent-and-pay): `setupAgent`, `agent.pay`, `createTestDollars`
- [What a payment returns](#what-a-payment-returns)
- [Run the gate and the signer](#run-the-gate-and-the-signer): `atlasrails/local`
- [Keys and connection](#keys-and-connection)
- [The full client](#the-full-client): `createAtlasRail` and its methods
- [Receipts](#receipts)
- [Rules as a document](#rules-as-a-document): create, sign and hash a mandate yourself
- [Rules on Solana](#rules-on-solana): low-level mandate functions
- [Script helpers](#script-helpers): the older step-by-step path, which does not work today
- [Other imports](#other-imports): `atlasrails/fund`, `atlasrails/channel`, saved evidence

## Words and units

| Word | Meaning |
| --- | --- |
| Mandate | The rules for one agent: who it may pay, for what, and how much. Signed by the owner, an approver and the agent. |
| Gate | The service that checks each payment against the mandate. |
| Signer | The service that holds the agent's key. It signs only what the gate allowed. |
| Channel | A Solana account that holds the owner's deposit for one seller. |
| Voucher | The agent's signed promise to pay. It carries the channel's running total, not the price of one payment. |
| Settle, distribute | The two transactions of a payment. Settle records the voucher on Solana. Distribute moves the tokens to the seller. |
| Base units | The token's smallest unit. With 6 decimals, `1_000_000n` is $1. |
| PDA | The address of an account that belongs to a Solana program, such as the mandate's account. |

- Amounts are `bigint`, written with an `n`: `500_000n`. Amounts that come back in results are strings.
- Times are Unix seconds, unless a name says otherwise.
- Addresses are base58 strings. A `Keypair` and a `Connection` come from `@solana/web3.js`.
- "Broadcasts" means it sends a transaction to Solana. With `submit: true` a function broadcasts. Without it, it only prepares.

## Try every main function

Put the blocks of this section in one file, `try-everything.mjs`, in the folder where you installed the package. Run `node try-everything.mjs`. Each block continues from the one before. `pnpm test:package` in the repository runs these same blocks.

Your test wallet needs about 0.1 Devnet SOL. The script prints the address to fund at [faucet.solana.com](https://faucet.solana.com).

**1. Keys, services, play money and an agent.**

```js
import {
  LocalEd25519Signer, Web3ChainClient, connect, createAtlasRail, createMandate, createTestDollars,
  hashMandate, init, keypair, keypairWallet, provePayment, setupAgent, signMandate, verifyReceipt,
} from 'atlasrails';
import { approve, startLocalServices } from 'atlasrails/local';

const RPC = 'https://api.devnet.solana.com'; // or your own Devnet RPC address
const key = (name) => {
  init({ path: `.atlasrails/${name}.json` });
  return keypair({ path: `.atlasrails/${name}.json` });
};
const owner = key('owner');
const approver = key('approver');
const receiptKey = key('receipts');
const seller = key('seller');

const { connection, publicKey } = connect({ path: '.atlasrails/owner.json', rpcUrl: RPC });
if ((await connection.getBalance(owner.publicKey)) < 100_000_000) {
  console.log(`Send 0.1 Devnet SOL to ${publicKey}, then run this again.`);
  process.exit(1);
}

const services = await startLocalServices({ rpcUrl: RPC });
const mint = await createTestDollars(connection, owner);
const agent = await setupAgent({
  connection, services, owner, approver, receiptKey, mint,
  payTo: seller.publicKey.toBase58(),
  resources: ['https://shop.example/api/*'],
  limits: { withoutAsking: 1_000_000n, perPayment: 5_000_000n, perDay: 10_000_000n, total: 20_000_000n },
  deposit: 4_000_000n,
});
const url = 'https://shop.example/api/report';
```

**2. One payment of each kind.**

```js
const paid = await agent.pay({ amount: 500_000n, url });
console.log('inside the rules:', paid.status); // paid

const wrongUrl = await agent.pay({ amount: 500_000n, url: 'https://other.example/' });
console.log('a URL that is not in the rules:', wrongUrl.status, wrongUrl.message); // denied MandateDeniedError

const asked = await agent.pay({ amount: 2_000_000n, url });
console.log('above withoutAsking:', asked.status, asked.approvalId); // denied own_…
await approve({ id: asked.approvalId, apiUrl: services.apiUrl, owner });
const approved = await agent.pay({ amount: 2_000_000n, url, approvalId: asked.approvalId });
console.log('the same one after the owner signs:', approved.status); // paid
```

**3. The deposit runs out, and the owner adds to it.**

```js
const short = await agent.pay({ amount: 3_000_000n, url });
console.log('more than the deposit has left:', short.status, short.needed); // needs_top_up 1500000

const added = await agent.atlas.topUp({ channel: agent.channel, amount: 5_000_000n, submit: true });
console.log('top up:', added.status, added.depositAfter); // confirmed 9000000

const tooBig = await agent.pay({ amount: 6_000_000n, url });
console.log('above perPayment:', tooBig.status, tooBig.error.message); // failed, before the gate is asked
```

**4. Check a receipt, and see a changed one fail.**

```js
const options = {
  chain: new Web3ChainClient(connection),
  trustedInstanceKeys: [receiptKey.publicKey.toBase58()],
};
const good = await verifyReceipt(paid.receipt, options);
console.log('receipt:', good.pass); // true

const changed = structuredClone(paid.receipt);
changed.offer.amount = '1';
const bad = await verifyReceipt(changed, options);
console.log('changed receipt:', bad.pass, bad.checks.find((check) => check.status === 'FAIL').message); // false

const proof = await provePayment(paid.settleSignature, { chain: options.chain, loadReceipt: async () => paid.receipt });
console.log('from the transaction alone:', proof.verdict); // NO_PROOF, see "Receipts"
```

**5. The same payment one step at a time, with a yes or no before each transaction.**

```js
const careful = createAtlasRail({
  apiUrl: services.apiUrl,
  apiToken: services.apiToken,
  connection,
  wallet: keypairWallet({ path: '.atlasrails/owner.json' }),
  gate: receiptKey,
  execution: 'requireApproval',
  onApprove: async (review) => {
    console.log(`  ${review.stage}: ${review.effect}`);
    return true; // ask a person here
  },
});
const voucher = await careful.requestPayment({
  mandate: agent.mandate,
  mandateAddress: agent.mandateAddress,
  channel: agent.channel,
  recipient: seller.publicKey.toBase58(),
  mint,
  amount: BigInt(approved.settled) + 250_000n, // the running total, not the price
  resourceUrl: url,
  network: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
  expiresAt: Math.floor(Date.now() / 1000) + 600,
});
console.log('voucher:', voucher.status); // voucher_ready
const settlePlan = await careful.prepareSettlement(voucher.paymentId);
console.log('settle plan:', settlePlan.status, settlePlan.review.feeLamports); // awaiting_approval 10000
const settled = await careful.executeSettlement(voucher.paymentId, { approval: 'settle' });
console.log('settle:', settled.status); // partial: recorded, the seller is not paid yet
const payoutPlan = await careful.prepareDistribution(voucher.paymentId);
console.log('payout plan:', payoutPlan.status); // awaiting_approval
const payout = await careful.executeDistribution(voucher.paymentId, { approval: 'distribute' });
console.log('payout:', payout.status, payout.payeeDelta); // paid 250000
const anchored = await careful.anchorVouchers(agent.mandateAddress);
console.log('receipts stored on Solana:', anchored.status, anchored.leafCount); // anchored 1
```

**6. Cancel the rules, and get the rest of the deposit back.**

```js
const before = await agent.atlas.loadMandate(agent.mandateAddress);
console.log('rules active:', before.active); // true

const revoked = await agent.atlas.revokeMandate({ mandatePda: agent.mandateAddress, authority: owner, submit: true });
console.log('cancel the rules:', revoked.status, revoked.account.active); // confirmed false

const after = await agent.pay({ amount: 500_000n, url });
console.log('pay after that:', after.status, after.error.message); // failed Mandate is revoked on-chain

const refund = await agent.atlas.refundRemainder({ channel: agent.channel, payee: seller, submit: true });
console.log('refund:', refund.status); // rent_pending: the tokens are back, the account rent comes later
```

**7. Write and sign rules by hand.** This part needs no Solana.

```js
const now = Math.floor(Date.now() / 1000);
const boss = LocalEd25519Signer.generate();
const colleague = LocalEd25519Signer.generate();
const bot = LocalEd25519Signer.generate();
let rules = createMandate({
  issuer: { organizationId: 'org_example', name: 'Example' },
  agent: { publicKey: bot.publicKey, label: 'Research agent' },
  scope: {
    allowedNetworks: ['solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1'],
    allowedAssets: [mint],
    allowedPayTo: [seller.publicKey.toBase58()],
    allowedResources: ['https://shop.example/api/*'],
    limits: { mint, maxPerPayment: '5000000', maxPerWindow: '10000000', windowSeconds: 86_400, maxTotal: '20000000' },
    priceLimits: [],
  },
  escalation: { thresholdBaseUnits: '1000000', approverRoles: ['OWNER'], resources: [], approvalTtlSeconds: 600 },
  notBefore: now,
  expiresAt: now + 86_400,
});
rules = await signMandate(rules, { role: 'OWNER', signer: boss });
rules = await signMandate(rules, { role: 'APPROVER', signer: colleague });
rules = await signMandate(rules, { role: 'AGENT', signer: bot });
console.log('signed by', rules.delegationChain.length, 'keys, hash', hashMandate(rules));

await services.close();
```

## Commands

Run them with `npx atlasrails <command>`. With no command, or with `help`, you get this list.

| Command | What it does |
| --- | --- |
| `demo` | The real gate and signer decide five payments against a pretend Solana. No wallet, no money. |
| `init` | Writes `first-payment.mjs` in the current folder. It stops if the file already exists. |
| `dev` | Runs the gate on port 3001 and the signer on port 3012, and prints the settings your agent needs. Ctrl+C stops both. |
| `approve <id>` | Shows one payment that is waiting for the owner. Add `--yes` to sign it. |

| Option of `approve` | Default | Meaning |
| --- | --- | --- |
| `--keypair <file>` | `.atlasrails/owner.json` | The key that signs. It must be the mandate's owner, or an approver the mandate lets approve. |
| `--api <url>` | `ATLAS_API_URL`, then `http://127.0.0.1:3001` | Where the gate runs. |
| `--yes` | off | Sign. Without it, nothing is signed. |

`node first-payment.mjs [rpc-url]` uses the address you pass, then `SOLANA_RPC_URL`, then public Devnet.

To use the services that `dev` started, pass its four settings as `services`:

```text
services: {
  apiUrl: process.env.ATLAS_API_URL,
  apiToken: process.env.ATLAS_VOUCHER_TOKEN,
  signerUrl: process.env.ATLAS_SIGNER_URL,
  signerToken: process.env.ATLAS_SIGNER_TOKEN,
}
```

## Set up an agent and pay

### `setupAgent(options)`

Creates the mandate, has all three parties sign it, writes it to Solana, and opens a channel with the deposit. Broadcasts. Returns a promise of an `Agent`.

Each call makes a new mandate and a new channel, and locks a new deposit. There is no function that loads an agent you set up earlier, so keep the process running, or keep `agent.mandate` and `agent.channel` and use [`createAtlasRail`](#the-full-client).

| Option | Type | Needed | Meaning |
| --- | --- | --- | --- |
| `connection` | `Connection` | yes | A Devnet connection, for example from `connect()`. |
| `services` | `AgentServices` | yes | `{ apiUrl, apiToken, signerUrl, signerToken? }`. `startLocalServices()` returns this. |
| `owner` | `Keypair` | yes | Signs the rules, holds the tokens for the deposit, and pays the Solana fees. |
| `approver` | `Keypair` | yes | A second key that signs the rules. It must differ from the owner's. |
| `receiptKey` | `Keypair` | yes | Signs receipts and stores them on Solana. The owner sends it 0.02 SOL when it has less than 0.01. |
| `payTo` | `string` | yes | The one address this agent may pay. |
| `mint` | `string` | yes | The token, for example from `createTestDollars()`. |
| `limits` | `AgentLimits` | yes | See below. |
| `resources` | `string[]` | yes | URLs the agent may pay for. Either exact, or ending in `/*`. Query strings are ignored. |
| `deposit` | `bigint` | yes | Locked in the channel. The agent can never spend more than this. |
| `validForSeconds` | `number` | no | How long the rules last. Default 86400, one day. |
| `graceSeconds` | `number` | no | How long the seller has to claim signed payments when the owner closes the channel alone. Default 900. |
| `name` | `string` | no | Your name on the mandate. Default `Atlas Rail developer`. |
| `label` | `string` | no | The agent's name on the mandate. Default `My agent`. |
| `expectedGenesis` | `string` | no | For a local validator only: its genesis hash. |

`limits`, all `bigint` in base units:

| Field | Meaning |
| --- | --- |
| `withoutAsking` | The agent may pay up to this on its own. Above it, the owner is asked. It cannot be above `perPayment`. |
| `perPayment` | The most for one payment, even with the owner's approval. It cannot be above `total`. |
| `perDay` | What the agent may pay on its own in 24 hours. Above it, the owner is asked. |
| `total` | What the agent may pay over the life of the rules. |

It throws when something stops the setup: a limit that does not fit, a service that is not running, or a transaction that failed. Earlier steps stay on Solana.

The `Agent` you get back:

| Field | Meaning |
| --- | --- |
| `pay(payment)` | Makes one payment. See below. |
| `mandate` | The signed rules, as a document (`AgentMandate`). |
| `mandateAddress` | The rules' account on Solana. |
| `channel` | The payment channel's address. |
| `atlas` | The [full client](#the-full-client), for `topUp`, `revokeMandate` and `refundRemainder`. It broadcasts without asking. |

### `agent.pay(payment)`

Asks the gate, and pays only if it is allowed. Calls are queued, so two at once run one after the other. Returns a promise of a `PaymentResult`, described in the next section.

| Field | Type | Needed | Meaning |
| --- | --- | --- | --- |
| `amount` | `bigint` | yes | What this one payment costs, in base units. |
| `url` | `string` | yes | What it is for. It must match one of `resources`. |
| `approvalId` | `string` | no | From an earlier `denied` result, after the owner signed it. Use the same `amount` and `url`. |

A refused payment is a result, not an error. It throws only for a wrong call: an `amount` of 0 or less, an `approvalId` from somewhere else or for another amount or URL, or a channel that is closed.

### `createTestDollars(connection, owner, amount?)`

Creates a play token with 6 decimals and mints `amount` to `owner`. Broadcasts. Returns a promise of the mint address. It has no value.

| Argument | Type | Default |
| --- | --- | --- |
| `connection` | `Connection` | |
| `owner` | `Keypair` | |
| `amount` | `bigint` | `100_000_000n`, which is $100 |

## What a payment returns

Look at `result.status` first. `agent.pay` and `atlas.pay` give one of these:

| `status` | Meaning | Useful fields |
| --- | --- | --- |
| `paid` | The seller has the tokens. | `receipt`, `receiptVerifyPass`, `settleSignature`, `distributeSignature`, `payeeDelta`, `treasuryDelta`, `settled`, `payoutWatermark`, `escrowAmount`, `paymentId`, `anchor` or `anchorError` |
| `denied` | The gate said no. Nothing was signed. | `message`, `reason`, `approvalId`, `approvalExpiresAt` |
| `needs_top_up` | The deposit is too small for this payment. Nothing was signed. | `needed`, `remaining`, `deposit`, `settled`, `message` |
| `failed` | It stopped before or during sending. | `error` |
| `unknown` | It was sent, and the outcome is not known. Check the chain before you try again. | `error` |
| `simulated` | Only with `prepareOnly`: the settle transaction was tested, not sent. | `review`, `paymentId` |

`anchor` says where the receipt was stored on Solana: `rootPda`, `merkleRoot`, `leafCount`, `seq`, `signature` and `settlements`. If storing it failed, the payment still stands and `anchorError` says why.

Most results also have `broadcast`, which says whether a transaction was sent, and `stage`, the step it reached. A `denied` result also has `hasSignature: false`.

### Why a payment was denied

| `message` | Meaning | What to do |
| --- | --- | --- |
| `OwnerApprovalRequested` | The owner was asked. `reason` says why in plain words. | After the owner signs, pay again with `approvalId`. |
| `OwnerApprovalNotValid` | The owner has not signed yet, or the approval was used, expired or is for another payment. | Ask the owner, or start again without `approvalId`. |
| `MandateDeniedError` | It breaks a rule the owner cannot approve past, such as a URL that is not listed or the total. | Do not retry. |
| `EscalationRequiredError`, `BehaviourCheckBlocked` | It needs the owner, but the gate has no way to ask. | Set up owner approvals on the API. |
| `MandateNotOnChain`, `MandateAgentMismatch` | The rules are not on Solana, or name another agent. | Use the mandate you created for this agent. |
| `ChannelNotFound`, `RecipientIsNotChannelPayee`, `AssetIsNotChannelMint` | The channel does not fit this payment. | Use the channel opened for this seller and token. |

### `error`, when a payment failed

| Field | Meaning |
| --- | --- |
| `code` | One of the codes below. |
| `message` | What went wrong. |
| `nextAction` | What to do next. |
| `stage` | The step that failed. |
| `broadcast` | A transaction was sent. |
| `outcomeKnown` | `false` means you have to check the chain. |
| `fundsMayHaveMoved` | `true` means you must not simply try again. |
| `signature` | The transaction, when there is one. |

| `code` | Meaning |
| --- | --- |
| `CONFIG_INVALID` | A missing or wrong option, or steps called in the wrong order. |
| `NETWORK_MISMATCH` | The RPC server is not Solana Devnet. |
| `MANDATE_INVALID` | The rules on Solana are missing, cancelled, expired, for another agent or token, or the payment is above `maxPerPayment` or `maxTotal`. |
| `CHANNEL_INVALID` | The channel is missing, closed, or does not fit the seller, token or wallet. |
| `CHANNEL_FORBIDDEN` | A channel this package refuses to touch. |
| `SIGNER_MISMATCH` | The mandate's agent is not the channel's signer. |
| `VOUCHER_INVALID` | The amount is not above what is already settled, or the gate's answer does not check out. |
| `GATE_DENIED` | The gate refused, yet sent a signature. Treat it as a security problem. |
| `STALE_STATE` | The channel changed in between. Ask for a new voucher. |
| `SIMULATION_FAILED` | The test run of the transaction failed. Nothing was sent. |
| `APPROVAL_REQUIRED`, `APPROVAL_REJECTED` | The execution policy or `onApprove` stopped it. |
| `SUBMIT_FAILED` | It failed before or while sending, or a service could not be reached. |
| `OUTCOME_UNKNOWN` | It was sent, and the result could not be read. |
| `SETTLE_OK_DISTRIBUTE_FAILED` | The voucher is settled, and paying the seller failed. Retry only the distribute step. |

The types also list `INSUFFICIENT_ESCROW`, `WALLET_REJECTED` and `RECEIPT_FAILED`. Nothing returns them today.

`AtlasRailError` is an `Error` with the same details in `error.info`. `createAtlasRail` throws it for a wrong option, and `loadMandate`, `createMandate`, `revokeMandate`, `anchorRoot` and `anchorVouchers` throw it when the network is wrong.

## Run the gate and the signer

Import these from `atlasrails/local`. They are for testing on Devnet.

### `startLocalServices(options?)`

Runs both services in this process, on this machine only. Spending totals and approvals are kept in memory, so a restart forgets them.

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `dir` | `string` | `.atlasrails` | Where the test keys are kept. |
| `rpcUrl` | `string` | `SOLANA_RPC_URL`, then public Devnet | The Solana server the gate reads from. Mainnet is refused. |
| `port` | `number` | any free port | Port of the gate. |
| `signerPort` | `number` | any free port | Port of the signer. |
| `onOwnerMessage` | `(text, approvalId) => void` | none | Called with the message the owner would get. `approvalId` can be `null`. |

Returns a promise of `{ apiUrl, apiToken, signerUrl, signerToken, close() }`. Pass it as `services`. Call `close()` at the end, or the script keeps running. The tokens are new on every start.

### `approve({ id, apiUrl, owner })`

Signs one waiting payment. Returns a promise of nothing, and throws if the approval was not accepted.

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | `string` | The `approvalId` of the `denied` result. |
| `apiUrl` | `string` | `services.apiUrl`. |
| `owner` | `Keypair` | The owner's key, or the key of an approver the mandate lets approve. With `setupAgent` that is only the owner. |

An approval is for one exact payment, works once, and has to be signed within 10 minutes when you use `setupAgent`.

### `runOfflineDemo(out?)` and `runApprove(options)`

What `atlasrails demo` and `atlasrails approve` run. `out` receives each line of text, and defaults to `console.log`.

- `runOfflineDemo` returns a promise of `true` when every answer was the expected one.
- `runApprove` takes `{ id, keypair, api, yes, out? }`. `keypair` is a file path, and `api` can be `null`. It returns a promise of the exit code: `0` is fine, `1` is not approved, `2` is a key file or approval that could not be read.

### Calling the gate without this package

| Request | Body | Answer |
| --- | --- | --- |
| `GET /health` | | `{ status: 'ok' }` |
| `POST /v1/channel-voucher`, with `Authorization: Bearer <apiToken>` | `mandate`, `channelId`, `cumulativeAmount` (a string), `expiresAt`, `recipient`, `resourceUrl`, `asset`, `network`, `feePayer`, `approvalId?` | `signed: true` with the voucher, or `signed: false` with `message` and `reason` |
| `GET /v1/owner-approvals/<id>` | | The payment, the exact `message` to sign, and the `signers` who may sign it |
| `POST /v1/owner-approvals/<id>/signature` | `{ scheme: 'ed25519', signer, signature }` in base58 | The new `status` |

## Keys and connection

Key files hold a secret key as a JSON list of 64 numbers, the format of the Solana CLI. Keep them out of git.

| Function | What it does | Returns |
| --- | --- | --- |
| `init({ path })` | Creates a key file if there is none. Never overwrites. | `{ publicKey, created }` |
| `load({ path })` | Reads the address of a key file. | `{ publicKey }` |
| `keypair({ path })` | Reads the whole key, so you can sign. Do not log it. | `Keypair` |
| `keypairWallet({ path })` | A wallet that can sign but does not show its secret. | `WalletSigner`: `{ publicKey, signTransaction }` |
| `connect({ path, rpcUrl? })` | A Devnet connection for that key. It waits up to a minute when the server says "too many requests". Without `rpcUrl` it uses `SOLANA_RPC_URL`, and throws if that is missing. | `{ connection, publicKey }` |
| `signerAgent({ signerUrl, mandateId, token?, fetch? })` | Creates the agent's key inside the signer, or finds the one it has for this mandate id. | A promise of `{ publicKey, signMessage, signCreateMandate }` |

To pay from a browser wallet, make an object with the shape of `WalletSigner`. Any wallet that can sign a transaction fits.

`new LocalEd25519Signer(seed)` is an in-memory key for signing mandates in tests. `seed` is 32 bytes, or a 64-byte Solana secret key. `LocalEd25519Signer.generate()` makes a random one. It has `publicKey` and `signMessage(message)`.

`new Web3ChainClient(connection)` is the chain reader that `verifyReceipt` and `provePayment` need. `Web3ChainClient.fromUrl(rpcUrl?)` makes one from an address. Mainnet is refused.

| `Web3ChainClient` method | Returns a promise of |
| --- | --- |
| `getBalanceLamports(address)` | SOL balance in lamports, `bigint` |
| `getTokenBalance(owner, mint)` | Token balance in base units, `0n` when there is no account |
| `getMintInfo(mint)` | `{ decimals, tokenProgram }` or `null` |
| `getTransactionSummary(signature)` | What a transaction did, or `null` |
| `getTransactionMessage(signature)` | `{ messageHash, err }` or `null` |
| `signaturesForAddress(address, limit)` | A list of `{ signature, blockTime }` |
| `getLatestBlockhash()` | `{ blockhash, lastValidBlockHeight }` |
| `isBlockhashValid(blockhash)` | `boolean` |
| `simulate(transactionBase64)` | The result of a test run |
| `sendAndConfirm(signedTransactionBase64)` | The signature. Broadcasts. |
| `requestAirdrop(address, lamports)` | Nothing. Public Devnet usually refuses it, so use the faucet. |

## The full client

### `createAtlasRail(config)`

`setupAgent` builds one of these for you as `agent.atlas`. Make your own when you want to approve each transaction, or to use a mandate and a channel you already have. Sends nothing by itself.

| Option | Type | Needed | Meaning |
| --- | --- | --- | --- |
| `apiUrl` | `string` | yes | Where the gate runs. |
| `apiToken` | `string` | no | The gate's token. Default `ATLAS_VOUCHER_TOKEN`. |
| `connection` | `Connection` | yes | A Devnet connection. |
| `wallet` | `WalletSigner` | yes | Pays the fees and owns the deposit, for example `keypairWallet({ path })`. |
| `execution` | `ExecutionPolicy` | yes | `'prepareOnly'`, `'requireApproval'` or `'autoExecute'`. See below. |
| `onApprove` | `(review) => Promise<boolean>` | with `requireApproval` | Return `true` to send the transaction in `review`. |
| `gate` | `Keypair` | no | Signs receipts and stores them on Solana. Without it, receipts are signed by a throw-away key and are not stored. |
| `requireOnChainMandate` | `boolean` | no | Default `true`: every payment needs `mandateAddress`. |
| `expectedGenesis` | `string` | no | For a local validator only. |
| `mandateProgramId` | `string` | no | Default: the program on Devnet. |
| `fetch` | `typeof fetch` | no | Replaces `fetch` for the whole process. |
| `agent` | `Keypair` | no | Tests only. With `gate`, vouchers are signed in this process and the gate service is not asked. |

| `execution` | What happens |
| --- | --- |
| `prepareOnly` | Payments are built and tested, never sent. |
| `requireApproval` | `onApprove` is asked before each payment transaction. |
| `autoExecute` | Payments are sent when the test run succeeds. |

The policy covers payments and storing receipts after them. `createMandate`, `revokeMandate`, `anchorRoot`, `openChannel`, `topUp` and `refundRemainder` follow their own `submit` instead, and send nothing without `submit: true`.

Use one gate per process. The client puts `apiUrl` and `apiToken` in `process.env` when it asks for a voucher.

The `review` that `onApprove` gets has `stage` (`settle`, `distribute` or `anchor`), `effect` in plain words, `channel`, `feeLamports`, `requiredSigners`, `simulation` (`err`, `logs`, `unitsConsumed`), `instructionSummary` (each `programId` and `dataHex`), `reviewId` and `approvalToken`.

### All methods

Every method returns a promise. `atlas.execution` is the policy you chose.

| Method | What it does | Sends |
| --- | --- | --- |
| `pay(request)` | The whole payment, and stores the receipt on Solana. | by policy |
| `requestPayment(request)` | Only asks the gate for a voucher. | never |
| `prepareSettlement(paymentId)` | Builds and tests the settle transaction. | never |
| `executeSettlement(paymentId, { approval })` | Sends it. | by policy |
| `prepareDistribution(paymentId)` | Builds and tests the transaction that pays the seller. | never |
| `executeDistribution(paymentId, { approval })` | Sends it. | by policy |
| `anchorVouchers(mandatePda)` | Stores the receipts that are not on Solana yet. `pay` already does this. | yes |
| `createMandate(call)` | Writes the rules to Solana. | with `submit` |
| `loadMandate(address)` | Reads the rules from Solana. | never |
| `revokeMandate(call)` | Cancels the rules. This cannot be undone. | with `submit` |
| `anchorRoot(call)` | Stores a root you computed yourself. | with `submit` |
| `openChannel(call)` | Opens a channel and locks the deposit. | with `submit` |
| `topUp(call)` | Adds to the deposit. Only the owner's wallet can. | with `submit` |
| `refundRemainder(call)` | Closes the channel and returns what is left. | with `submit` |

### `pay(request)` and `requestPayment(request)`

| Field | Type | Needed | Meaning |
| --- | --- | --- | --- |
| `mandate` | `AgentMandate` | yes | The signed rules, for example `agent.mandate`. |
| `mandateAddress` | `string` | unless `requireOnChainMandate` is `false` | The rules' account on Solana. Settling always needs it. |
| `channel` | `string` | yes | The channel to pay from. |
| `recipient` | `string` | yes | The seller. It must be the channel's seller. |
| `mint` | `string` | yes | The channel's token. |
| `amount` | `bigint` | yes | **The running total of the channel**: what is already settled plus this payment. `agent.pay` does this sum for you. |
| `resourceUrl` | `string` | yes | What it is for. |
| `network` | `string` | yes | Always `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1`, which is Devnet. |
| `expiresAt` | `number` | yes | When the voucher expires, in Unix seconds. |
| `approvalId` | `string` | no | The owner's approval. Repeat every other field exactly, `expiresAt` included. |
| `feePayer` | `string \| null` | no | Default: the wallet's address. |
| `chainSettled` | `bigint` | no | Default: read from the channel. The gate reads it again itself. |

`requestPayment` returns `denied`, `needs_top_up`, `failed`, or `voucher_ready` with `paymentId`, `amount`, `deltaAmount`, `messageHash`, `authorizedSigner`, `voucherBytes`, `signatureVerified` and `decision`. A voucher counts against the limits once it is signed, even if you never settle it.

### The four payment steps

Pass the `paymentId` from `requestPayment`. It lives in this client's memory. With `requireApproval`, the two execute calls also need `{ approval: 'settle' }` or `{ approval: 'distribute' }`.

| Call | Returns |
| --- | --- |
| `prepareSettlement`, `prepareDistribution` | `simulated` with `prepareOnly`, otherwise `awaiting_approval`. Both have `review`. |
| `executeSettlement` | `partial`: the voucher is recorded and the seller is not paid yet. It has `settleSignature`, `settledBefore`, `settledAfter`, `receipt` and `receiptVerifyPass`. |
| `executeDistribution` | `paid`, as in [What a payment returns](#what-a-payment-returns). |

Each can also return `failed`, and the execute calls `unknown`.

### `createMandate(call)`

| Field | Type | Meaning |
| --- | --- | --- |
| `owner`, `approver` | `Keypair` | Two different keys. Both sign. The owner pays the fee and rent. |
| `agent` | `Keypair` or the result of `signerAgent()` | A third key. Use `signerAgent()` outside tests. |
| `mandateHash` | `Uint8Array` | 32 bytes: `Buffer.from(hashMandate(mandate), 'hex')`. |
| `gateAuthority` | `string` | The address that may store receipts for these rules. |
| `mint` | `string` | The token. |
| `maxPerPayment`, `maxPerWindow`, `maxTotal`, `escalationThreshold` | `bigint` | The same numbers as in the document. |
| `windowSeconds`, `notBefore`, `expiresAt` | `bigint` | Seconds. |
| `submit` | `boolean` | Send it. |

This package's `createMandate` function, without `atlas.`, is something else: it makes [the document](#rules-as-a-document).

`createMandate`, `revokeMandate` and `anchorRoot` return `prepared` with `mandatePda` and `transactionBase64`, or `confirmed` with `mandatePda`, `signature` and `account`. They throw when the transaction fails.

### `loadMandate(address)`

Returns `address`, `programId`, `active`, `account` (the fields below) and `export` (the same as plain JSON). Throws when there is no mandate at that address.

`account` has `mandateHash`, `owner`, `approver`, `agent`, `gateAuthority`, `mint`, `maxPerPayment`, `maxPerWindow`, `windowSeconds`, `maxTotal`, `escalationThreshold`, `notBefore`, `expiresAt`, `createdAt`, `revoked`, `revokedAt`, `revokedBy`, `nextRootSeq` and `bump`. Sellers and URLs are not on Solana. They are only in the document.

### `revokeMandate(call)`

| Field | Type | Needed | Meaning |
| --- | --- | --- | --- |
| `mandatePda` | `string` | yes | The rules' account. |
| `authority` | `Keypair` | yes | The owner or the approver. |
| `submit` | `boolean` | | Send it. |
| `channel` | `string` | no | Also close this channel, so a voucher that is already signed cannot be used. |
| `payee` | `Keypair` | no | The seller's key. With it the channel closes at once. Without it, the seller can still claim signed vouchers until the grace time ends. |

With `channel`, the result also has `settleBlocked`, and `requestCloseSignature` or `closeError`.

### `openChannel(call)`

| Field | Type | Needed | Meaning |
| --- | --- | --- | --- |
| `payee` | `string` | yes | The seller. It cannot be changed later. |
| `mint` | `string` | yes | The token. The wallet must hold at least `deposit` of it. |
| `agent` | `string` | yes | The agent's address, the one in the mandate. |
| `deposit` | `bigint` | yes | What to lock. |
| `graceSeconds` | `number` | yes | 1 or more. Use 900 or more if an x402 facilitator will use the channel. It cannot be shortened later. |
| `salt` | `bigint` | no | Makes the address unique. Default: the current time. |
| `submit` | `boolean` | | Send it. |

Returns `prepared` with `channel`, `escrow`, `transactionBase64` and `graceSeconds`, or `confirmed` with `channel`, `escrow`, `deposit`, `openSignature` and `graceSeconds`, or `failed`.

### `topUp({ channel, amount, submit })`

`amount` is a `bigint` to add, at least `needed` from the `needs_top_up` result. Returns `prepared` with `transactionBase64`, or `confirmed` with `signature`, `depositBefore` and `depositAfter`, or `failed`. If `error.fundsMayHaveMoved` is `true`, read the channel before you try again.

### `refundRemainder({ channel, payee, submit })`

Returns the deposit minus what was settled. `payee` is the seller's `Keypair` and is optional. With it, the money comes back at once. Without it, the grace time has to pass first. Call it again until it says `reclaimed`.

| `status` | Meaning |
| --- | --- |
| `prepared` | Nothing was sent. `steps` lists what would happen. |
| `closing` | The grace time has started. Call again after `graceEndsAt`. |
| `waiting` | The grace time is still running, until `graceEndsAt`. |
| `rent_pending` | The tokens are back. The account's rent can be collected after slot `reclaimAfterSlot`, about 10 minutes after opening. |
| `reclaimed` | Everything is back. `rentLamports` is the SOL returned. |
| `refunded` | The tokens are back, and the account is in another state. Has `payerDelta` and `escrowAmount`. |
| `closed` | There was nothing left to do. |
| `failed` | See `error`. |

Results that sent something have `signatures`, except `closing`, which has `requestCloseSignature`.

### `anchorVouchers(mandatePda)` and `anchorRoot(call)`

`anchorVouchers` returns `anchored` with `rootPda`, `merkleRoot`, `leafCount`, `seq`, `signature` and `settlements`, or `empty` when there is nothing to store, or `failed`. It needs `gate`.

`anchorRoot` takes `mandatePda`, `gate` (the `Keypair` behind `gateAuthority`), `merkleRoot`, `leafCount`, `batchHeader`, `batchFileHash` and `submit`. The three hashes are 32 bytes each. Most people never need it.

## Receipts

### `verifyReceipt(receipt, options?)`

Checks a receipt from scratch. Returns a promise of `{ pass, checks }`. Each check has `id`, `title`, `status` (`PASS`, `FAIL` or `SKIP`) and `message`. `pass` is `true` when nothing failed, and **a skipped check does not fail**, so pass `chain` when you need the answer from Solana.

| Option | Type | Meaning |
| --- | --- | --- |
| `trustedInstanceKeys` | `string[]` | The addresses whose receipts you accept, such as your `receiptKey`. Without it the receipt fails. |
| `chain` | `Web3ChainClient` | Lets it check Solana. Without it those checks are skipped. |
| `checkSettlementOnChain` | `boolean` | Default `true` when `chain` is given. |
| `requireAnchor` | `boolean` | Fail when the receipt is not stored on Solana yet. Default: skip that check. |
| `untrusted` | `boolean` | Accept any key, to look at a receipt you do not trust yet. |
| `programId` | `string` | Default: the mandate program on Devnet. |

It does not throw for a bad receipt. It returns `pass: false`.

### `provePayment(txSignature, options)`

Starts from a transaction instead of a receipt. It reads the receipt's id from the transaction's memo, loads that receipt and checks it.

**Payments made with `pay` carry no memo, so this returns `NO_PROOF` for them.** Use `verifyReceipt` for those. `provePayment` is for x402 payments that have an Atlas Rail memo.

| Option | Type | Needed | Meaning |
| --- | --- | --- | --- |
| `chain` | `Web3ChainClient` | yes | Reads the transaction. |
| `loadReceipt` | `(receiptId) => Promise<receipt \| null>` | yes | Finds a receipt by id, in a file or a store. |
| `loadMandateState` | `(mandateHash) => Promise<{ revoked, revokedAt } \| null>` | no | Lets it check whether the rules were cancelled before the payment. |
| `trustedInstanceKeys`, `untrusted`, `programId` | | no | As in `verifyReceipt`. |

Returns a promise with `verdict`: `PROVEN`, `INVALID`, `NO_PROOF` or `NOT_FOUND`, and a `reason`. The first two also have `receipt`, `verification` and `facts`.

## Rules as a document

The mandate document holds everything the gate checks. `setupAgent` writes it for you.

### `createMandate(input)`

Checks the input and returns an unsigned `AgentMandate`. Throws when a field is wrong. Amounts here are strings of base units.

| Field | Meaning |
| --- | --- |
| `issuer` | `{ organizationId, name }` |
| `agent` | `{ publicKey, label }` |
| `scope.allowedNetworks` | `['solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1']` |
| `scope.allowedAssets` | Token mints, up to 16. |
| `scope.allowedPayTo` | Sellers, up to 256. |
| `scope.allowedResources` | URLs, exact or ending in `/*`, up to 256. |
| `scope.limits` | `{ mint, maxPerPayment, maxPerWindow, windowSeconds, maxTotal }`. `windowSeconds` is a number from 60 to 31536000. |
| `scope.priceLimits` | `[]`, or entries of `{ resource, expectedPriceBaseUnits, tolerancePct, hardMaxBaseUnits }`. Above the tolerance the owner is asked. Above the hard maximum it is denied. |
| `escalation.thresholdBaseUnits` | Above this the owner is asked. |
| `escalation.approverRoles` | Who may approve: `'OWNER'`, `'ADMIN'`, `'APPROVER'`. |
| `escalation.resources` | URLs outside `allowedResources` that the owner may still approve. |
| `escalation.approvalTtlSeconds` | How long the owner has, from 30 to 86400. |
| `delegation` | Optional: `{ requiredApprovals }`, from 1 to 5. Default 1. |
| `notBefore`, `expiresAt` | Unix seconds, as numbers. |
| `id`, `nonce` | Optional. Random by default. |

### `signMandate(mandate, { role, signer })`

Returns a promise of a new mandate with one more signature. Sign in this order: `'OWNER'`, then one or more `'APPROVER'`, then `'AGENT'`. Each needs a different key, and the agent's must be the one the mandate names. Throws otherwise. `signer` is a `LocalEd25519Signer` or the result of `signerAgent()`.

### `hashMandate(mandate)`

Returns the SHA-256 of the rules as 64 hex characters. Signatures do not change it. This is the hash that goes on Solana.

## Rules on Solana

`atlas.createMandate`, `atlas.revokeMandate` and `atlas.loadMandate` are the easy way. These are the pieces under them, for when you build or sign transactions somewhere else.

| Function | What it does | Returns |
| --- | --- | --- |
| `findMandatePda(programId, mandateHash)` | Works out the address of a mandate. `mandateHash` is 32 bytes. | `{ address, bump }` |
| `loadMandate(connection, address, { programId?, nowSeconds?, offChain? }?)` | As `atlas.loadMandate`, without the network check. | a promise of `LoadMandateResult` |
| `loadMandateAccount(connection, mandatePda, programId?)` | Reads only the account. Throws when it is missing. | a promise of `MandateAccountOnChain` |
| `isMandateAccountActive(account, nowSeconds?)` | Not cancelled, started, and not expired. | `boolean` |
| `exportMandateAccountJson(mandatePda, account, { programId?, offChain?, txSignature? }?)` | The account as plain JSON. | `OnChainMandateExport` |
| `assertMandateActiveForPayment(loaded)` | Throws when the mandate cannot be used now. | nothing |
| `assertPaymentAgainstOnChainMandate(loaded, { agentPublicKey, mint, deltaAmount })` | Also checks the agent, the token, and the amount against `maxPerPayment` and `maxTotal`. | nothing |
| `runCreateMandate(connection, call, programId?)` | As `atlas.createMandate`, without the network check. | a promise of `MandateInstructionResult` |
| `runRevokeMandate(connection, call, programId?)` | As `atlas.revokeMandate`, but ignores `channel` and `payee`. | the same |
| `runAnchorRoot(connection, call, programId?)` | As `atlas.anchorRoot`. | the same |
| `prepareCreateMandateInstruction(input)` | Builds the unsigned transaction. | `{ programId, mandatePda, transactionBase64, broadcast: false }` |
| `prepareRevokeMandateInstruction(input)` | The same for cancelling. | the same |
| `prepareAnchorRootInstruction(input)` | The same for storing a root. | the same |
| `buildCreateMandateTransaction(params)` | Like the `prepare` function. `programId` is required. | the transaction as base64 |
| `buildRevokeMandateTransaction(params)` | The same for cancelling. | the same |
| `buildAnchorRootTransaction(params)` | The same for storing a root. | the same |

The inputs of the `prepare` and `build` functions use addresses as strings, not keys, and need a `recentBlockhash`:

| For | Fields |
| --- | --- |
| Creating | `owner`, `approver`, `agent`, `mandateHash`, `gateAuthority`, `mint`, `maxPerPayment`, `maxPerWindow`, `windowSeconds`, `maxTotal`, `escalationThreshold`, `notBefore`, `expiresAt`, `recentBlockhash`, `programId` |
| Cancelling | `mandatePda`, `authority`, `recentBlockhash`, `programId` |
| Storing a root | `mandatePda`, `gateAuthority`, `seq`, `merkleRoot`, `leafCount`, `batchHeader`, `batchFileHash`, `recentBlockhash`, `programId` |

`DEFAULT_MANDATE_PROGRAM_ID` is the mandate program on Devnet: `CnGoTE5Bxc8MFGaeK5LDv5uAZ7pNiktMunYy8JZcLY4k`.

## Script helpers

**These do not complete a payment today. Use `setupAgent`.** In 0.3.1 `beginPayment` stops with `recipient is not defined`. Past that, the gate refuses the voucher with `MandateNotOnChain`, because these helpers never write the mandate to Solana. `loadEnv`, `importFunder` and `mandatePayment` work on their own.

This is the older path, one function per step, from [`agent-payment.ts`](https://github.com/Rime504/atlas-rail/blob/master/examples/atlasrails-pay/agent-payment.ts). Call them in this order, and pass the same `session` to each. They throw when something fails.

| Function | What it does | Returns (a promise, unless noted) |
| --- | --- | --- |
| `loadEnv({ path })` | Reads a `.env` file into `process.env`. Variables that are already set stay. | the values, not a promise |
| `importFunder({ path, envFile })` | Copies `DEMO_FUNDER_SECRET_KEY` from `envFile` to the key file at `path`. **It replaces a different key that is there.** | `{ publicKey, created }`, not a promise |
| `mandatePayment(payment)` | Only checks the fields below. | the fields without `path` and `envFile`, not a promise |
| `beginPayment(payment)` | Checks the fields and starts a session. | `PaymentSession` |
| `createVoucherKey(session)` | Creates the agent's key in the signer. | `{ mandateId, publicKey }` |
| `createDemoMint(session)` | Creates a play token. | `{ mint }` |
| `fundChannel(session, mint, wallet?)` | Uses a token you already have instead, and opens the channel. Replaces `createDemoMint` and `depositUpfront`. | `{ channel, deposit, openSignature, ataSignature? }` |
| `attachFundedChannel(session, expected)` | Uses a channel that is already open. `expected` is `{ channel, escrow, mint, payer, payee, authorizedSigner }`. | the channel's state |
| `buildSignedMandate(session)` | Writes and signs the rules. Needs a mint and the agent's key. | `{ mandateId, publicKey, mint }` |
| `depositUpfront(session)` | Opens the channel with the deposit. | `{ channel, deposit, openSignature }` |
| `createVoucher(session)` | Checks that `deniedRecipient` is refused, then asks for the real voucher. | `{ signed, messageHash }` |
| `settleChannel(session)` | Records the voucher on Solana. | `{ settleSignature, receiptId }` |
| `payPayee(session)` | Pays the seller. | `{ distributeSignature, payeeReceived }` |
| `withdrawRemainder(session)` | Closes the channel and returns the rest. | `{ withdrawSignature, payerRemainder }` |
| `createMandateAndTransfer(payment)` | All of it, from `beginPayment` to `withdrawRemainder`, with a play token. | `{ publicKey }` |

`payment` is a `MandatePayment`. Every field is needed, and amounts are strings:

| Field | Meaning |
| --- | --- |
| `path`, `envFile` | The key file of the paying wallet, and the `.env` file with its secret. |
| `payeePath` | The seller's key file. |
| `organizationId`, `issuerName` | Your name on the mandate. |
| `resource`, `resourceUrl` | The URL pattern the rules allow, and the URL of this payment. |
| `deposit`, `settled` | What to lock, and what to pay. `settled` cannot be above `deposit`. |
| `maxPerPayment`, `maxPerWindow`, `windowSeconds`, `maxTotal` | The limits. |
| `thresholdBaseUnits`, `approvalTtlSeconds`, `requiredApprovals` | Above which amount the owner is asked, how long they have, and how many approvers sign the rules. |
| `notBefore`, `expiresAt`, `voucherExpiresAt` | Unix seconds. |
| `graceSeconds`, `salt` | As in `openChannel`. `salt` is a string. |
| `network` | `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` |
| `deniedRecipient` | An address the rules do not allow, used for the refusal check. |
| `ownerSeed`, `approverSeed`, `instanceSeed` | Three test keys, each 64 hex characters. |
| `apiUrl`, `signerUrl`, `rpcUrl` | Where the gate, the signer and Solana are. |

[MANUAL.md](./MANUAL.md) lists the environment variable for each field.

## Other imports

### `atlasrails/fund`

Pieces for a page where a person funds a channel from their own wallet.

| Function | What it does |
| --- | --- |
| `fundingPreview(connection, { mint, payer, recipient })` | Looks up the token accounts and balance before anything is signed. |
| `quoteAtaFunding(connection, options)` | The cost of creating missing token accounts. |
| `fundAccounts(session, mint, wallet)` | Creates the missing token accounts. Broadcasts. |
| `prepareChannelOpen(session)` | Builds and tests the transaction that opens the channel. |
| `submitPreparedOpen(session, prepared)` | Sends it. |
| `fundChannel(session, mint, wallet?)` | `fundAccounts` and the open in one call. Broadcasts. |
| `priorityFeeLamports(units, microLamports)`, `ataComputeUnitLimit(ataCount)`, `ataTransactionFeeLamports(ataCount)`, `openComputeUnitLimit()`, `openTransactionFeeLamports()` | Fee sums, as numbers. |

Constants: `ATA_PRIORITY_PRICE_MICROLAMPORTS`, `ATA_FEE_CAP_LAMPORTS`, `SIGNATURE_FEE_LAMPORTS`, `SIMULATED_ATA_CREATE_UNITS`, `SIMULATED_BUDGET_UNITS`, `OPEN_FEE_CAP_LAMPORTS`, `SIMULATED_OPEN_UNITS`.

### `atlasrails/channel`

Reading a channel account, and the single instructions of the payment-channels program. They send nothing.

| Function | What it does |
| --- | --- |
| `readCloseState(data)` | Decodes a channel account: `status`, `deposit`, `settled`, `payer`, `payee`, `mint`, `gracePeriod`, `closureStartedAt`, `payerWithdrawnAt`, `rentPayer`, `openSlot`. Status 0 is open, 1 sealed, 2 closing, 3 paid out. |
| `refundPlan(state, now, payeePresent, slot?)` | Which steps `refundRemainder` would take now. |
| `regularSettleAllowed(status)` | Whether a voucher can still be settled the normal way. |
| `revokeSettleBlock(state, wallet)`, `revokeChannelStep(state, wallet, payeeKey)` | What `revokeMandate` would do to the channel. |
| `assertGraceSeconds(graceSeconds)`, `assertFacilitatorGrace(graceSeconds)` | Throw when the grace time is too short: under 1, or under 900. |
| `buildTopUpInstruction(input)`, `buildSettleAndSealInstruction(payee, channel)`, `buildRequestCloseInstruction(payer, channel)`, `buildSealInstruction(channel)`, `buildWithdrawPayerInstruction(input)`, `buildCloseEscrowInstruction(input)`, `buildReclaimInstruction(channel, rentPayer)` | Each builds one `TransactionInstruction`. Addresses are `PublicKey`s. |
| `citeMandateOnSignatureCheck(instruction, mandate)` | Adds the mandate's address to the signature check, so the payment can be found from it. |

Constants: `PAYMENT_PROGRAM_ID`, `INSTRUCTIONS_SYSVAR`, `TOKEN_PROGRAM_ID`, `MIN_GRACE_SECONDS`, `FACILITATOR_MIN_GRACE_SECONDS`, `OPEN_SLOT_WINDOW`.

### Saved evidence

`verifySavedE2eEvidence(connection, path)` compares a saved report of a Devnet run with Solana, and `loadSavedE2eEvidence(path)` only reads the file. The reports are in the repository, not in the package. `EVIDENCE_CHANNEL` is the channel of that run, `RECOVERY_CHANNEL` is a channel this package refuses to touch, and `DEVNET_GENESIS` is Devnet's genesis hash.
