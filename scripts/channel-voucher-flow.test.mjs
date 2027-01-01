/**
 * Offline lock for the voucher scripts. The flow is not exported, and this must not open a channel.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const scripts = dirname(fileURLToPath(import.meta.url));
const paymentSrc = readFileSync(join(scripts, '..', 'packages', 'atlasrails', 'payment.mjs'), 'utf8');
const fundSrc = readFileSync(join(scripts, '..', 'packages', 'atlasrails', 'channel-fund.mjs'), 'utf8');
const devnetSrc = `${fundSrc}\n${paymentSrc}`;
const anchorSrc = readFileSync(join(scripts, 'channel-voucher-anchor.mjs'), 'utf8');

function order(source, markers) {
  let at = -1;
  for (const marker of markers) {
    const next = source.indexOf(marker, at + 1);
    assert.notEqual(next, -1, marker);
    assert.ok(next > at, marker);
    at = next;
  }
}

test('devnet script opens, denies an unsigned random recipient, signs one cumulative voucher, settles, distributes, and withdraws the leftover', () => {
  order(devnetSrc, [
    'const openIx',
    'recipient: payment.deniedRecipient',
    'denial = { signed: false',
    'cumulativeAmount: settledAmount.toString()',
    'data: Buffer.from([2])',
    'ed25519Instruction(new PublicKey(agent.publicKey).toBytes(), allowed.signature, allowed.message)',
    'const distributeIx',
    'data: Buffer.from([8])',
  ]);
  assert.equal(devnetSrc.includes('createTransferInstruction'), false);
  assert.equal(devnetSrc.includes('createTransferCheckedInstruction'), false);
});

test('anchor script denies a random recipient, then create_mandate and anchor_root', () => {
  order(anchorSrc, [
    'recipient: Keypair.generate().publicKey.toBase58()',
    'denial = { signed: false',
    'buildCreateMandateTransaction',
    'programId: PROGRAM_ID',
  ]);
  assert.equal(anchorSrc.includes("mode: 'memo'"), false);
  assert.equal(anchorSrc.includes('buildAnchorTransaction'), false);
  assert.equal(anchorSrc.includes('const openIx'), false);
  assert.equal(anchorSrc.includes('createTransferCheckedInstruction'), false);
});

test('the settled voucher is requested from the Atlas Rail API', () => {
  const voucher = devnetSrc.slice(devnetSrc.indexOf('export async function createVoucher'));
  const anchorMain = anchorSrc.slice(anchorSrc.indexOf('async function main'));
  assert.ok(devnetSrc.includes('/v1/channel-voucher'));
  assert.equal(devnetSrc.includes('/v1/sign-voucher'), false);
  assert.ok(voucher.includes('askAtlasRail('));
  assert.equal(devnetSrc.includes('requestVoucher'), false);
  assert.equal(devnetSrc.includes('signVoucherWithAuthorization'), false);
  assert.equal(devnetSrc.includes('voucher-seed.json'), false);
  assert.equal(anchorSrc.includes('requestVoucher'), false);
  assert.equal(anchorSrc.includes('/v1/sign-voucher'), false);
  assert.ok(anchorMain.includes('askAtlasRail('));
});

test('devnet scripts sign and register the channel payer as mandate owner', () => {
  const edgeSrc = readFileSync(join(scripts, 'voucher-edge-devnet.mjs'), 'utf8');
  assert.equal(edgeSrc.includes("Keypair.fromSeed(seed('channel-owner'))"), false);
  assert.ok(edgeSrc.includes('const owner = payer'));
  assert.ok(edgeSrc.includes("new LocalEd25519Signer(payer.secretKey.slice(0, 32))"));
  assert.ok(edgeSrc.includes("if (owner.publicKey.toBase58() !== ownerSigner.publicKey) throw new Error('Owner key mismatch')"));
  assert.ok(edgeSrc.includes('owner: owner.publicKey.toBase58()'));
  assert.ok(edgeSrc.includes('createTx.sign([owner, approver, agentWallet])'));
  assert.equal(anchorSrc.includes("Keypair.fromSeed(seed('channel-owner'))"), false);
  assert.ok(anchorSrc.includes('const owner = feePayer'));
  assert.ok(anchorSrc.includes("new LocalEd25519Signer(feePayer.secretKey.slice(0, 32))"));
  assert.ok(anchorSrc.includes("if (owner.publicKey.toBase58() !== ownerKey.publicKey) throw new Error('Owner key mismatch')"));
  assert.ok(anchorSrc.includes('owner: owner.publicKey.toBase58()'));
  assert.ok(anchorSrc.includes('createTx.sign([owner, approver, agent])'));
  assert.equal(anchorSrc.includes('toPubkey: owner.publicKey'), false);
});

test('treasury owner is found wherever the deployed program keeps it', async () => {
  const { TREASURY_OWNER, treasuryOwnerFromElf } = await import('../packages/atlasrails/channel-fund.mjs');
  // One PT_LOAD segment, with the key at `at` and an lddw that loads its address.
  const program = (at, vaddr, key = TREASURY_OWNER.toBuffer()) => {
    const elf = Buffer.alloc(at + 64);
    Buffer.from([0x7f, 0x45, 0x4c, 0x46]).copy(elf);
    elf.writeBigUInt64LE(64n, 32);
    elf.writeUInt16LE(56, 54);
    elf.writeUInt16LE(1, 56);
    elf.writeUInt32LE(1, 64);
    elf.writeBigUInt64LE(120n, 72);
    elf.writeBigUInt64LE(vaddr, 80);
    elf.writeBigUInt64LE(BigInt(elf.length - 120), 96);
    Buffer.from([0x18, 0x02]).copy(elf, 128);
    elf.writeUInt32LE(Number(vaddr & 0xffffffffn) + at - 120, 132);
    key.copy(elf, at);
    return elf;
  };

  assert.ok(treasuryOwnerFromElf(program(61435, 120n)).equals(TREASURY_OWNER)); // address = file offset
  assert.ok(treasuryOwnerFromElf(program(976, 0n)).equals(TREASURY_OWNER)); // the layout after the 24 November upgrade
  assert.throws(() => treasuryOwnerFromElf(Buffer.from([0, 1, 2, 3])), /not an ELF/);
  const unloaded = program(976, 0n);
  unloaded.fill(0, 128, 136);
  assert.throws(() => treasuryOwnerFromElf(unloaded), /does not load the treasury owner/);
  assert.throws(() => treasuryOwnerFromElf(program(976, 0n, Buffer.alloc(32, 7))), /does not load the treasury owner/);
});
