# Atlas Mandate (playground)

Owner flow: connect Phantom on Devnet, fill the form, review, then sign `create_mandate` on program `CnGoTE5Bxc8MFGaeK5LDv5uAZ7pNiktMunYy8JZcLY4k`. After confirmation the page shows the mandate PDA, the transaction signature, a Devnet explorer link, copy, and a JSON download. The same page opens the escrow, pays the generated payee, and refunds the remainder. Refund now and Revoke and seal use the payee key, so an already-signed voucher cannot settle during grace. Open rejects a grace under 900 seconds. The page does not call `anchor_root`. That call is `atlas.anchorRoot` in `packages/atlasrails`. See [SDK.md](../../packages/atlasrails/SDK.md).

```bash
pnpm --filter @atlas-rail/playground dev
# http://localhost:3200/mandate
```

The browser never imports `@atlas-rail/solana` (that package reads `fs`). Transaction bytes are built by:

- `POST /api/mandate/prepare` for `create_mandate` and `revoke_mandate`
- `GET /api/mandate/account?address=` to decode the account after confirmation
- `POST /api/mandate/agent` to mint the voucher agent key and to ask the signer to accept the mandate and co-sign `create_mandate`
- `POST /api/mandate/channel` for escrow open, pay, and refund. Pay asks `POST /v1/channel-voucher`, which runs `askChannelVoucher` and `checkBehaviour`. The gate returns a voucher signature only when the payment is allowed.

Public config only: Devnet RPC `https://api.devnet.solana.com`, the program id above, and the Devnet USDC mint `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`. Do not put signer tokens or voucher secrets in client env.

The playground server needs `ATLAS_API_URL`, `ATLAS_VOUCHER_TOKEN`, and `ATLAS_SIGNER_URL`. `ATLAS_SIGNER_TOKEN` is required when the signer asks for one. A missing value fails the pay; the page does not sign a voucher itself.

`create_mandate` needs three distinct signers. Phantom is the owner and pays the fee. Phantom also signs the off-chain OWNER link. The page generates the approver key in the session and can download that secret file. The agent key is minted by the signer for the mandate id and never enters the browser. The on-chain PDA seed is `hashMandate` of that signed document. Recipients, resource URLs, and the label are in the signed mandate and in the JSON export. The program does not store them. The gate enforces them.

A confirmed Devnet create, escrow deposit, deny, allow, settle, and anchor from the package is recorded in `reports/devnet-mandate-package-2026-10-20.json`.
