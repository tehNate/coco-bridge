#!/usr/bin/env node
'use strict';

/**
 * Deploy the CoCo bridge host factory to Avalanche Fuji or C-Chain.
 *
 * This is the platform-operator step. A host operator uses the factory
 * address with `coco-bridge init --factory`.
 *
 * Dry run:
 *   AVAX_NETWORK=fuji AVAX_DEPLOYER_PRIVATE_KEY=... \
 *   PLATFORM_TAXES=0x... PLATFORM_EXPENSES=0x... \
 *   RELAYER_ADDRESSES=0x...,0x...,0x... \
 *   node scripts/deploy-factory.js
 *
 * Confirm:
 *   ... node scripts/deploy-factory.js --confirm --approval "deploy factory to Fuji"
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ethers } = require('ethers');
const artifact = require('../coco-bridge-avalanche/build/CocoBridgeFactory.json');

const NETWORKS = {
  fuji: {
    rpc: 'https://api.avax-test.network/ext/bc/C/rpc',
    chainId: 43113,
    explorer: 'https://testnet.snowtrace.io',
  },
  mainnet: {
    rpc: 'https://api.avax.network/ext/bc/C/rpc',
    chainId: 43114,
    explorer: 'https://snowtrace.io',
  },
};

const args = process.argv.slice(2);
const networkName = process.env.AVAX_NETWORK || 'fuji';
const network = NETWORKS[networkName];
if (!network) throw new Error(`unknown AVAX_NETWORK ${networkName}`);
const confirm = args.includes('--confirm');
const approvalIndex = args.indexOf('--approval');
const approval = approvalIndex >= 0 ? args[approvalIndex + 1] : '';

const rpc = process.env.AVAX_RPC || network.rpc;
const chainId = Number(process.env.AVAX_CHAIN_ID || network.chainId);
const privateKey = process.env.AVAX_DEPLOYER_PRIVATE_KEY;
if (!privateKey) throw new Error('AVAX_DEPLOYER_PRIVATE_KEY is required');

function req(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

const platformTaxes = req('PLATFORM_TAXES');
const platformExpenses = req('PLATFORM_EXPENSES');
const platformAdmin = process.env.PLATFORM_ADMIN || '';
const platformFeeBps = Number(process.env.PLATFORM_FEE_BPS || 10);
const maxGasPrice = BigInt(process.env.MAX_GAS_PRICE || '50000000000');
const relayers = (process.env.RELAYER_ADDRESSES || '')
  .split(',').map((s) => s.trim()).filter(Boolean);
const threshold = Number(process.env.RELAYER_THRESHOLD || 3);

if (platformFeeBps < 10 || platformFeeBps > 25) {
  throw new Error('PLATFORM_FEE_BPS must be >= 10 (no fee reduction) and <= 25');
}
if (relayers.length < threshold || threshold < 1) {
  throw new Error('RELAYER_ADDRESSES must contain at least RELAYER_THRESHOLD addresses');
}
for (const address of [platformTaxes, platformExpenses, ...relayers]) {
  if (!ethers.isAddress(address)) throw new Error(`invalid address: ${address}`);
}

async function main() {
  const provider = new ethers.JsonRpcProvider(rpc, chainId, { staticNetwork: true });
  const wallet = new ethers.Wallet(privateKey, provider);
  const admin = platformAdmin || wallet.address;
  if (!ethers.isAddress(admin)) throw new Error(`invalid PLATFORM_ADMIN: ${admin}`);
  const balance = await provider.getBalance(wallet.address);

  console.log('network       ', networkName, chainId);
  console.log('rpc           ', rpc);
  console.log('deployer      ', wallet.address, ethers.formatEther(balance), 'AVAX');
  console.log('factory owner ', wallet.address);
  console.log('platformTaxes ', platformTaxes);
  console.log('platformExp   ', platformExpenses);
  console.log('platformAdmin ', admin);
  console.log('platformFee   ', platformFeeBps, 'bps');
  console.log('maxGasPrice   ', maxGasPrice.toString(), 'wei');
  console.log('relayers      ', relayers.join(','));
  console.log('threshold     ', threshold);

  if (!confirm) {
    console.log('\nDRY RUN. Re-run with --confirm --approval "<quote>".');
    return;
  }
  if (!approval) throw new Error('--approval "<quote>" is required with --confirm');
  if (balance === 0n) throw new Error('deployer has no AVAX');

  const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, wallet);
  const contract = await factory.deploy(
    wallet.address,
    platformTaxes,
    platformExpenses,
    admin,
    platformFeeBps,
    maxGasPrice,
    relayers,
    threshold
  );
  const tx = contract.deploymentTransaction();
  await contract.waitForDeployment();
  const address = await contract.getAddress();
  console.log('deployed      ', address, 'tx', tx.hash);

  const state = {
    network: networkName,
    chainId,
    rpc,
    explorer: network.explorer,
    factory: address,
    deployer: wallet.address,
    platformTaxes,
    platformExpenses,
    platformAdmin: admin,
    platformFeeBps,
    maxGasPrice: maxGasPrice.toString(),
    relayers,
    threshold,
    txHash: tx.hash,
    deployedAt: new Date().toISOString(),
    approval,
  };
  const out = process.env.FACTORY_STATE_FILE ||
    path.join(os.homedir(), '.coco-bridge', `factory-${networkName}.json`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  console.log('state         ', out);
}

main().catch((err) => {
  console.error('FAILED:', err.message);
  process.exit(1);
});
