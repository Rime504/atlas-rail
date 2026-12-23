import { describe, expect, it } from 'vitest';
import { hashMandate } from '@atlas-rail/mandate';
import { signers } from '@atlas-rail/mandate/testing';
import { type PayAnswer } from './pay-authority';
import { setup, spend } from './pay-authority.fixtures';

/*
 * Retry semantics of the pay.sh spending authority (solana-foundation/pay #514), for comparing
 * providers: what happens when pay loses or never acts on an answer after the budget was reserved.
 * Run alone with `pnpm repro:retry`.
 */

async function allowedOnce() {
  const t = await setup();
  const first = (await t.authority.authorize(spend())) as PayAnswer;
  expect(first.decision).toBe('allow');
  const ledger = async () => {
    const rows = await t.spends.list(hashMandate(t.mandate));
    return { reservations: rows.length, reserved: rows.reduce((sum, r) => sum + BigInt(r.delta), 0n).toString() };
  };
  expect(await ledger()).toEqual({ reservations: 1, reserved: '10000' });
  return { ...t, first, ledger };
}

describe('pay.sh authority: timeout after the budget was reserved', () => {
  it('pay never saw the allow and retries the same attempt: same signed answer, budget reserved once', async () => {
    const { authority, first, ledger } = await allowedOnce();
    const retry = await authority.authorize(spend());
    expect(retry).toEqual(first);
    expect(await ledger()).toEqual({ reservations: 1, reserved: '10000' });
  });

  it('pay retries with a new attempt id: denied, nothing more reserved', async () => {
    const { authority, ledger } = await allowedOnce();
    const retry = await authority.authorize(spend({ attempt_id: 'attempt-2' }));
    expect(retry).toMatchObject({ decision: 'deny', reason: 'This operation was already allowed once. A new attempt is never allowed again.' });
    expect(await ledger()).toEqual({ reservations: 1, reserved: '10000' });
  });

  it('the same operation id comes back with a changed quote: denied, nothing more reserved', async () => {
    const { authority, ledger } = await allowedOnce();
    expect(await authority.authorize(spend({ amount_atomic: '20000' }))).toMatchObject({ decision: 'deny', reason: 'This operation id was already used for a different payment.' });
    expect(await authority.authorize(spend({ recipient: signers.attacker.publicKey }))).toMatchObject({ decision: 'deny', reason: 'This operation id was already used for a different payment.' });
    expect(await ledger()).toEqual({ reservations: 1, reserved: '10000' });
  });

  it('two retries of the same attempt race each other: one reservation, both get the same answer', async () => {
    const { authority, spends, mandate } = await setup();
    const [a, b] = await Promise.all([authority.authorize(spend()), authority.authorize(spend())]);
    expect(a.decision).toBe('allow');
    expect(b).toEqual(a);
    expect(await spends.list(hashMandate(mandate))).toHaveLength(1);
  });
});

describe('pay.sh authority: host crashed after the allow, before recording a signing result', () => {
  it('the restarted host gets the original recorded decision back, which is not evidence that signing happened', async () => {
    const { authority, first, ledger, advance } = await allowedOnce();
    advance(300);
    const replay = (await authority.authorize(spend())) as PayAnswer;
    // Byte-identical, including the original answered_at: the host can tell this is the old decision
    // replayed, so it must reconcile the original attempt before signing rather than treat it as fresh.
    expect(replay).toEqual(first);
    expect(replay.answered_at).toBe(first.answered_at);
    // The reservation is neither released nor doubled while the outcome is unknown.
    expect(await ledger()).toEqual({ reservations: 1, reserved: '10000' });
  });
});
