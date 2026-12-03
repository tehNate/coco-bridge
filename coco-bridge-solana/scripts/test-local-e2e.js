#!/usr/bin/env node
'use strict';

/**
 * Local Solana E2E for the CoCo bridge program.
 *
 * Prerequisites:
 *   1. solana-test-validator --reset --ledger /tmp/coco-solana-ledger --quiet
 *   2. solana airdrop 100 --url http://127.0.0.1:8899
 *   3. solana program deploy programs/coco-bridge/target/deploy/coco_bridge.so \
 *        --program-id target/deploy/coco_bridge-keypair.json \
 *        --url http://127.0.0.1:8899
 *   4. node scripts/test-local-e2e.js
 *
 * The script builds instructions manually so it does not require the Anchor
 * CLI or a fresh IDL.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
  SystemProgram,
  sendAndConfirmTransaction,
  LAMPORTS_PER_SOL,
} = require('@solana/web3.js');
const {
  createMint,
  getOrCreateAssociatedTokenAccount,
  mintTo,
  getAccount,
  TOKEN_PROGRAM_ID,
} = require('@solana/spl-token');

const RPC = process.env.SOLANA_RPC || 'http://127.0.0.1:8899';
const KEYPAIR = process.env.SOLANA_KEYPAIR || path.join(os.homedir(), '.config/solana/id.json');
const PROGRAM_ID = new PublicKey(
  process.env.SOLANA_PROGRAM_ID || 'C3ix6WonfZrv9jLViUifEk8MMEzoVbPYeyhsCp72dQN4'
);

const u64 = (n) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};
const disc = (name) =>
  crypto.createHash('sha256').update(`global:${name}`).digest().subarray(0, 8);

async function main() {
  const connection = new Connection(RPC, 'confirmed');
  const deployer = Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(fs.readFileSync(KEYPAIR, 'utf8')))
  );
  const user = Keypair.generate();
  const relayer2 = Keypair.generate();
  const dest = Keypair.generate();

  async function fund(pubkey, sol = 2) {
    const tx = new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: deployer.publicKey,
        toPubkey: pubkey,
        lamports: sol * LAMPORTS_PER_SOL,
      })
    );
    await sendAndConfirmTransaction(connection, tx, [deployer]);
  }
  await fund(user.publicKey);
  await fund(relayer2.publicKey);
  await fund(dest.publicKey);

  const mint = await createMint(connection, deployer, deployer.publicKey, null, 6);
  const [config] = PublicKey.findProgramAddressSync([Buffer.from('config')], PROGRAM_ID);
  const [vaultAuthority] = PublicKey.findProgramAddressSync(
    [Buffer.from('vault'), mint.toBuffer()],
    PROGRAM_ID
  );
  const [processed1] = PublicKey.findProgramAddressSync(
    [Buffer.from('processed'), u64(1)],
    PROGRAM_ID
  );

  const userAta = (
    await getOrCreateAssociatedTokenAccount(connection, deployer, mint, user.publicKey)
  ).address;
  const vaultAta = (
    await getOrCreateAssociatedTokenAccount(connection, deployer, mint, vaultAuthority, true)
  ).address;
  const destAta = (
    await getOrCreateAssociatedTokenAccount(connection, deployer, mint, dest.publicKey)
  ).address;
  await mintTo(connection, deployer, mint, userAta, deployer, 1000_000_000);

  async function send(ix, signers) {
    const tx = new Transaction().add(ix);
    return sendAndConfirmTransaction(connection, tx, signers, { commitment: 'confirmed' });
  }

  await send(
    new TransactionInstruction({
      programId: PROGRAM_ID,
      keys: [
        { pubkey: config, isSigner: false, isWritable: true },
        { pubkey: deployer.publicKey, isSigner: true, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: disc('initialize'),
    }),
    [deployer]
  );
  console.log('initialized', config.toBase58());

  await send(
    new TransactionInstruction({
      programId: PROGRAM_ID,
      keys: [
        { pubkey: config, isSigner: false, isWritable: true },
        { pubkey: deployer.publicKey, isSigner: true, isWritable: false },
      ],
      data: Buffer.concat([disc('add_relayer'), relayer2.publicKey.toBuffer()]),
    }),
    [deployer]
  );

  await send(
    new TransactionInstruction({
      programId: PROGRAM_ID,
      keys: [
        { pubkey: config, isSigner: false, isWritable: true },
        { pubkey: deployer.publicKey, isSigner: true, isWritable: false },
      ],
      data: Buffer.concat([disc('set_threshold'), Buffer.from([2])]),
    }),
    [deployer]
  );
  console.log('relayer2 added, threshold 2');

  await send(
    new TransactionInstruction({
      programId: PROGRAM_ID,
      keys: [
        { pubkey: config, isSigner: false, isWritable: false },
        { pubkey: mint, isSigner: false, isWritable: false },
        { pubkey: vaultAta, isSigner: false, isWritable: true },
        { pubkey: userAta, isSigner: false, isWritable: true },
        { pubkey: user.publicKey, isSigner: true, isWritable: false },
        { pubkey: vaultAuthority, isSigner: false, isWritable: false },
        { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      ],
      data: Buffer.concat([disc('lock_tokens'), u64(100_000_000), Buffer.alloc(32)]),
    }),
    [user]
  );

  const vault = await getAccount(connection, vaultAta);
  if (vault.amount !== 100_000_000n) throw new Error(`vault ${vault.amount}`);
  console.log('locked', vault.amount.toString());

  const unlockKeys = [
    { pubkey: config, isSigner: false, isWritable: false },
    { pubkey: mint, isSigner: false, isWritable: false },
    { pubkey: vaultAta, isSigner: false, isWritable: true },
    { pubkey: destAta, isSigner: false, isWritable: true },
    { pubkey: vaultAuthority, isSigner: false, isWritable: false },
    { pubkey: deployer.publicKey, isSigner: true, isWritable: true },
    { pubkey: processed1, isSigner: false, isWritable: true },
    { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    { pubkey: relayer2.publicKey, isSigner: true, isWritable: false },
  ];
  const unlockData = Buffer.concat([disc('unlock_tokens'), u64(1), u64(50_000_000)]);
  await send(
    new TransactionInstruction({ programId: PROGRAM_ID, keys: unlockKeys, data: unlockData }),
    [deployer, relayer2]
  );

  const d = await getAccount(connection, destAta);
  const v2 = await getAccount(connection, vaultAta);
  if (d.amount !== 50_000_000n) throw new Error(`dest ${d.amount}`);
  if (v2.amount !== 50_000_000n) throw new Error(`vault2 ${v2.amount}`);
  console.log('unlocked', d.amount.toString(), 'vault', v2.amount.toString());

  let replayFailed = false;
  try {
    await send(
      new TransactionInstruction({ programId: PROGRAM_ID, keys: unlockKeys, data: unlockData }),
      [deployer, relayer2]
    );
  } catch (e) {
    replayFailed = true;
    console.log('replay rejected', String(e.message).slice(0, 100));
  }
  if (!replayFailed) throw new Error('replay unexpectedly succeeded');

  console.log('SOLANA_LOCAL_E2E_OK');
  process.exit(0);
}

main().catch((e) => {
  console.error('FAILED', e);
  process.exit(1);
});
