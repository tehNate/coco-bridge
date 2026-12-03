'use strict';

const { ApiPromise, WsProvider } = require('@polkadot/api');
const { Keyring } = require('@polkadot/keyring');
const { cryptoWaitReady, mnemonicGenerate } = require('@polkadot/util-crypto');
const { hexUtf8 } = require('./util');

async function connect(rpc) {
  await cryptoWaitReady();
  const api = await ApiPromise.create({
    provider: new WsProvider(rpc, 15000),
    noInitWarn: true,
  });
  await api.isReady;
  return api;
}

function pairFromMnemonic(mnemonic) {
  const keyring = new Keyring({ type: 'ed25519', ss58Format: 42 });
  return keyring.addFromMnemonic(mnemonic);
}

function newMnemonic() {
  return mnemonicGenerate(12);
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

function findEvent(events, section, method) {
  for (const rec of events || []) {
    if (rec.event.section === section && rec.event.method === method) return rec.event;
  }
  return null;
}

async function submit(api, tx, pair, label) {
  return new Promise((resolve, reject) => {
    let unsub = null;
    let done = false;
    tx.signAndSend(pair, ({ status, dispatchError, events }) => {
      if (done) return;
      if (dispatchError) {
        done = true;
        let msg = dispatchError.toString();
        if (dispatchError.isModule) {
          try {
            const d = api.registry.findMetaError(dispatchError.asModule);
            msg = `${d.section}.${d.name}`;
          } catch (_) {}
        }
        if (unsub) unsub();
        reject(new Error(`${label}: ${msg}`));
      } else if (status.isInBlock) {
        done = true;
        const result = { blockHash: status.asInBlock.toHex(), events };
        if (unsub) unsub();
        resolve(result);
      }
    }).then((u) => { unsub = u; }).catch(reject);
  });
}

async function createHost(api, pair, name) {
  const result = await submit(api, api.tx.bridge.createHost(hexUtf8(name)), pair, 'create_host');
  const event = findEvent(result.events, 'bridge', 'HostCreated');
  if (!event) throw new Error('HostCreated event missing');
  const hostId = Number(eventField(event, 'hostId', 0));
  if (!Number.isInteger(hostId)) throw new Error('HostCreated hostId missing');
  return { hostId, ...result };
}

async function registerHostAsset(api, pair, args) {
  const tx = api.tx.bridge.registerHostAsset(
    Number(args.hostId),
    { Other: 1 },
    args.sourceToken,
    hexUtf8(args.name),
    hexUtf8(args.symbol),
    Number(args.decimals),
    String(args.min),
    String(args.cap)
  );
  const result = await submit(api, tx, pair, `register_host_asset(${args.symbol})`);
  const event = findEvent(result.events, 'bridge', 'HostAssetRegistered');
  if (!event) throw new Error('HostAssetRegistered event missing');
  const assetId = Number(eventField(event, 'assetId', 1));
  if (!Number.isInteger(assetId)) throw new Error('HostAssetRegistered assetId missing');
  return { assetId, ...result };
}

async function configureHostAsset(api, pair, args) {
  const tx = api.tx.bridge.configureHostAsset(
    Number(args.hostId),
    Number(args.assetId),
    String(args.min),
    String(args.cap),
    !!args.active
  );
  return submit(api, tx, pair, `configure_host_asset(${args.assetId})`);
}

async function setHostPaused(api, pair, hostId, paused) {
  return submit(api, api.tx.bridge.setHostPaused(Number(hostId), !!paused), pair, `set_host_paused(${paused})`);
}

async function withdraw(api, pair, args) {
  const dest = String(args.destination).replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]{40}$/.test(dest)) throw new Error('destination must be a 20-byte EVM address');
  const tx = api.tx.bridge.withdraw(
    Number(args.assetId),
    String(args.amount),
    '0x' + dest,
    { Other: 1 }
  );
  return submit(api, tx, pair, 'withdraw');
}

async function assetBalance(api, assetId, address) {
  const account = await api.query.assets.account(Number(assetId), address);
  return account.isSome ? BigInt(account.unwrap().balance.toString()) : 0n;
}

async function hostInfo(api, hostId) {
  const opt = await api.query.bridge.bridgeHosts(Number(hostId));
  if (opt.isNone) return null;
  return opt.unwrap().toJSON();
}

module.exports = {
  connect,
  pairFromMnemonic,
  newMnemonic,
  submit,
  createHost,
  registerHostAsset,
  configureHostAsset,
  setHostPaused,
  withdraw,
  assetBalance,
  hostInfo,
  findEvent,
  eventField,
};
