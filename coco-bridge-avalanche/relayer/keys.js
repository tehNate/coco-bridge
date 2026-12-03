'use strict';

const fs = require('node:fs');
const { Keyring } = require('@polkadot/keyring');
const { cryptoWaitReady } = require('@polkadot/util-crypto');
const { Wallet } = require('ethers');

/**
 * Load the 5 operator keys. Each operator has one sr25519 CoCo key and one
 * secp256k1 Avalanche key. The file is root-only and never committed.
 */
async function loadKeys(file) {
  await cryptoWaitReady();
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(data.relayers) || data.relayers.length !== 5) {
    throw new Error('relayer-keys: expected exactly 5 relayers');
  }
  if (Number(data.threshold) !== 3) {
    throw new Error('relayer-keys: expected threshold 3');
  }

  const keyring = new Keyring({ type: 'sr25519', ss58Format: 42 });
  const relayers = data.relayers.map((entry, index) => {
    if (!entry.cocoSeed || !entry.evmPrivateKey) {
      throw new Error(`relayer ${index}: missing cocoSeed or evmPrivateKey`);
    }
    const coco = keyring.addFromUri(entry.cocoSeed);
    const evm = new Wallet(entry.evmPrivateKey);
    if (entry.cocoAddress && entry.cocoAddress !== coco.address) {
      throw new Error(`relayer ${index}: cocoAddress mismatch`);
    }
    if (
      entry.evmAddress &&
      entry.evmAddress.toLowerCase() !== evm.address.toLowerCase()
    ) {
      throw new Error(`relayer ${index}: evmAddress mismatch`);
    }
    return {
      index,
      coco,
      evm,
      cocoAddress: coco.address,
      evmAddress: evm.address,
    };
  });

  if (new Set(relayers.map((r) => r.cocoAddress)).size !== relayers.length) {
    throw new Error('relayer-keys: duplicate CoCo address');
  }
  if (
    new Set(relayers.map((r) => r.evmAddress.toLowerCase())).size !==
    relayers.length
  ) {
    throw new Error('relayer-keys: duplicate EVM address');
  }

  return { relayers, threshold: 3, unregistered: undefined };
}

module.exports = { loadKeys };
