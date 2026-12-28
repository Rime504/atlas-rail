#!/usr/bin/env node
import { runApprove } from './approve';
import { runProveTx } from './prove';
import { runTopUp } from './top-up';
import { readPostQuantumKey, runVerify, runVerifyMandate } from './verify';

const USAGE = `atlas — verify Atlas Rail agent-payment evidence

Usage:
  atlas verify <receipt.json> [options]     Verify a bound receipt
  atlas verify --tx <signature> [options]   Prove a devnet payment from its transaction alone:
                                            memo -> published receipt -> every check
  atlas mandate <mandate.json>              Verify a mandate's delegation chain
  atlas top-up --channel <address> --amount <base units> --keypair <owner.json> [--yes]
                                            Owner only: add funds to a channel that paused with needs_top_up.
                                            Without --yes it shows the plan and sends nothing.
  atlas approve <approval id> --keypair <owner.json> [--api <url>] [--yes]
                                            Owner or approver: sign one over-limit payment with your key.
                                            Without --yes it shows the exact text and signs nothing.

Options for verify:
  --rpc <url>            Solana devnet RPC (default: $SOLANA_RPC_URL or https://api.devnet.solana.com)
  --offline              Do not contact any RPC; on-chain checks are reported as SKIP
  --trusted-key <pubkey> Pin an Atlas Rail instance key (repeatable). Required unless --untrusted.
  --trusted-pq-key <key> Require a post-quantum (ML-DSA-44) co-signature by this key: base64, or a file
                         holding it (repeatable). See docs/post-quantum.md.
  --untrusted            Check the signature against the key in the receipt and label the result untrusted.
  --check-settlement     Also read the settlement transaction and confirm it matches the offer
  --require-anchor       Fail (instead of skip) if the receipt is not yet anchored
  --store <url>          Receipt store for --tx (default: $ATLAS_RECEIPT_STORE or https://atlas-rail-playground.vercel.app)
  --json                 Machine-readable output
  --no-color             Disable colours

Exit codes: 0 PASS · 1 FAIL · 2 usage or I/O error

Mainnet endpoints are refused: Atlas Rail v1 is devnet only.`;

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (!command || command === '--help' || command === '-h') {
    console.log(USAGE);
    return command ? 0 : 2;
  }

  const trustedKeys: string[] = [];
  const trustedPqKeys: string[] = [];
  const positional: string[] = [];
  let rpc: string | null = null;
  let tx: string | null = null;
  let store: string | null = null;
  let channel: string | null = null;
  let amount: string | null = null;
  let keypair: string | null = null;
  let genesis: string | null = null;
  let api: string | null = null;
  let yes = false;
  let offline = false;
  let checkSettlement = false;
  let requireAnchor = false;
  let untrusted = false;
  let json = false;
  let color = process.stdout.isTTY === true && !process.env.NO_COLOR;

  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === '--rpc') rpc = rest[++i] ?? null;
    else if (arg === '--tx') tx = rest[++i] ?? null;
    else if (arg === '--store') store = rest[++i] ?? null;
    else if (arg === '--channel') channel = rest[++i] ?? null;
    else if (arg === '--amount') amount = rest[++i] ?? null;
    else if (arg === '--keypair') keypair = rest[++i] ?? null;
    else if (arg === '--genesis') genesis = rest[++i] ?? null;
    else if (arg === '--api') api = rest[++i] ?? null;
    else if (arg === '--yes') yes = true;
    else if (arg === '--trusted-key') {
      const key = rest[++i];
      if (key) trustedKeys.push(key);
    } else if (arg === '--trusted-pq-key') {
      try {
        trustedPqKeys.push(readPostQuantumKey(rest[++i] ?? ''));
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        return 2;
      }
    } else if (arg === '--untrusted') untrusted = true;
    else if (arg === '--offline') offline = true;
    else if (arg === '--check-settlement') checkSettlement = true;
    else if (arg === '--require-anchor') requireAnchor = true;
    else if (arg === '--json') json = true;
    else if (arg === '--no-color') color = false;
    else if (arg === '--color') color = true;
    else if (arg.startsWith('--')) {
      console.error(`Unknown option ${arg}\n\n${USAGE}`);
      return 2;
    } else positional.push(arg);
  }

  if (command === 'top-up') {
    if (!channel || !amount || !keypair) {
      console.error(`top-up needs --channel, --amount and --keypair\n\n${USAGE}`);
      return 2;
    }
    return runTopUp({ channel, amount, keypair, rpc, genesis, yes });
  }

  if (command === 'approve') {
    if (!positional[0] || !keypair) {
      console.error(`approve needs an approval id and --keypair\n\n${USAGE}`);
      return 2;
    }
    return runApprove({ id: positional[0], keypair, api, yes });
  }

  if (command === 'verify' && tx) {
    return runProveTx({ txSignature: tx, rpc, store, trustedKeys, trustedPqKeys, json, color });
  }

  const file = positional[0];
  if (!file) {
    console.error(`Missing file argument\n\n${USAGE}`);
    return 2;
  }

  if (command === 'verify') {
    return runVerify({ file, rpc, offline, trustedKeys, trustedPqKeys, untrusted, checkSettlement, requireAnchor, json, color });
  }
  if (command === 'mandate') {
    return runVerifyMandate(file, color);
  }
  console.error(`Unknown command ${command}\n\n${USAGE}`);
  return 2;
}

// Setting `process.exitCode` and letting Node drain its own event loop (rather than forcing
// `process.exit()` immediately after the last await) avoids a Windows-only crash
// (`Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)`) seen when `--check-settlement`
// leaves an in-flight devnet RPC request's underlying handle mid-teardown at exit time.
main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 2;
  },
);
