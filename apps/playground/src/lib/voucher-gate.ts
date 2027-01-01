/**
 * Server-side calls to the voucher signer and the Atlas Rail gate.
 * Tokens stay in this process. A missing URL or token fails closed.
 */

const MANDATE_ID = /^mnd_[A-Za-z0-9]{10,40}$/;
const MANDATE_LINK_PREFIX = new TextEncoder().encode('atlasrail/v0.1/mandate-link\n');

function requiredEnv(name: 'ATLAS_API_URL' | 'ATLAS_SIGNER_URL' | 'ATLAS_VOUCHER_TOKEN'): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function signerHeaders(json: boolean): Record<string, string> {
  const headers: Record<string, string> = {};
  if (json) headers['content-type'] = 'application/json';
  const token = process.env.ATLAS_SIGNER_TOKEN;
  if (token) headers.authorization = `Bearer ${token}`;
  return headers;
}

export function mandateIdOk(mandateId: string): boolean {
  return MANDATE_ID.test(mandateId);
}

export function isMandateLinkMessage(message: Uint8Array): boolean {
  if (message.length !== MANDATE_LINK_PREFIX.length + 64) return false;
  for (let i = 0; i < MANDATE_LINK_PREFIX.length; i += 1) {
    if (message[i] !== MANDATE_LINK_PREFIX[i]) return false;
  }
  return true;
}

async function signerCall<T>(path: string, body: unknown): Promise<T> {
  const url = requiredEnv('ATLAS_SIGNER_URL').replace(/\/$/, '');
  let response: Response;
  try {
    response = await fetch(`${url}${path}`, {
      method: 'POST',
      headers: signerHeaders(true),
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error('Signer is down');
  }
  const json = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(typeof json.error === 'string' ? json.error : 'Signer is down');
  return json;
}

/** Mints (or reuses) the signer voucher key for this mandate id. The secret never leaves the signer. */
export async function mintVoucherAgent(mandateId: string): Promise<string> {
  if (!mandateIdOk(mandateId)) throw new Error('mandate id is required');
  const body = await signerCall<{ publicKey?: unknown }>('/v1/voucher-key', { mandateId });
  if (typeof body.publicKey !== 'string') throw new Error('Signer is down');
  return body.publicKey;
}

export async function signMandateLink(mandateId: string, message: Uint8Array): Promise<Uint8Array> {
  if (!mandateIdOk(mandateId)) throw new Error('mandate id is required');
  if (!isMandateLinkMessage(message)) throw new Error('Signer only signs a mandate acceptance');
  const body = await signerCall<{ signatureBase64?: unknown }>('/v1/sign-message', {
    mandateId,
    messageBase64: Buffer.from(message).toString('base64'),
  });
  if (typeof body.signatureBase64 !== 'string') throw new Error('Signer is down');
  return Uint8Array.from(Buffer.from(body.signatureBase64, 'base64'));
}

export async function signCreateMandate(mandateId: string, transactionBase64: string): Promise<string> {
  if (!mandateIdOk(mandateId)) throw new Error('mandate id is required');
  const body = await signerCall<{ signedBase64?: unknown }>('/v1/sign-mandate-create', {
    mandateId,
    transactionBase64,
  });
  if (typeof body.signedBase64 !== 'string') throw new Error('Signer is down');
  return body.signedBase64;
}

export type ChannelVoucherAsk = {
  signed: boolean;
  message?: string;
  reason?: string;
  approvalId?: string;
  messageBase64?: string;
  signatureBase64?: string;
  messageHash?: string;
  expiresAt?: number;
};

/**
 * POST /v1/channel-voucher. The API runs askChannelVoucher, including checkBehaviour.
 * A down API or a denial returns no signature. This process does not sign the voucher.
 */
export async function askChannelVoucher(voucher: Record<string, unknown>): Promise<ChannelVoucherAsk> {
  const apiUrl = requiredEnv('ATLAS_API_URL').replace(/\/$/, '');
  const token = requiredEnv('ATLAS_VOUCHER_TOKEN');
  let response: Response;
  try {
    response = await fetch(`${apiUrl}/v1/channel-voucher`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(voucher),
    });
  } catch {
    throw new Error('Atlas Rail API is down');
  }
  const json = (await response.json().catch(() => ({}))) as ChannelVoucherAsk & { error?: string };
  if (!response.ok) throw new Error(typeof json.error === 'string' ? json.error : 'Atlas Rail API is down');
  if (json.signed === true) {
    if (typeof json.signatureBase64 !== 'string' || typeof json.messageBase64 !== 'string') {
      throw new Error('Atlas Rail API returned no signature');
    }
    return json;
  }
  if (json.signed === false) {
    if (json.signatureBase64) throw new Error('Denied voucher included a signature');
    return json;
  }
  throw new Error('Atlas Rail API returned no decision');
}
