'use strict';

const { ethers } = require('ethers');
const { encodeAddress } = require('@polkadot/util-crypto');

const { loadKeys } = require('./keys');
const { Store } = require('./db');
const coco = require('./coco');
const avax = require('./avax');
const signer = require('./signer');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const AVALANCHE_SOURCE = { Other: 1 };

class Relayer {
  constructor(config) {
    this.config = config;
    this.running = false;
    this.api = null;
    this.provider = null;
    this.contract = null;
    this.store = null;
    this.relayers = null;
    this.threshold = 3;
    this.lastAvax = 0;
    this.lastCoco = 0;
  }

  log(...args) {
    console.log(new Date().toISOString(), ...args);
  }

  async init() {
    const { relayers, threshold } = await loadKeys(this.config.keysFile);
    this.relayers = relayers;
    this.threshold = threshold;
    this.store = new Store(this.config.stateDb);
    this.api = await coco.connect(this.config.cocoWs);

    const { provider, contract } = avax.connect(this.config, relayers);
    this.provider = provider;
    this.contract = contract;

    const spec = Number(this.api.runtimeVersion.specVersion);
    if (spec < 111) throw new Error(`CoCo spec ${spec} is below 111`);

    const network = await provider.getNetwork();
    if (Number(network.chainId) !== this.config.avaxChainId) {
      throw new Error(
        `Avalanche chainId ${network.chainId} != ${this.config.avaxChainId}`
      );
    }

    const contractThreshold = Number(await contract.threshold());
    if (contractThreshold !== threshold) {
      throw new Error(
        `contract threshold ${contractThreshold} != ${threshold}`
      );
    }
    for (const relayer of relayers) {
      if (!(await contract.isRelayer(relayer.evmAddress))) {
        throw new Error(`contract is missing relayer ${relayer.evmAddress}`);
      }
    }

    const cocoRelayers = (await coco.getRelayers(this.api)).map(String);
    for (const relayer of relayers) {
      if (!cocoRelayers.includes(relayer.cocoAddress)) {
        throw new Error(`CoCo is missing relayer ${relayer.cocoAddress}`);
      }
    }
    const cocoConfig = await coco.getConfig(this.api);
    const cocoThreshold = Number(
      cocoConfig.relayerThreshold ?? cocoConfig.relayer_threshold
    );
    if (cocoThreshold !== threshold) {
      throw new Error(`CoCo threshold ${cocoThreshold} != ${threshold}`);
    }

    const savedAvax = this.store.getMeta('lastAvaxBlock');
    if (savedAvax) {
      this.lastAvax = Number(savedAvax);
    } else {
      const latest = await provider.getBlockNumber();
      this.lastAvax = Math.max(
        this.config.startBlock,
        latest - this.config.avaxConfirmations - 100
      );
      this.store.setMeta('lastAvaxBlock', this.lastAvax);
    }

    const savedCoco = this.store.getMeta('lastCocoBlock');
    if (savedCoco) {
      this.lastCoco = Number(savedCoco);
    } else {
      const finalized = await coco.finalizedNumber(this.api);
      this.lastCoco = Math.max(this.config.startBlock, finalized - 100);
      this.store.setMeta('lastCocoBlock', this.lastCoco);
    }

    this.log('relayer ready', {
      avaxChainId: Number(network.chainId),
      bridge: this.config.bridgeAddress,
      cocoSpec: spec,
      relayers: relayers.length,
      threshold,
      lastAvax: this.lastAvax,
      lastCoco: this.lastCoco,
      dryRun: this.config.dryRun,
    });
  }

  async start() {
    await this.init();
    this.running = true;
    while (this.running) {
      try {
        await this.tick();
      } catch (err) {
        this.log('tick error:', err.message);
      }
      await sleep(this.config.pollMs);
    }
  }

  stop() {
    this.running = false;
  }

  async close() {
    this.running = false;
    if (this.api) await this.api.disconnect();
    if (this.store) this.store.close();
  }

  async tick() {
    await this.processDeposits();
    await this.processWithdrawals();
    await this.retryPending();
  }

  // ------------------------------------------------------------------
  // Avalanche -> CoCo
  // ------------------------------------------------------------------

  async processDeposits() {
    const latest = await this.provider.getBlockNumber();
    const safe = latest - this.config.avaxConfirmations;
    if (safe <= this.lastAvax) return;

    const from = this.lastAvax + 1;
    const to = Math.min(safe, this.lastAvax + this.config.maxBatch);
    const events = await avax.scanLocked(this.contract, from, to);
    this.log(`deposits: blocks ${from}-${to}, events ${events.length}`);

    for (const event of events) {
      try {
        await this.handleDeposit(event);
      } catch (err) {
        this.log(
          'deposit error',
          event.transactionHash,
          event.index,
          err.message
        );
      }
    }

    this.lastAvax = to;
    this.store.setMeta('lastAvaxBlock', to);
  }

  async handleDeposit(event) {
    const sourceTxHash = `${event.transactionHash}:${event.index}`;
    const existing = this.store.getDeposit(sourceTxHash);
    if (existing && existing.status === 'completed') return;

    const block = await this.provider.getBlock(event.blockNumber);
    if (!block || block.hash !== event.blockHash) {
      this.log('deposit reorg, skip', sourceTxHash);
      return;
    }

    const asset = event.args.asset;
    let assetId;
    if (asset === ethers.ZeroAddress) {
      assetId = this.config.cocoAssetAvax;
    } else if (asset.toLowerCase() === this.config.usdcAddress.toLowerCase()) {
      assetId = this.config.cocoAssetUsdc;
    } else {
      this.log('deposit unsupported asset', asset);
      return;
    }

    const row = {
      source_tx_hash: sourceTxHash,
      avax_tx_hash: event.transactionHash,
      log_index: event.index,
      asset,
      amount: event.args.amount.toString(),
      coco_address: encodeAddress(event.args.cocoAddress, 42),
      status: 'pending',
    };

    if (this.config.dryRun) {
      this.log('DRY deposit', {
        sourceTxHash,
        asset,
        assetId,
        amount: row.amount,
        recipient: row.coco_address,
      });
      return;
    }

    if (!existing) this.store.insertDeposit(row);
    await this.submitDeposit(existing || row);
  }

  async submitDeposit(row) {
    const assetId =
      row.asset === ethers.ZeroAddress
        ? this.config.cocoAssetAvax
        : this.config.cocoAssetUsdc;

    try {
      if (await coco.isSourceTxProcessed(this.api, row.source_tx_hash)) {
        const found = await coco.findDepositBySource(
          this.api,
          row.source_tx_hash
        );
        if (!found) {
          throw new Error('source tx is processed but deposit was not found');
        }
        await this.finishDepositApprovals(found.id, found.data);
        return;
      }

      const idBefore = Number(await this.api.query.bridge.depositNonce());
      const proposed = await coco.proposeDeposit(
        this.api,
        this.relayers[0].coco,
        assetId,
        row.amount,
        row.coco_address,
        row.source_tx_hash,
        AVALANCHE_SOURCE
      );
      const depositId = proposed.depositId ?? idBefore;
      this.store.updateDeposit(
        row.source_tx_hash,
        'pending',
        depositId,
        proposed.txHash,
        null
      );

      for (let i = 1; i < this.threshold; i++) {
        await coco.approveDeposit(
          this.api,
          this.relayers[i].coco,
          depositId
        );
      }

      const info = await coco.getDeposit(this.api, depositId);
      if (!info || info.status !== 'Completed') {
        throw new Error(
          `deposit ${depositId} status ${info ? info.status : 'NotFound'}`
        );
      }
      this.store.updateDeposit(
        row.source_tx_hash,
        'completed',
        depositId,
        proposed.txHash,
        null
      );
      this.log(
        'deposit completed',
        row.source_tx_hash,
        '->',
        depositId,
        row.coco_address,
        row.amount
      );
    } catch (err) {
      this.store.updateDeposit(
        row.source_tx_hash,
        'failed',
        row.coco_deposit_id || null,
        null,
        err.message
      );
      throw err;
    }
  }

  async finishDepositApprovals(depositId, info) {
    const approvals = new Set((info.approvals || []).map(String));
    for (const relayer of this.relayers) {
      if (approvals.size >= this.threshold) break;
      if (approvals.has(relayer.cocoAddress)) continue;
      await coco.approveDeposit(this.api, relayer.coco, depositId);
      approvals.add(relayer.cocoAddress);
    }
    const finalInfo = await coco.getDeposit(this.api, depositId);
    if (!finalInfo || finalInfo.status !== 'Completed') {
      throw new Error(
        `deposit ${depositId} status ${finalInfo ? finalInfo.status : 'NotFound'}`
      );
    }
    const row = this.store.retryDeposits(1000).find(
      (r) => Number(r.coco_deposit_id) === Number(depositId)
    );
    if (row) {
      this.store.updateDeposit(
        row.source_tx_hash,
        'completed',
        depositId,
        null,
        null
      );
    }
    this.log('deposit completed (existing)', depositId);
  }

  // ------------------------------------------------------------------
  // CoCo -> Avalanche
  // ------------------------------------------------------------------

  async processWithdrawals() {
    const finalized = await coco.finalizedNumber(this.api);
    if (finalized <= this.lastCoco) return;

    const from = this.lastCoco + 1;
    const to = Math.min(finalized, this.lastCoco + this.config.maxBatch);
    const events = await coco.scanWithdrawals(this.api, from, to);
    this.log(`withdrawals: blocks ${from}-${to}, events ${events.length}`);

    for (const event of events) {
      try {
        await this.handleWithdrawal(event);
      } catch (err) {
        this.log('withdrawal error', event.blockNumber, err.message);
      }
    }

    this.lastCoco = to;
    this.store.setMeta('lastCocoBlock', to);
  }

  async handleWithdrawal(event) {
    const data = event.data;
    const withdrawalId = Number(data.withdrawalId ?? data.withdrawal_id);
    const existing = this.store.getWithdrawal(withdrawalId);
    if (existing && existing.status === 'completed') return;

    const destinationChain = data.destChain ?? data.dest_chain;
    if (!this.isAvalancheDestination(destinationChain)) {
      this.log(
        'skip non-Avalanche withdrawal',
        withdrawalId,
        JSON.stringify(destinationChain)
      );
      return;
    }

    const assetId = Number(data.assetId ?? data.asset_id);
    let asset;
    if (assetId === this.config.cocoAssetAvax) asset = ethers.ZeroAddress;
    else if (assetId === this.config.cocoAssetUsdc) {
      asset = ethers.getAddress(this.config.usdcAddress);
    } else {
      this.log('withdrawal unsupported asset', withdrawalId, assetId);
      return;
    }

    const amount = BigInt(data.amount);
    const destination = this.normalizeAddress(data.destination);
    if (!destination) {
      this.log('withdrawal bad destination', withdrawalId, data.destination);
      return;
    }

    const info = await coco.getWithdrawal(this.api, withdrawalId);
    if (!info) {
      this.log('withdrawal not found', withdrawalId);
      return;
    }
    if (info.status === 'Completed') {
      this.store.updateWithdrawal(withdrawalId, 'completed', null, null);
      return;
    }

    if (this.config.dryRun) {
      this.log('DRY withdrawal', {
        withdrawalId,
        assetId,
        amount: amount.toString(),
        destination,
      });
      return;
    }

    const row = {
      withdrawal_id: withdrawalId,
      coco_block: event.blockNumber,
      asset_id: assetId,
      amount: amount.toString(),
      destination,
      status: 'pending',
    };
    if (!existing) this.store.insertWithdrawal(row);
    await this.submitWithdrawal(existing || row);
  }

  async submitWithdrawal(row) {
    try {
      const info = await coco.getWithdrawal(this.api, row.withdrawal_id);
      if (!info) throw new Error('withdrawal not found');
      if (info.status === 'Completed') {
        this.store.updateWithdrawal(
          row.withdrawal_id,
          'completed',
          row.avax_tx_hash || null,
          null
        );
        return;
      }

      const asset =
        Number(row.asset_id) === this.config.cocoAssetAvax
          ? ethers.ZeroAddress
          : ethers.getAddress(this.config.usdcAddress);
      const amount = BigInt(row.amount);

      let releaseHash = row.avax_tx_hash || null;
      try {
        if (!releaseHash) {
          const signatures = await signer.signWithdrawal(
            this.relayers,
            this.threshold,
            this.config.avaxChainId,
            this.config.bridgeAddress,
            row.withdrawal_id,
            asset,
            row.destination,
            amount,
            this.config.domainName
          );
          const receipt = await avax.release(
            this.contract,
            asset,
            row.withdrawal_id,
            row.destination,
            amount,
            signatures,
            this.config.avaxConfirmations
          );
          releaseHash = receipt.hash;
          this.store.updateWithdrawal(
            row.withdrawal_id,
            'pending',
            releaseHash,
            null
          );
        }
      } catch (err) {
        if (!/AlreadyProcessed/i.test(String(err.message))) throw err;
        this.log('release already processed', row.withdrawal_id);
      }

      const approvals = await coco.approveWithdrawal(
        this.api,
        this.relayers,
        row.withdrawal_id,
        this.threshold
      );
      if (!approvals.completed) {
        throw new Error(
          `CoCo withdrawal ${row.withdrawal_id} not completed (${approvals.status})`
        );
      }

      this.store.updateWithdrawal(
        row.withdrawal_id,
        'completed',
        releaseHash,
        null
      );
      this.log(
        'withdrawal completed',
        row.withdrawal_id,
        row.destination,
        amount.toString(),
        releaseHash
      );
    } catch (err) {
      this.store.updateWithdrawal(
        row.withdrawal_id,
        'failed',
        row.avax_tx_hash || null,
        err.message
      );
      throw err;
    }
  }

  // ------------------------------------------------------------------
  // Retries
  // ------------------------------------------------------------------

  async retryPending() {
    if (this.config.dryRun) return;

    for (const row of this.store.retryDeposits(10)) {
      try {
        await this.submitDeposit(row);
      } catch (err) {
        this.log('retry deposit error', row.source_tx_hash, err.message);
      }
    }

    for (const row of this.store.retryWithdrawals(10)) {
      try {
        await this.submitWithdrawal(row);
      } catch (err) {
        this.log('retry withdrawal error', row.withdrawal_id, err.message);
      }
    }
  }

  // ------------------------------------------------------------------
  // Helpers
  // ------------------------------------------------------------------

  isAvalancheDestination(destination) {
    if (!destination) return false;
    if (typeof destination === 'object') {
      return Number(destination.Other ?? destination.other) === 1;
    }
    // Some API versions drop the tuple value. This beta only uses
    // SourceChain::Other(1) for Avalanche.
    return destination === 'Other';
  }

  normalizeAddress(value) {
    try {
      if (Array.isArray(value)) {
        return ethers.getAddress(ethers.hexlify(Uint8Array.from(value)));
      }
      if (typeof value !== 'string') return null;
      const clean = value.startsWith('0x') ? value.slice(2) : value;
      if (clean.length === 40) return ethers.getAddress(`0x${clean}`);
      if (clean.length === 64 && /^0{24}/.test(clean)) {
        return ethers.getAddress(`0x${clean.slice(24)}`);
      }
      return null;
    } catch (_) {
      return null;
    }
  }
}

module.exports = { Relayer };
