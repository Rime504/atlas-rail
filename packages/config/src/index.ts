import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { z } from 'zod';

export * from './queues';

/**
 * Environment variables always arrive as strings. `z.coerce.boolean()` treats every non-empty
 * string (including "false" and "0") as `true`, which silently inverts safety flags, so booleans
 * are parsed explicitly and anything unrecognised is rejected.
 */
export const envBoolean = z.preprocess((value) => {
  if (typeof value !== 'string') return value;
  const normalized = value.trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
  if (['false', '0', 'no', 'off', ''].includes(normalized)) return false;
  return value;
}, z.boolean());

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('debug'),

  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string(),

  API_PORT: z.coerce.number().default(3001),
  WEB_PORT: z.coerce.number().default(3000),
  API_BASE_URL: z.string().url().default('http://localhost:3001'),
  NEXT_PUBLIC_API_BASE_URL: z.string().url().default('http://localhost:3001'),

  JWT_ACCESS_SECRET: z.string().min(16),
  JWT_REFRESH_SECRET: z.string().min(16),
  JWT_ACCESS_TTL: z.string().default('15m'),
  JWT_REFRESH_TTL: z.string().default('7d'),

  ENCRYPTION_KEY_BASE64: z.string().min(16),

  SOLANA_CLUSTER: z.enum(['devnet']).default('devnet'),
  SOLANA_RPC_URL: z.string().url(),
  SOLANA_USDC_MINT: z.string().min(32),
  SOLANA_COMMITMENT: z.enum(['processed', 'confirmed', 'finalized']).default('confirmed'),
  SOLANA_EXPLORER_CLUSTER: z.string().default('devnet'),

  ATLAS_ALLOW_MOCK_SIGNER: envBoolean.default(true),
  ATLAS_EXTERNAL_SIGNER_ENABLED: envBoolean.default(false),
  ATLAS_MAINNET_ENABLED: envBoolean.default(false).refine((val) => val === false, {
    message: 'CRITICAL SAFETY ERROR: ATLAS_MAINNET_ENABLED must remain false in v1.',
  }),
  // Gates every on-chain mandate-registry behaviour (Milestone B): off by default so the existing
  // off-chain demo keeps working unchanged until this is explicitly turned on.
  ATLAS_ONCHAIN: envBoolean.default(false),
  // When true with ATLAS_ONCHAIN: missing accounts, inactive windows, and RPC/decode errors deny
  // the voucher (fail closed). Default false keeps the historical soft-fail path for demos.
  ATLAS_ONCHAIN_REQUIRE: envBoolean.default(false),
  MANDATE_PROGRAM_ID: z.string().min(32).default('CnGoTE5Bxc8MFGaeK5LDv5uAZ7pNiktMunYy8JZcLY4k'),
  // Accepted so older env files still parse. Anchoring always uses `anchor_root`.
  ATLAS_ANCHOR_ROOT: envBoolean.default(false),

  // Optional: 64 hex characters. When set, decisions and receipts also get an ML-DSA-44
  // (post-quantum) co-signature. Use a fresh random seed and keep it secret.
  ATLAS_INSTANCE_ML_DSA_SEED: z
    .union([z.literal(''), z.string().regex(/^[0-9a-fA-F]{64}$/, 'must be 64 hex characters')])
    .optional(),

  WEBHOOK_ALLOW_PRIVATE_NETWORKS: envBoolean.default(false),
  WEBHOOK_MAX_ATTEMPTS: z.coerce.number().default(6),
  WEBHOOK_TIMEOUT_MS: z.coerce.number().default(10000),

  RATE_LIMIT_LOGIN_PER_MINUTE: z.coerce.number().default(5),
  RATE_LIMIT_API_PER_MINUTE: z.coerce.number().default(120),
  RATE_LIMIT_PAYOUT_CREATE_PER_MINUTE: z.coerce.number().default(20),

  SEED_DEMO_DATA: envBoolean.default(true),
  DEMO_ADMIN_EMAIL: z.string().email().default('admin@atlasrail.local'),
  DEMO_ADMIN_PASSWORD: z.string().default('ChangeMe_AtlasRail_DevOnly'),
});

export type EnvConfig = z.infer<typeof envSchema>;

/**
 * SHA-256 of the placeholder values in .env.example and docker-compose.yml. Those values are public,
 * so production must not boot with them. Only the hashes live here, not the values.
 */
const EXAMPLE_SECRET_SHA256: Record<string, string> = {
  ENCRYPTION_KEY_BASE64: 'f45cbe0e01694af10d4befa0bd5ed48ecbea6990f701a274ab61569bb701cd70',
  JWT_ACCESS_SECRET: 'fa147b359afabe67ce3ea34a9c1ef72f9719d06052de29526db40b83e5bae43e',
  JWT_REFRESH_SECRET: '5d44d839eb340b98c9ec2a1e6415fdd1958024ceccd634d07e34180027265cef',
};

export function validateEnv(env: Record<string, unknown> = process.env): EnvConfig {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    const formatted = result.error.format();
    throw new Error(`Environment validation failed:\n${JSON.stringify(formatted, null, 2)}`);
  }

  const parsed = result.data;

  // Startup safety assertions
  if (parsed.NODE_ENV === 'production' && parsed.ATLAS_ALLOW_MOCK_SIGNER) {
    throw new Error('CRITICAL SAFETY FATAL: Mock signer adapter cannot be enabled in production!');
  }

  if (parsed.NODE_ENV === 'production') {
    for (const [name, hash] of Object.entries(EXAMPLE_SECRET_SHA256)) {
      const value = String(parsed[name as keyof EnvConfig] ?? '');
      if (bytesToHex(sha256(utf8ToBytes(value))) === hash) {
        throw new Error(`CRITICAL SAFETY FATAL: ${name} is the public example value. Set a fresh secret for production.`);
      }
    }
  }

  if (parsed.SOLANA_RPC_URL.includes('mainnet')) {
    throw new Error('CRITICAL SAFETY FATAL: SOLANA_RPC_URL points to mainnet, which is strictly prohibited in v1!');
  }

  return parsed;
}

export const DEVNET_WARNING_BANNER =
  'DEVNET ONLY — Simulation environment. Do not use real funds. Atlas Rail never takes custody of production keys.';

export const ALLOWED_SOLANA_PROGRAM_IDS = {
  SYSTEM_PROGRAM: '11111111111111111111111111111111',
  TOKEN_PROGRAM: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  ASSOCIATED_TOKEN_PROGRAM: 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
  COMPUTE_BUDGET_PROGRAM: 'ComputeBudget111111111111111111111111111111',
  MEMO_PROGRAM: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',
} as const;

export enum ErrorCode {
  UNAUTHORIZED = 'UNAUTHORIZED',
  FORBIDDEN = 'FORBIDDEN',
  NOT_FOUND = 'NOT_FOUND',
  BAD_REQUEST = 'BAD_REQUEST',
  IDEMPOTENCY_CONFLICT = 'IDEMPOTENCY_CONFLICT',
  POLICY_VIOLATION = 'POLICY_VIOLATION',
  INVALID_STATE_TRANSITION = 'INVALID_STATE_TRANSITION',
  SOLANA_SIMULATION_FAILED = 'SOLANA_SIMULATION_FAILED',
  TREASURY_FROZEN = 'TREASURY_FROZEN',
  RECIPIENT_NOT_VERIFIED = 'RECIPIENT_NOT_VERIFIED',
  MAINNET_PROHIBITED = 'MAINNET_PROHIBITED',
  INTERNAL_ERROR = 'INTERNAL_ERROR',
}
