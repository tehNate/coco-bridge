#!/usr/bin/env node
/**
 * CoCo <-> TRON host relayer (scaffold, Shasta-first).
 *
 * TRON -> CoCo:
 *   CoCoBridgeHost.Locked(token, user, netAmount, cocoAddress)
 *   -> bridge.proposeDeposit(assetId, netAmount, recipient, tronTxId, Tron)
 *   -> remaining CoCo relayers approve
 *
 * CoCo -> TRON:
 *   bridge.WithdrawalInitiated(id, ..., destination, Tron)
 *   -> CoCoBridgeHost.proposeWithdrawal(id, token, tronUser, amount)
 *   -> threshold TRON relayers approveWithdrawal(id)
 *   -> CoCo relayers approveWithdrawal(id) / completeWithdrawal(id)
 *
 * Env:
 *   TRON_FULL_HOST=https://api.shasta.trongrid.io
 *   TRON_PRIVATE_KEYS=key1,key2,key3
 *   TRON_BRIDGE_CONTRACT=T...
 *   TRON_USDT_ADDRESS=TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t
 *   TRON_RELAYER_THRESHOLD=3
 *   TRON_CONFIRMATIONS=19
 *   COCO_WS=ws://127.0.0.1:9944
 *   COCO_SEEDS=//Relayer1,//Relayer2,//Relayer3
 *   COCO_RELAYER_THRESHOLD=3
 *   COCO_BRIDGE_ASSET_ID=0
 *   STATE_FILE=./relayer-host-state.json
 *   DRY_RUN=1
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const TronWeb = require('tronweb');

const { ApiPromise, WsProvider } = require('@polkadot/api');
const { Keyring } = require('@polkadot/keyring');
const { encodeAddress, cryptoWaitReady } = require('@polkadot/util-crypto');

const CFG = {
  tronHost: process.env.TRON_FULL_HOST || 'https://api.shasta.trongrid.io',
  tronKeys: (process.env.TRON_PRIVATE_KEYS || process.env.TRON_PRIVATE_KEY || '')
    .split(',').map((s) => s.trim()).filter(Boolean),
  bridge: process.env.TRON_BRIDGE_CONTRACT || '',
  usdt: process.env.TRON_USDT_ADDRESS || 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
  confirmations: Number(process.env.TRON_CONFIRMATIONS || 19),
  cocoWs: process.env.COCO_WS || 'ws://127.0.0.1:9944',
  cocoSeeds: (process.env.COCO_SEEDS || process.env.COCO_SEED || '//Alice')
    .split(',').map((s) => s.trim()).filter(Boolean),
  assetId: Number(process.env.COCO_BRIDGE_ASSET_ID || 0),
  cocoThreshold: Number(process.env.COCO_RELAYER_THRESHOLD || 1),
  tronThreshold: Number(process.env.TRON_RELAYER_THRESHOLD || 1),
  stateFile: process.env.STATE_FILE || path.join(__dirname, 'relayer-host-state.json'),
  dryRun: process.env.DRY_RUN === '1',
  pollMs: Number(process.env.POLL_MS || 15000),
};

const BRIDGE_ABI = [
  {
    name: 'proposeWithdrawal',
    type: 'function',
    inputs: [
      { name: 'id', type: 'uint256' },
      { name: 'token', type: 'address' },
      { name: 'user', type: 'address' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [],
  },
  {
    name: 'approveWithdrawal',
    type: 'function',
    inputs: [{ name: 'id', type: 'uint256' }],
    outputs: [],
  },
];

function loadState() {
  try { return JSON.parse(fs.readFileSync(CFG.stateFile, 'utf8')); } catch (_) {
    return { processedDeposits: {}, processedWithdrawals: {}, tronByCoco: {}, lastTronTs: 0 };
  }
}
function saveState(s) {
  fs.writeFileSync(CFG.stateFile, JSON.stringify(s, null, 2) + '\n', { mode: 0o600 });
}
function log(...args) { console.log(new Date().toISOString(), ...args); }
function bytes32ToSs58(value) {
  const hex = String(value).replace(/^0x/, '');
  if (hex.length !== 64) throw new Error(`bad cocoAddress: ${value}`);
  return encodeAddress('0x' + hex, 42);
}
function sameTronAddress(a, b, tron) {
  try { return tron.address.toHex(a).toLowerCase() === tron.address.toHex(b).toLowerCase(); }
  catch (_) { return String(a).toLowerCase() === String(b).toLowerCase(); }
}
function isTronDest(dest) {
  if (!dest) return false;
  if (typeof dest === 'object') return dest.Tron !== undefined || dest.tron !== undefined;
  return dest === 'Tron';
}
function destinationToTron(dest, tron) {
  if (typeof dest === 'string') {
    if (dest.startsWith('T')) return dest;
    const hex = dest.replace(/^0x/, '');
    if (hex.length === 40) return tron.address.fromHex('41' + hex);
    if (hex.length === 42 && hex.startsWith('41')) return tron.address.fromHex(hex);
    throw new Error(`cannot decode TRON destination ${dest}`);
  }
  if (Array.isArray(dest)) return destinationToTron(Buffer.from(dest).toString('hex'), tron);
  throw new Error('missing TRON destination');
}
async function waitForTron(tron, txid) {
  for (let i = 0; i < 60; i++) {
    const info = await tron.trx.getTransactionInfo(txid);
    if (info && info.blockNumber) {
      const now = await tron.trx.getCurrentBlock();
      if (now.block_header.raw_data.number - info.blockNumber >= CFG.confirmations) return info;
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error(`TRON tx not solid: ${txid}`);
}
function eventField(event, name, index) {
  if (!event) return undefined;
  try {
    const human = event.data.toHuman();
    if (human && human[name] !== undefined) return human[name];
  } catch (_) {}
  try {
    const json = event.data.toJSON();
    if (Array.isArray(json) && json[index] !== undefined) return json[index];
    if (json && json[name] !== undefined) return json[name];
  } catch (_) {}
  return undefined;
}
async function submitCoco(api, tx, signer, label) {
  return new Promise((resolve, reject) => {
    let unsub = null, done = false;
    tx.signAndSend(signer, ({ status, dispatchError, events }) => {
      if (done) return;
      if (dispatchError) {
        done = true;
        let msg = dispatchError.toString();
        if (dispatchError.isModule) {
          try { const d = api.registry.findMetaError(dispatchError.asModule); msg = `${d.section}.${d.name}`; } catch (_) {}
        }
        if (unsub) unsub();
        reject(new Error(`${label}: ${msg}`));
      } else if (status.isInBlock) {
        done = true;
        const out = { blockHash: status.asInBlock.toHex(), events };
        if (unsub) unsub();
        resolve(out);
      }
    }).then((u) => { unsub = u; }).catch(reject);
  });
}

let trons = [];
let cocoPairs = [];
let primaryTron = null;

async function main() {
  if (!CFG.tronKeys.length) throw new Error('TRON_PRIVATE_KEYS / TRON_PRIVATE_KEY is required');
  if (!CFG.bridge) throw new Error('TRON_BRIDGE_CONTRACT is required');
  if (!CFG.cocoSeeds.length) throw new Error('COCO_SEEDS / COCO_SEED is required');
  await cryptoWaitReady();

  trons = CFG.tronKeys.map((privateKey) => new TronWeb({ fullHost: CFG.tronHost, privateKey }));
  primaryTron = trons[0];
  const primaryAddress = primaryTron.address.fromPrivateKey(CFG.tronKeys[0]);

  const keyring = new Keyring({ type: 'sr25519', ss58Format: 42 });
  cocoPairs = CFG.cocoSeeds.map((seed) =>
    seed.includes(' ') ? keyring.addFromMnemonic(seed) : keyring.addFromUri(seed)
  );

  const api = await ApiPromise.create({ provider: new WsProvider(CFG.cocoWs, 15000), noInitWarn: true });
  await api.isReady;
  log('tron relayer', primaryAddress, 'coco', cocoPairs.map((p) => p.address).join(','),
    'asset', CFG.assetId, 'tronThreshold', CFG.tronThreshold, 'cocoThreshold', CFG.cocoThreshold,
    'dryRun', CFG.dryRun);

  const state = loadState();
  let running = true;
  process.on('SIGINT', () => { running = false; });
  process.on('SIGTERM', () => { running = false; });

  while (running) {
    try {
      await scanTronDeposits(api, state);
      await scanCocoWithdrawals(api, state);
      saveState(state);
    } catch (e) {
      log('cycle error:', e.message);
    }
    await new Promise((r) => setTimeout(r, CFG.pollMs));
  }
  await api.disconnect();
}

async function scanTronDeposits(api, state) {
  const events = await primaryTron.getEventResult(CFG.bridge, {
    eventName: 'Locked',
    sinceTimestamp: state.lastTronTs || 0,
    onlyConfirmed: true,
  });
  for (const ev of events || []) {
    const txid = ev.transaction_id || ev.transactionId;
    if (!txid || state.processedDeposits[txid]) continue;
    const r = ev.result || {};
    if (!sameTronAddress(r.token, CFG.usdt, primaryTron)) {
      log('skip unsupported token', r.token, txid);
      continue;
    }
    const recipient = bytes32ToSs58(r.cocoAddress);
    const amount = String(r.amount);
    log('TRON deposit', txid, recipient, amount);
    if (!CFG.dryRun) {
      const proposed = await submitCoco(
        api,
        api.tx.bridge.proposeDeposit(CFG.assetId, amount, recipient, txid, 'Tron'),
        cocoPairs[0],
        'proposeDeposit'
      );
      const event = (proposed.events || [])
        .map((rec) => rec.event)
        .find((e) => e.section === 'bridge' && e.method === 'DepositProposed');
      const depositId = Number(eventField(event, 'depositId', 0));
      if (!Number.isInteger(depositId)) throw new Error('DepositProposed id missing');
      for (let i = 1; i < Math.min(CFG.cocoThreshold, cocoPairs.length); i++) {
        await submitCoco(api, api.tx.bridge.approveDeposit(depositId), cocoPairs[i], 'approveDeposit');
      }
    }
    state.processedDeposits[txid] = true;
    state.tronByCoco[recipient] = r.sender;
    if (ev.timestamp) state.lastTronTs = Math.max(state.lastTronTs || 0, Number(ev.timestamp));
  }
}

async function scanCocoWithdrawals(api, state) {
  const header = await api.rpc.chain.getHeader();
  const from = Math.max(1, header.number.toNumber() - 50);
  for (let n = from; n <= header.number.toNumber(); n++) {
    const hash = await api.rpc.chain.getBlockHash(n);
    const events = await api.query.system.events.at(hash);
    for (const record of events) {
      const { event } = record;
      if (event.section !== 'bridge' || event.method !== 'WithdrawalInitiated') continue;
      const data = event.data.toJSON();
      const id = Number(data.withdrawal_id);
      if (state.processedWithdrawals[id]) continue;
      if (!isTronDest(data.dest_chain)) continue;
      const tronUser = destinationToTron(data.destination, trons[0]);
      log('CoCo withdrawal', id, data.sender, '->', tronUser, data.amount);
      if (!CFG.dryRun) {
        const txid = await primaryTron
          .contract(BRIDGE_ABI, CFG.bridge)
          .proposeWithdrawal(id, CFG.usdt, tronUser, String(data.amount))
          .send({ feeLimit: 100 * 1e6, shouldPollResponse: false });
        await waitForTron(trons[0], txid);
        for (let i = 0; i < Math.min(CFG.tronThreshold, trons.length); i++) {
          const b = await trons[i].contract(BRIDGE_ABI, CFG.bridge);
          const atx = await b.approveWithdrawal(id).send({
            feeLimit: 100 * 1e6,
            shouldPollResponse: false,
          });
          await waitForTron(trons[i], atx);
        }
        for (let i = 0; i < Math.min(CFG.cocoThreshold, cocoPairs.length); i++) {
          const tx = CFG.cocoThreshold > 1
            ? api.tx.bridge.approveWithdrawal(id)
            : api.tx.bridge.completeWithdrawal(id);
          await submitCoco(api, tx, cocoPairs[i], 'approveWithdrawal');
        }
      }
      state.processedWithdrawals[id] = true;
    }
  }
}

main().catch((e) => {
  console.error('FAIL', e.message);
  process.exit(1);
});
