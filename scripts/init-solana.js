#!/usr/bin/env node
'use strict';

/**
 * Initialize the CoCo Solana bridge program without the Anchor CLI.
 *
 * Creates the config PDA (if needed), adds relayer pubkeys, sets the
 * threshold, and optionally creates a test SPL mint + vault token account.
 * Manual instruction encoding keeps this independent of a generated IDL.
 */

const fs = require('node:fs');
const crypto = require('node:crypto');
const {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} = require('@solana/web3.js');
const {
  createMint,
  getOrCreateAssociatedTokenAccount,
  mintTo,
  TOKEN_PROGRAM_ID,
} = require('@solana/spl-token');

const args = process.argv.slice(2);
function flag(name, fallback = '') {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
}
function flags(name) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === `--${name}` && args[i + 1]) out.push(args[i + 1]);
  }
  return out;
}
const rpc = flag('rpc', process.env.SOLANA_RPC || 'http://127.0.0.1:8899');
const keypairPath = flag('keypair', process.env.SOLANA_KEYPAIR || `${process.env.HOME}/.config/solana/id.json`);
const programIdArg = flag('program-id', process.env.SOLANA_PROGRAM_ID || '');
const relayerKeypairPaths = flags('relayer-keypair');
const threshold = Number(flag('threshold', process.env.SOLANA_THRESHOLD || '1'));
const mintArg = flag('mint', process.env.SOLANA_MINT || '');
const createTestMint = args.includes('--create-test-mint') || process.env.SOLANA_CREATE_TEST_MINT === '1';
const supply = BigInt(flag('supply', process.env.SOLANA_TEST_SUPPLY || '1000000'));

if (!programIdArg) throw new Error('--program-id or SOLANA_PROGRAM_ID is required');
const programId = new PublicKey(programIdArg);
const connection = new Connection(rpc, 'confirmed');
const admin = Keypair.fromSecretKey(
  Uint8Array.from(JSON.parse(fs.readFileSync(keypairPath, 'utf8')))
);
const disc = (name) =>
  crypto.createHash('sha256').update(`global:${name}`).digest().subarray(0, 8);

async function send(ix, signers) {
  const tx = new Transaction().add(ix);
  return sendAndConfirmTransaction(connection, tx, signers, { commitment: 'confirmed' });
}

async function main() {
  const [config] = PublicKey.findProgramAddressSync([Buffer.from('config')], programId);
  const existing = await connection.getAccountInfo(config);
  if (!existing) {
    await send(
      new TransactionInstruction({
        programId,
        keys: [
          { pubkey: config, isSigner: false, isWritable: true },
          { pubkey: admin.publicKey, isSigner: true, isWritable: true },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ],
        data: disc('initialize'),
      }),
      [admin]
    );
    console.log('initialized config', config.toBase58());
  } else {
    console.log('config already initialized', config.toBase58());
  }

  let relayerCount = 1; // admin is added as a relayer by initialize()
  for (const file of relayerKeypairPaths) {
    const kp = Keypair.fromSecretKey(
      Uint8Array.from(JSON.parse(fs.readFileSync(file, 'utf8')))
    );
    try {
      await send(
        new TransactionInstruction({
          programId,
          keys: [
            { pubkey: config, isSigner: false, isWritable: true },
            { pubkey: admin.publicKey, isSigner: true, isWritable: false },
          ],
          data: Buffer.concat([disc('add_relayer'), kp.publicKey.toBuffer()]),
        }),
        [admin]
      );
      relayerCount += 1;
      console.log('added relayer', kp.publicKey.toBase58());
    } catch (err) {
      console.log('relayer not added (already present?):', kp.publicKey.toBase58(), String(err.message).slice(0, 80));
    }
  }

  if (!Number.isInteger(threshold) || threshold < 1 || threshold > relayerCount) {
    throw new Error(`threshold ${threshold} must be between 1 and ${relayerCount}`);
  }
  await send(
    new TransactionInstruction({
      programId,
      keys: [
        { pubkey: config, isSigner: false, isWritable: true },
        { pubkey: admin.publicKey, isSigner: true, isWritable: false },
      ],
      data: Buffer.concat([disc('set_threshold'), Buffer.from([threshold])]),
    }),
    [admin]
  );
  console.log('threshold', threshold, 'relayers', relayerCount);

  let mint = null;
  if (createTestMint) {
    mint = await createMint(connection, admin, admin.publicKey, null, 6);
    const ata = await getOrCreateAssociatedTokenAccount(
      connection, admin, mint, admin.publicKey
    );
    await mintTo(
      connection,
      admin,
      mint,
      ata.address,
      admin,
      supply * 1_000_000n
    );
    console.log('test mint', mint.toBase58());
    console.log('admin token account', ata.address.toBase58());
  } else if (mintArg) {
    mint = new PublicKey(mintArg);
    console.log('mint', mint.toBase58());
  }

  if (mint) {
    const [vaultAuthority] = PublicKey.findProgramAddressSync(
      [Buffer.from('vault'), mint.toBuffer()],
      programId
    );
    const vault = await getOrCreateAssociatedTokenAccount(
      connection, admin, mint, vaultAuthority, true
    );
    console.log('vault authority', vaultAuthority.toBase58());
    console.log('vault token account', vault.address.toBase58());
  }

  console.log('SOLANA_INIT_OK');
  console.log('program', programId.toBase58());
  console.log('config', config.toBase58());
}

main().catch((err) => {
  console.error('FAILED:', err.message);
  process.exit(1);
});
