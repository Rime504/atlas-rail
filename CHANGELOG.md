# Changelog

All notable changes to Atlas Rail will be documented in this file.

## [Unreleased]

### Security
- The voucher gate now refuses rules whose owner is not the wallet that funded the payment channel. Before, an agent with access to its signer could write new rules for itself under a made-up owner and raise its own limit, up to the channel deposit and only to the same seller.

### Added
- Owners choose what counts as an unusual payment: `escalation.unusual` in the rules, `unusual` in `setupAgent`. Rules without it behave as before.
- `atlasrails demo` shows an unusual payment waiting for the owner, and an agent failing to raise its own limit.

### Changed
- In the script helpers the wallet that funds the channel signs as the owner. `ownerSeed` is no longer used.

### Fixed
- `beginPayment` stopped with `recipient is not defined`.

## [0.3.1] - 2027-01-01

### Fixed
- The first payment no longer stops halfway when Solana's public Devnet server answers "too many requests". The gate gave up on the first refusal and reported `Solana RPC is down`; the gate and `connect()` now wait and ask again for up to a minute, then say what to do.

### Added
- `node first-payment.mjs <rpc-url>` uses your own Devnet RPC address.

## [0.3.0] - 2026-12-29

### Fixed
- Channels open again on Devnet. The payment-channels program was redeployed on 24 November 2026 with a new layout, and the client looked for the treasury key at a fixed position, so every open was refused.
- `pnpm demo` no longer needs Anchor: it copies the mandate program from Devnet when there is no local build.
- `.env.example` is in the repository. The setup steps told you to copy it, and it was missing.

### Added
- `atlasrails` installs from one file, with nothing to build.
- `atlasrails demo`, `init`, `dev` and `approve` commands.
- `setupAgent` and `createTestDollars`: from three test keys to a first payment. `atlasrails/local` runs the gate and the signer without a database.

## [Unreleased] - Agent Mandates (x402 on Solana devnet)

Draft proposal, devnet only, not audited. See `spec/agent-mandate-v0.1.md` and `docs/security/threat-model.md`.

### Added
- `atlasrails`: `createAtlasRail` creates and revokes an on-chain mandate, opens an escrow, requests a voucher, settles and distributes under `prepareOnly`, `requireApproval`, or `autoExecute`, and refunds the leftover. With the payee key, revoke seals the channel immediately. The script helpers still run deposit, voucher, settle, pay, and withdraw from caller fields. Manual: `packages/atlasrails/MANUAL.md`. Methods: `packages/atlasrails/SDK.md`. Example: `examples/atlasrails-pay/agent-payment.ts`.
- Playground `/mandate`: Phantom creates the mandate, then opens, pays, and refunds on Devnet. Grace on that page is at least 900 seconds.
- `@atlas-rail/mandate`: RFC 8785 JCS canonicalization, Ed25519 delegation-chain mandates, the Policy Gate (`evaluateGate`: ALLOW/DENY/ESCALATE across 14 ordered rules with per-rule evidence), signed decision records, gate authorizations bound to a transaction message hash, revocation.
- `@atlas-rail/receipt`: bound receipts binding mandate + decision + settlement + response, RFC 6962 Merkle batching, Solana devnet Memo anchoring, offline verification.
- `@atlas-rail/x402`: an `atlas fetch` wrapper that catches HTTP 402, evaluates the gate, and signs only on ALLOW; a gated signer adapter that physically cannot sign without a valid authorization; a local seller test kit.
- `apps/demo-api`, `apps/demo-agent`, `apps/mock-validator`, `apps/cli` (`atlas verify`, `atlas mandate`): a scripted, pluggable-model demo agent, a paid x402 seller, an in-memory Solana JSON-RPC cluster for offline runs, and an offline receipt/mandate verifier.
- `packages/database`: `AgentMandate`, `AgentDecision`, `AgentApproval`, `AgentSpend`, `BoundReceipt`, `AnchorBatch`, `UserSigningKey` models and migrations, with append-only enforcement triggers.
- `apps/api`: `/v1/agent/*` — mandate CRUD/sign/revoke/verify, live decision SSE stream, approvals, receipts + in-API verify, anchoring.
- `apps/worker`: a BullMQ `agent-anchor` repeatable job that batches unanchored receipts onto Solana devnet.
- `apps/web`: Mandates (create wizard, delegation chain view, sign/revoke), Live Decisions (real-time SSE feed), Approvals (mobile-first, works on a phone), Receipts (detail + in-console Verify) — a new "Agent Mandates" nav group in a redesigned, responsive console shell.
- `pnpm demo` / `pnpm demo:offline` / `pnpm demo:rehearse`: a one-command, six-scene narrated demo (Grant, Pay, Attack, Escalate, Prove, Revoke) — see `docs/DEMO.md`.
- `spec/agent-mandate-v0.1.md`: the proposal itself, plus generated, CI-checked conformance test vectors.

## [0.1.0] - 2026-09-01

### Added
- Initial release of Atlas Rail devnet-only monorepo.
- `@atlas-rail/domain`: Money arithmetic, policy engine, payout state machine, RBAC role permissions.
- `@atlas-rail/solana`: Devnet RPC client, SPL Token transfer builder, transaction simulator, mock signer adapter.
- `@atlas-rail/database`: Prisma schema, PostgreSQL 16 migrations, ULID generators, seed script.
- `@atlas-rail/api`: NestJS REST API with Fastify adapter, OpenAPI Swagger UI, JWT & API Key auth, idempotency interceptor, webhook HMAC signer.
- `@atlas-rail/web`: Next.js 15 App Router B2B treasury control dashboard with persistent Devnet Warning Header.
- `@atlas-rail/worker`: BullMQ background job queues for payout simulation, execution, and signed webhook retries.
- Docker Compose, Makefile targets, GitHub Actions CI/CD workflows.
