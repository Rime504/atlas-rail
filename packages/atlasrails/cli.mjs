#!/usr/bin/env node
// The `atlasrails` command. Devnet only.
import { copyFileSync, constants, existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HELP = `atlasrails: rules for what an AI agent may pay. Solana Devnet only.

  atlasrails demo            See it decide 5 payments. No wallet, no money, a few seconds.
  atlasrails init            Write first-payment.mjs here: a first Devnet payment you can edit.
  atlasrails dev             Run the gate and the signer on this machine, for your own agent.
  atlasrails agent           Set rules for an assistant such as Claude, and let it pay through MCP.
      --ask-above <dollars>    the owner signs above this, default 1.00
      --max <dollars>          never more in one payment, default 5.00
      --per-day <dollars>      never more in total, default 10.00
      --pay-to <address>       the one seller, default a test seller
      --resource <pattern>     what it may pay for, default https://shop.example/api/*
      --rpc <url>              your own Devnet RPC address
  atlasrails mcp             The MCP server. Your assistant starts this, not you.
      --dir <folder>           where \`atlasrails agent\` keeps its files, default .atlasrails
  atlasrails approve <id>    Sign one payment that is waiting for the owner.
      --keypair <file>         owner key, default .atlasrails/owner.json
      --api <url>              gate address, default http://127.0.0.1:3001
      --yes                    sign it; without this you only see what would be signed
`;

const [command, ...args] = process.argv.slice(2);
const flag = (name) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};

// A Solana dependency warns on load when its optional native code is not built. It is harmless.
const warn = console.warn;
console.warn = (...line) => { if (!String(line[0]).startsWith('bigint: Failed to load bindings')) warn(...line); };

try {
  if (command === 'demo') {
    const { runOfflineDemo } = await import('atlasrails/local');
    const ok = await runOfflineDemo();
    console.log(ok
      ? '\nThis was the real gate and signer, with a pretend Solana. No money moved.\nNext, a real test payment:  npx atlasrails init'
      : '\nSomething did not behave as expected. Please report it: https://github.com/Rime504/atlas-rail/issues');
    process.exitCode = ok ? 0 : 1;
  } else if (command === 'init') {
    if (existsSync('first-payment.mjs')) throw new Error('first-payment.mjs already exists here. Nothing was changed.');
    copyFileSync(fileURLToPath(new URL('./examples/first-payment.mjs', import.meta.url)), 'first-payment.mjs', constants.COPYFILE_EXCL);
    console.log('Wrote first-payment.mjs. Run it with:  node first-payment.mjs');
  } else if (command === 'dev') {
    const { startLocalServices } = await import('atlasrails/local');
    const services = await startLocalServices({
      port: 3001,
      signerPort: 3012,
      onOwnerMessage: (text) => console.log(`\n${text}\n`),
    });
    console.log(`The gate and the signer are running. Give your agent these:

ATLAS_API_URL=${services.apiUrl}
ATLAS_VOUCHER_TOKEN=${services.apiToken}
ATLAS_SIGNER_URL=${services.signerUrl}
ATLAS_SIGNER_TOKEN=${services.signerToken}

For testing only: spending totals are forgotten when this stops. Ctrl+C to stop.`);
    const stop = () => void services.close().then(() => process.exit(0));
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  } else if (command === 'agent') {
    const { runAgent } = await import('./agent.mjs');
    const close = await runAgent(flag);
    const stop = () => void close().then(() => process.exit(0));
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  } else if (command === 'mcp') {
    // stdout belongs to the MCP messages: print nothing here.
    const { runMcpServer } = await import('./dist/mcp.js');
    const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
    await runMcpServer(join(resolve(flag('--dir') ?? '.atlasrails'), 'agent.json'), version);
  } else if (command === 'approve') {
    if (!args[0] || args[0].startsWith('--')) throw new Error('Which payment? Use: atlasrails approve <id>');
    const { runApprove } = await import('atlasrails/local');
    process.exitCode = await runApprove({ id: args[0], keypair: flag('--keypair') ?? '.atlasrails/owner.json', api: flag('--api') ?? null, yes: args.includes('--yes') });
  } else {
    console.log(HELP);
    process.exitCode = command === undefined || command === 'help' || command === '--help' || command === '-h' ? 0 : 1;
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(error?.code === 'EADDRINUSE' ? 'Port 3001 or 3012 is already in use. Is `atlasrails dev` or `atlasrails agent` already running?' : message);
  process.exitCode = 1;
}
