#!/usr/bin/env node
'use strict';

/**
 * Generate an Avalanche/CoCo relayer key set in the format expected by
 * coco-bridge-avalanche/relayer/keys.js.
 *
 * The output contains secrets. It is written with mode 600 and is never
 * printed. Back it up offline, then move it to the relayer host.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Keyring } = require('@polkadot/keyring');
const { cryptoWaitReady } = require('@polkadot/util-crypto');
const { Wallet } = require('ethers');

const args = process.argv.slice(2);
function flag(name, fallback) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
}
const count = Number(flag('count', '5'));
const threshold = Number(flag('threshold', '3'));
const out = flag('out', path.join(os.homedir(), '.coco-bridge', 'relayer-keys.json'));

if (!Number.isInteger(count) || count < 1 || count > 20) throw new Error('--count must be 1..20');
if (!Number.isInteger(threshold) || threshold < 1 || threshold > count) {
  throw new Error('--threshold must be between 1 and --count');
}

async function main() {
  await cryptoWaitReady();
  const keyring = new Keyring({ type: 'sr25519', ss58Format: 42 });
  const relayers = [];
  for (let i = 0; i < count; i++) {
    const seed = '0x' + crypto.randomBytes(32).toString('hex');
    const coco = keyring.addFromUri(seed);
    const evm = Wallet.createRandom();
    relayers.push({
      cocoSeed: seed,
      cocoAddress: coco.address,
      evmPrivateKey: evm.privateKey,
      evmAddress: evm.address,
    });
  }
  const data = { threshold, relayers };
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  console.log('wrote', out, 'mode 600');
  console.log('threshold', threshold, 'relayers', count);
  for (const r of relayers) {
    console.log(' ', r.cocoAddress, r.evmAddress);
  }
  console.log('\nThis file contains the relayer secrets. Back it up offline.');
  console.log('Never commit it or put it in a web root.');
}

main().catch((err) => {
  console.error('FAILED:', err.message);
  process.exit(1);
});
