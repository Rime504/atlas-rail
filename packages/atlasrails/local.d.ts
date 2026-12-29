import type { Keypair } from '@solana/web3.js';
import type { AgentServices } from './dist/index';

export interface LocalServicesOptions {
  /** Where the throw-away keys are kept. Default `.atlasrails` in the current folder. */
  dir?: string;
  /** Solana RPC the gate reads from. Default: public Devnet. Mainnet is refused. */
  rpcUrl?: string;
  /** Default: any free port. */
  port?: number;
  signerPort?: number;
  /** Called with the message the owner would get when a payment needs them. */
  onOwnerMessage?: (text: string, approvalId: string | null) => void;
}

export interface LocalServices extends AgentServices {
  signerToken: string;
  close(): Promise<void>;
}

/**
 * Runs the gate and the signer in this process, for testing on Devnet. The checks are the hosted
 * API's own code. Spending totals and approvals are kept in memory: a restart forgets them.
 */
export function startLocalServices(options?: LocalServicesOptions): Promise<LocalServices>;

/** Signs one waiting payment with the owner's (or approver's) key. Throws if it is not accepted. */
export function approve(options: { id: string; apiUrl: string; owner: Keypair }): Promise<void>;

/** What `atlasrails demo` runs. Returns true when every answer was the expected one. */
export function runOfflineDemo(out?: (line: string) => void): Promise<boolean>;

/** What `atlasrails approve` runs. Returns the exit code. */
export function runApprove(options: { id: string; keypair: string; api: string | null; yes: boolean; out?: (line: string) => void }): Promise<number>;
