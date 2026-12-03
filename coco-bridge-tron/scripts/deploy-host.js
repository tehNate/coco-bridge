#!/usr/bin/env node
'use strict';

/**
 * Deploy CoCoBridgeHost to TRON Shasta or mainnet.
 *
 * Dry run:
 *   TRON_NETWORK=shasta \
 *   TRON_DEPLOYER_PRIVATE_KEY=... \
 *   TRON_HOST_TAXES=T... TRON_HOST_EXPENSES=T... \
 *   TRON_PLATFORM_TAXES=T... TRON_PLATFORM_EXPENSES=T... \
 *   TRON_PLATFORM_ADMIN=T... \
 *   TRON_RELAYERS=T...,T...,T... TRON_RELAYER_THRESHOLD=3 \
 *   node scripts/deploy-host.js
 *
 * Confirm:
 *   ... --confirm --approval "deploy TRON host to Shasta"
 */

const fs = require('node:fs');
const path = require('node:path');
const TronWeb = require('tronweb');

const artifact = require('../build/contracts/CoCoBridgeHost.json');
const args = process.argv.slice(2);
const confirm = args.includes('--confirm');
const approvalIndex = args.indexOf('--approval');
const approval = approvalIndex >= 0 ? args[approvalIndex + 1] : '';

const NETWORKS = {
  shasta: { fullHost: 'https://api.shasta.trongrid.io', explorer: 'https://shasta.tronscan.org' },
  mainnet: { fullHost: 'https://api.trongrid.io', explorer: 'https://tronscan.org' },
};
const networkName = process.env.TRON_NETWORK || 'shasta';
const network = NETWORKS[networkName];
if (!network) throw new Error(`unknown TRON_NETWORK ${networkName}`);

const privateKey = process.env.TRON_DEPLOYER_PRIVATE_KEY || process.env.TRON_RELAYER_PRIVATE_KEY;
if (!privateKey) throw new Error('TRON_DEPLOYER_PRIVATE_KEY is required');

function req(name) {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is required`);
  return v;
}
const hostTaxes = req('TRON_HOST_TAXES');
const hostExpenses = req('TRON_HOST_EXPENSES');
const platformTaxes = req('TRON_PLATFORM_TAXES');
const platformExpenses = req('TRON_PLATFORM_EXPENSES');
const platformAdmin = req('TRON_PLATFORM_ADMIN');
const relayers = req('TRON_RELAYERS').split(',').map((s) => s.trim()).filter(Boolean);
const threshold = Number(process.env.TRON_RELAYER_THRESHOLD || 3);
const hostFeeBps = Number(process.env.TRON_HOST_FEE_BPS || 20);
const platformFeeBps = Number(process.env.TRON_PLATFORM_FEE_BPS || 10);
if (platformFeeBps < 10) throw new Error('platform fee must be >= 10 bps (no fee reduction)');
if (relayers.length < threshold || threshold < 1) throw new Error('invalid relayer threshold');
if (hostFeeBps < 0 || hostFeeBps > 100) throw new Error('host fee must be 0..100 bps');
if (platformFeeBps < 0 || platformFeeBps > 25) throw new Error('platform fee must be 0..25 bps');

async function main() {
  const tron = new TronWeb({ fullHost: network.fullHost, privateKey });
  const owner = tron.address.fromPrivateKey(privateKey);
  console.log('network       ', networkName);
  console.log('owner         ', owner);
  console.log('hostTaxes     ', hostTaxes);
  console.log('hostExpenses  ', hostExpenses);
  console.log('platformTaxes ', platformTaxes);
  console.log('platformExp   ', platformExpenses);
  console.log('platformAdmin ', platformAdmin);
  console.log('hostFeeBps    ', hostFeeBps);
  console.log('platformFee   ', platformFeeBps);
  console.log('relayers      ', relayers.join(','));
  console.log('threshold     ', threshold);

  if (!confirm) {
    console.log('\nDRY RUN. Re-run with --confirm --approval "<quote>".');
    return;
  }
  if (!approval) throw new Error('--approval "<quote>" is required with --confirm');

  const instance = await tron.contract().new({
    abi: artifact.abi,
    bytecode: artifact.bytecode,
    parameters: [
      owner,
      hostTaxes,
      hostExpenses,
      platformTaxes,
      platformExpenses,
      platformAdmin,
      hostFeeBps,
      platformFeeBps,
      relayers,
      threshold,
    ],
    feeLimit: 1000 * 1e6,
    callValue: 0,
    userFeePercentage: 100,
    shouldPollResponse: true,
  });
  const address = instance.address;
  console.log('deployed      ', address);

  const state = {
    network: networkName,
    contract: address,
    owner,
    hostTaxes,
    hostExpenses,
    platformTaxes,
    platformExpenses,
    platformAdmin,
    hostFeeBps,
    platformFeeBps,
    relayers,
    threshold,
    explorer: `${network.explorer}/#/contract/${address}`,
    deployedAt: new Date().toISOString(),
    approval,
  };
  const out = process.env.TRON_STATE_FILE || path.join(__dirname, '..', `host-${networkName}.json`);
  fs.writeFileSync(out, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  console.log('state         ', out);
}

main().catch((err) => {
  console.error('FAILED:', err.message);
  process.exit(1);
});
