import { NextRequest, NextResponse } from 'next/server';
import { mintVoucherAgent, signCreateMandate, signMandateLink } from '@/lib/voucher-gate';

export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  const body = (await req.json()) as {
    action?: 'key' | 'sign-link' | 'sign-create';
    mandateId?: string;
    messageBase64?: string;
    transactionBase64?: string;
  };
  try {
    if (!body.mandateId) return NextResponse.json({ error: 'mandate id is required' }, { status: 400 });
    if (body.action === 'key') {
      const publicKey = await mintVoucherAgent(body.mandateId);
      return NextResponse.json({ publicKey });
    }
    if (body.action === 'sign-link') {
      if (!body.messageBase64) return NextResponse.json({ error: 'message is required' }, { status: 400 });
      const message = Uint8Array.from(Buffer.from(body.messageBase64, 'base64'));
      const signature = await signMandateLink(body.mandateId, message);
      return NextResponse.json({ signatureBase64: Buffer.from(signature).toString('base64') });
    }
    if (body.action === 'sign-create') {
      if (!body.transactionBase64) return NextResponse.json({ error: 'transaction is required' }, { status: 400 });
      const signedBase64 = await signCreateMandate(body.mandateId, body.transactionBase64);
      return NextResponse.json({ signedBase64 });
    }
    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'signer request failed' }, { status: 400 });
  }
}
