'use strict';

const { ApiPromise, WsProvider } = require('@polkadot/api');

function primitive(value) {
  if (value === null || value === undefined) return value;
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }
  if (typeof value.toJSON === 'function') {
    const json = value.toJSON();
    if (typeof json === 'string' && /^0x[0-9a-f]+$/i.test(json)) {
      const text = value.toString();
      if (/^\d+$/.test(text)) return text;
    }
    return json;
  }
  return value;
}

function eventToObject(event) {
  const data = event.data;
  const out = {};
  for (const key of Object.keys(data)) {
    if (/^\d+$/.test(key)) continue;
    if (
      key === 'registry' ||
      key === 'createdAtHash' ||
      key === 'initialU8aLength' ||
      key === 'isStorageFallback'
    ) {
      continue;
    }
    out[key] = primitive(data[key]);
  }
  return out;
}

function bytesHex(value) {
  if (typeof value === 'string' && value.startsWith('0x')) return value;
  if (Buffer.isBuffer(value)) return `0x${value.toString('hex')}`;
  if (value instanceof Uint8Array) {
    return `0x${Buffer.from(value).toString('hex')}`;
  }
  if (typeof value === 'string') {
    return `0x${Buffer.from(value, 'utf8').toString('hex')}`;
  }
  throw new Error('bytesHex: unsupported value');
}

async function connect(ws) {
  return ApiPromise.create({
    provider: new WsProvider(ws, 15000),
    noInitWarn: true,
  });
}

function submit(api, tx, signer, label, timeoutMs = 240000) {
  return new Promise((resolve, reject) => {
    let unsubscribe;
    let inBlock = null;
    let settled = false;

    const timer = setTimeout(
      () => finish(reject, new Error(`${label}: timeout`)),
      timeoutMs
    );

    function finish(fn, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (unsubscribe) Promise.resolve(unsubscribe()).catch(() => {});
      fn(value);
    }

    tx.signAndSend(signer, (result) => {
      const { status, events, dispatchError, txHash } = result;
      if (dispatchError) {
        let message = dispatchError.toString();
        if (dispatchError.isModule) {
          try {
            const decoded = api.registry.findMetaError(dispatchError.asModule);
            message = `${decoded.section}.${decoded.name}`;
          } catch (_) {}
        }
        finish(reject, new Error(`${label}: ${message}`));
        return;
      }
      if (status.isInBlock) {
        inBlock = {
          block: status.asInBlock.toHex(),
          txHash: txHash.toHex(),
          events: (events || []).map((record) => record.event),
        };
      }
      if (status.isFinalized) {
        finish(resolve, {
          ...(inBlock || {}),
          finalized: status.asFinalized.toHex(),
          txHash: txHash.toHex(),
        });
      }
    })
      .then((unsub) => {
        unsubscribe = unsub;
      })
      .catch((err) => finish(reject, err));
  });
}

async function finalizedNumber(api) {
  const hash = await api.rpc.chain.getFinalizedHead();
  const header = await api.rpc.chain.getHeader(hash);
  return header.number.toNumber();
}

async function scanWithdrawals(api, fromBlock, toBlock) {
  const out = [];
  for (let n = fromBlock; n <= toBlock; n++) {
    const hash = await api.rpc.chain.getBlockHash(n);
    const events = await api.query.system.events.at(hash);
    for (const record of events) {
      const { event } = record;
      if (event.section !== 'bridge' || event.method !== 'WithdrawalInitiated') {
        continue;
      }
      out.push({
        blockNumber: n,
        blockHash: hash.toHex(),
        data: eventToObject(event),
      });
    }
  }
  return out;
}

async function proposeDeposit(
  api,
  signer,
  assetId,
  amount,
  recipient,
  sourceTxHash,
  sourceChain
) {
  const tx = api.tx.bridge.proposeDeposit(
    assetId,
    String(amount),
    recipient,
    bytesHex(sourceTxHash),
    sourceChain
  );
  const result = await submit(api, tx, signer, 'proposeDeposit');
  const event = (result.events || []).find(
    (e) => e.section === 'bridge' && e.method === 'DepositProposed'
  );
  const data = event ? eventToObject(event) : null;
  return {
    ...result,
    depositId: data ? Number(data.deposit_id ?? data.depositId) : null,
  };
}

async function approveDeposit(api, signer, depositId) {
  const tx = api.tx.bridge.approveDeposit(depositId);
  return submit(api, tx, signer, `approveDeposit(${depositId})`);
}

async function getDeposit(api, depositId) {
  const info = await api.query.bridge.pendingDeposits(depositId);
  return info.isSome ? info.unwrap().toJSON() : null;
}

async function getWithdrawal(api, withdrawalId) {
  const info = await api.query.bridge.pendingWithdrawals(withdrawalId);
  return info.isSome ? info.unwrap().toJSON() : null;
}

async function getRelayers(api) {
  const relayers = await api.query.bridge.relayers();
  return relayers.toJSON();
}

async function getConfig(api) {
  const config = await api.query.bridge.bridgeConfigStore();
  return config.toJSON();
}

async function isSourceTxProcessed(api, sourceTxHash) {
  const value = await api.query.bridge.processedSourceTxs(
    bytesHex(sourceTxHash)
  );
  return value.toJSON() === true;
}

/**
 * Find a deposit by its source transaction hash. Used when a proposal
 * succeeded but the relayer restarted before recording the id.
 */
async function findDepositBySource(api, sourceTxHash) {
  const nonce = Number(await api.query.bridge.depositNonce());
  for (let id = 0; id < nonce; id++) {
    const info = await api.query.bridge.pendingDeposits(id);
    if (!info.isSome) continue;
    const data = info.unwrap().toJSON();
    const raw = data.source_tx_hash ?? data.sourceTxHash;
    if (!raw) continue;
    const text = Buffer.from(String(raw).replace(/^0x/, ''), 'hex').toString(
      'utf8'
    );
    if (text === sourceTxHash) return { id, data };
  }
  return null;
}

/**
 * Submit enough approvals to reach the pallet threshold. The proposer counts
 * as the first approval for deposits; withdrawals start with no approvals.
 */
async function approveWithdrawal(api, relayers, withdrawalId, threshold) {
  let info = await getWithdrawal(api, withdrawalId);
  if (!info) throw new Error(`withdrawal ${withdrawalId} not found`);
  if (info.status === 'Completed') return { completed: true, txs: [] };

  const txs = [];
  for (const relayer of relayers) {
    const approvals = new Set((info.approvals || []).map(String));
    if (approvals.size >= threshold) break;
    if (approvals.has(relayer.cocoAddress)) continue;
    const result = await submit(
      api,
      api.tx.bridge.approveWithdrawal(withdrawalId),
      relayer.coco,
      `approveWithdrawal(${withdrawalId})`
    );
    txs.push(result.txHash);
    info = await getWithdrawal(api, withdrawalId);
    if (info.status === 'Completed') break;
  }
  const finalInfo = await getWithdrawal(api, withdrawalId);
  return {
    completed: finalInfo ? finalInfo.status === 'Completed' : false,
    status: finalInfo ? finalInfo.status : 'NotFound',
    txs,
  };
}

module.exports = {
  connect,
  bytesHex,
  eventToObject,
  submit,
  finalizedNumber,
  scanWithdrawals,
  proposeDeposit,
  approveDeposit,
  getDeposit,
  getWithdrawal,
  getRelayers,
  getConfig,
  isSourceTxProcessed,
  findDepositBySource,
  approveWithdrawal,
};
