'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { ethers } = require('ethers');
const util = require('./util');
const coco = require('./coco');
const avax = require('./avax');

function help() {
  console.log(`
CoCo Bridge CLI — direct-RPC bridge host and bridge operations

Usage:
  coco-bridge init [options]
  coco-bridge status
  coco-bridge host create --name "My Bridge"
  coco-bridge host deploy
  coco-bridge host register
  coco-bridge host configure
  coco-bridge host pause
  coco-bridge bridge deposit --asset AVAX --amount 100
  coco-bridge bridge withdraw --asset AVAX --amount 100 --to 0x...
  coco-bridge relayer env [--relayer-keys FILE] [--gas-wallet FILE]
  coco-bridge relayer start [--relayer-dir DIR]

Global options:
  --dir DIR              Config directory (default ~/.coco-bridge)
  --password PASSWORD    Keystore password (or COCO_BRIDGE_PASSWORD)

init options:
  --coco-rpc URL         CoCo RPC (default ws://127.0.0.1:9944)
  --evm-rpc URL          Avalanche RPC (default https://api.avax.network/ext/bc/C/rpc)
  --evm-chain-id N       Avalanche chain id (default 43114)
  --usdc ADDRESS         Native USDC address
  --factory ADDRESS      CocoBridgeFactory address
  --platform-taxes ADDR  Platform C-Chain Taxes address
  --platform-expenses ADDR
  --platform-admin ADDR
  --relayers a,b,c       Platform relayer EVM addresses
  --threshold N          Relayer threshold (default 3)
  --name NAME            Host name
  --fee-bps N            Host fee (default 20)
  --min-avax WEI         Default 15500000000000000000
  --min-usdc UNITS       Default 100000000
  --cap-avax WEI         Default 100000000000000000000
  --cap-usdc UNITS       Default 1000000000

The CLI never sends seeds to a server. Keys are encrypted locally with
scrypt + AES-256-GCM. The website is optional.
`);
}

function cfgDir(flags) {
  return flags.dir ? path.resolve(String(flags.dir)) : util.defaultDir();
}

function envFlag(flags, name) {
  return flags[name] !== undefined ? String(flags[name]) : undefined;
}

async function cmdInit(flags) {
  const dir = cfgDir(flags);
  util.ensureDir(dir);
  const mnemonic = coco.newMnemonic();
  const pair = coco.pairFromMnemonic(mnemonic);
  const owner = ethers.Wallet.createRandom();
  const taxes = ethers.Wallet.createRandom();
  const expenses = ethers.Wallet.createRandom();

  const config = {
    version: 1,
    chain: 'avalanche',
    cocoRpc: envFlag(flags, 'coco-rpc') || 'ws://127.0.0.1:9944',
    evmRpc: envFlag(flags, 'evm-rpc') || 'https://api.avax.network/ext/bc/C/rpc',
    evmChainId: Number(envFlag(flags, 'evm-chain-id') || 43114),
    usdc: envFlag(flags, 'usdc') || '0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E',
    factory: envFlag(flags, 'factory') || '',
    platform: {
      taxes: envFlag(flags, 'platform-taxes') || '',
      expenses: envFlag(flags, 'platform-expenses') || '',
      admin: envFlag(flags, 'platform-admin') || '',
      relayers: envFlag(flags, 'relayers') ? String(flags.relayers).split(',').map((s) => s.trim()).filter(Boolean) : [],
      threshold: Number(envFlag(flags, 'threshold') || 3),
    },
    host: {
      name: envFlag(flags, 'name') || 'My CoCo Bridge',
      feeBps: Number(envFlag(flags, 'fee-bps') || 20),
      owner: owner.address,
      cocoAddress: pair.address,
      taxes: taxes.address,
      expenses: expenses.address,
      hostId: null,
      bridge: null,
      startBlock: null,
      active: false,
      assets: {
        AVAX: {
          assetId: null,
          min: envFlag(flags, 'min-avax') || '15500000000000000000',
          cap: envFlag(flags, 'cap-avax') || '100000000000000000000',
        },
        USDC: {
          assetId: null,
          min: envFlag(flags, 'min-usdc') || '100000000',
          cap: envFlag(flags, 'cap-usdc') || '1000000000',
        },
      },
    },
  };

  const keys = {
    cocoMnemonic: mnemonic,
    evmOwnerPrivateKey: owner.privateKey,
    evmTaxesPrivateKey: taxes.privateKey,
    evmExpensesPrivateKey: expenses.privateKey,
  };

  const password = await util.getPassword(flags);
  const blob = util.encryptKeys(keys, password);
  util.saveConfig(dir, config);
  util.saveKeyBlob(dir, blob);

  console.log('CoCo Bridge initialized.\n');
  util.print('Config', util.configPath(dir));
  util.print('Encrypted keys', util.keysPath(dir));
  util.print('CoCo host owner', pair.address);
  util.print('EVM host owner', owner.address);
  util.print('EVM Taxes', taxes.address);
  util.print('EVM Expenses', expenses.address);
  console.log('\nNext:');
  console.log('  1. Fund the CoCo host owner with COCO for extrinsic fees.');
  console.log('  2. Fund the EVM host owner with AVAX for deployment gas.');
  console.log('  3. Set the factory + platform addresses if not already in config.');
  console.log('  4. Run: coco-bridge host create --name "My Bridge"');
  if (!config.factory) console.log('\nWARNING: no factory address set. "host deploy" will fail until configured.');
}

async function cmdStatus(flags) {
  const dir = cfgDir(flags);
  const config = util.loadConfig(dir);
  util.print('Config', util.configPath(dir));
  util.print('CoCo RPC', config.cocoRpc);
  util.print('Avalanche RPC', config.evmRpc);
  util.print('Factory', config.factory || '(not set)');
  util.print('Host ID', config.host.hostId == null ? '(not created)' : config.host.hostId);
  util.print('Bridge', config.host.bridge || '(not deployed)');
  util.print('Host fee', `${config.host.feeBps} bps`);
  util.print('CoCo host owner', config.host.cocoAddress || '(not set)');
  util.print('Host owner EVM', config.host.owner);
  util.print('Host Taxes', config.host.taxes);
  util.print('Host Expenses', config.host.expenses);
  util.print('AVAX asset', config.host.assets.AVAX.assetId == null ? '(not registered)' : config.host.assets.AVAX.assetId);
  util.print('USDC asset', config.host.assets.USDC.assetId == null ? '(not registered)' : config.host.assets.USDC.assetId);

  try {
    const keys = await util.loadKeys(dir, flags);
    const pair = coco.pairFromMnemonic(keys.cocoMnemonic);
    const api = await coco.connect(config.cocoRpc);
    const account = await api.query.system.account(pair.address);
    console.log('\nCoCo owner', pair.address, 'free', account.data.free.toString());
    if (config.host.hostId != null) {
      const info = await coco.hostInfo(api, config.host.hostId);
      console.log('On-chain host', JSON.stringify(info));
    }
    await api.disconnect();
  } catch (err) {
    console.log('\n(keys/chain check skipped:', err.message + ')');
  }

  try {
    const state = await avax.hostState(config);
    if (state) console.log('Avalanche host', JSON.stringify(state));
  } catch (err) {
    console.log('(Avalanche check skipped:', err.message + ')');
  }
}

async function cmdHostCreate(flags) {
  const dir = cfgDir(flags);
  const config = util.loadConfig(dir);
  const keys = await util.loadKeys(dir, flags);
  const pair = coco.pairFromMnemonic(keys.cocoMnemonic);
  const name = envFlag(flags, 'name') || config.host.name || 'My CoCo Bridge';
  const api = await coco.connect(config.cocoRpc);
  const result = await coco.createHost(api, pair, name);
  config.host.name = name;
  config.host.hostId = result.hostId;
  util.saveConfig(dir, config);
  await api.disconnect();
  util.print('Host created', result.hostId);
  util.print('Block', result.blockHash);
  util.print('Tx events', `${(result.events || []).length}`);
}

async function cmdHostDeploy(flags) {
  const dir = cfgDir(flags);
  const config = util.loadConfig(dir);
  const keys = await util.loadKeys(dir, flags);
  const result = await avax.deployHost(config, keys);
  config.host.bridge = result.bridge;
  config.host.startBlock = result.blockNumber;
  util.saveConfig(dir, config);
  util.print('Bridge deployed', result.bridge);
  util.print('Tx', result.txHash);
  util.print('Block', result.blockNumber);
  util.print('Host fee', `${result.hostFeeBps} bps`);
  util.print('Platform fee', `${result.platformFeeBps} bps`);
}

async function cmdHostRegister(flags) {
  const dir = cfgDir(flags);
  const config = util.loadConfig(dir);
  if (config.host.hostId == null) throw new Error('Create the CoCo host first (host create)');
  const keys = await util.loadKeys(dir, flags);
  const pair = coco.pairFromMnemonic(keys.cocoMnemonic);
  const api = await coco.connect(config.cocoRpc);
  const assets = [
    { symbol: 'AVAX', sourceToken: '0x' + '00'.repeat(20), name: 'Avalanche', decimals: 18 },
    { symbol: 'USDC', sourceToken: config.usdc, name: 'USD Coin', decimals: 6 },
  ];
  for (const asset of assets) {
    const cfg = config.host.assets[asset.symbol];
    const result = await coco.registerHostAsset(api, pair, {
      hostId: config.host.hostId,
      sourceToken: asset.sourceToken,
      name: asset.name,
      symbol: asset.symbol,
      decimals: asset.decimals,
      min: cfg.min,
      cap: cfg.cap,
    });
    cfg.assetId = result.assetId;
    config.host.assets[asset.symbol] = cfg;
    util.print(`${asset.symbol} asset`, result.assetId);
    util.print(`${asset.symbol} block`, result.blockHash);
  }
  util.saveConfig(dir, config);
  await api.disconnect();
}

async function cmdHostConfigure(flags) {
  const dir = cfgDir(flags);
  const config = util.loadConfig(dir);
  if (config.host.hostId == null) throw new Error('Create the CoCo host first');
  if (!config.host.bridge) throw new Error('Deploy the Avalanche host first');
  const keys = await util.loadKeys(dir, flags);
  const pair = coco.pairFromMnemonic(keys.cocoMnemonic);

  const evmResults = await avax.configureHost(config, keys);
  for (const r of evmResults) util.print(`EVM ${r.symbol}`, `${r.txHash} @ ${r.blockNumber}`);

  const api = await coco.connect(config.cocoRpc);
  for (const [symbol, cfg] of Object.entries(config.host.assets)) {
    if (cfg.assetId == null) throw new Error(`${symbol} is not registered on CoCo`);
    const result = await coco.configureHostAsset(api, pair, {
      hostId: config.host.hostId,
      assetId: cfg.assetId,
      min: cfg.min,
      cap: cfg.cap,
      active: true,
    });
    util.print(`CoCo ${symbol}`, result.blockHash);
  }
  const unpause = await coco.setHostPaused(api, pair, config.host.hostId, false);
  util.print('CoCo host unpaused', unpause.blockHash);
  await api.disconnect();
  config.host.active = true;
  util.saveConfig(dir, config);
  util.print('Host active', 'yes');
}

async function cmdHostPause(flags) {
  const dir = cfgDir(flags);
  const config = util.loadConfig(dir);
  if (config.host.hostId == null) throw new Error('No host ID');
  const keys = await util.loadKeys(dir, flags);
  const pair = coco.pairFromMnemonic(keys.cocoMnemonic);
  const api = await coco.connect(config.cocoRpc);
  const result = await coco.setHostPaused(api, pair, config.host.hostId, true);
  await api.disconnect();
  config.host.active = false;
  util.saveConfig(dir, config);
  util.print('CoCo host paused', result.blockHash);
  if (config.host.bridge) {
    try {
      const evm = await avax.pauseHost(config, keys);
      util.print('EVM host paused', `${evm.txHash} @ ${evm.blockNumber}`);
    } catch (err) {
      console.log('EVM pause skipped:', err.message);
    }
  }
}

async function cmdBridgeDeposit(flags) {
  const dir = cfgDir(flags);
  const config = util.loadConfig(dir);
  const asset = String(flags.asset || '').toUpperCase();
  if (!asset) throw new Error('--asset AVAX|USDC is required');
  if (!flags.amount) throw new Error('--amount is required');
  const keys = await util.loadKeys(dir, flags);
  const pair = coco.pairFromMnemonic(keys.cocoMnemonic);
  const publicKeyHex = Buffer.from(pair.publicKey).toString('hex');
  const result = await avax.deposit(config, keys, asset, flags.amount, publicKeyHex);
  util.print('Deposit sent', result.txHash);
  util.print('Block', result.blockNumber);
  util.print('Amount', `${result.amount} (${result.asset} base units)`);
}

async function cmdBridgeWithdraw(flags) {
  const dir = cfgDir(flags);
  const config = util.loadConfig(dir);
  const asset = String(flags.asset || '').toUpperCase();
  if (!asset) throw new Error('--asset AVAX|USDC is required');
  if (!flags.amount) throw new Error('--amount is required');
  if (!flags.to) throw new Error('--to 0x... is required');
  const cfg = config.host.assets[asset];
  if (!cfg || cfg.assetId == null) throw new Error(`${asset} is not registered on CoCo`);
  const keys = await util.loadKeys(dir, flags);
  const pair = coco.pairFromMnemonic(keys.cocoMnemonic);
  const units = util.parseUnits(flags.amount, avax.assetDecimals(asset), 'amount');
  const api = await coco.connect(config.cocoRpc);
  const result = await coco.withdraw(api, pair, {
    assetId: cfg.assetId,
    amount: units.toString(),
    destination: flags.to,
  });
  await api.disconnect();
  util.print('Withdrawal submitted', result.blockHash);
  util.print('Amount', `${units.toString()} base units`);
  util.print('Relayer', 'release pending');
}

function relayerEnv(config, flags) {
  const a = config.host.assets.AVAX;
  const u = config.host.assets.USDC;
  const lines = [
    `BRIDGE_CONTRACT=${config.host.bridge || ''}`,
    'BRIDGE_DOMAIN_NAME=CocoBridgeHost',
    `COCO_ASSET_AVAX=${a.assetId == null ? '' : a.assetId}`,
    `COCO_ASSET_USDC=${u.assetId == null ? '' : u.assetId}`,
    `AVAX_RPC=${config.evmRpc}`,
    `COCO_WS=${config.cocoRpc}`,
    `START_BLOCK=${config.host.startBlock || 0}`,
    `USDC_ADDRESS=${config.usdc}`,
    `STATE_DB=${flags['state-db'] || path.join(cfgDir(flags), 'relayer.db')}`,
    `RELAYER_KEYS_FILE=${flags['relayer-keys'] || ''}`,
    `GAS_WALLET_FILE=${flags['gas-wallet'] || ''}`,
    `AVAX_CONFIRMATIONS=${flags.confirmations || 0}`,
    'DRY_RUN=0',
  ];
  return lines.join('\n');
}

async function cmdRelayerEnv(flags) {
  const config = util.loadConfig(cfgDir(flags));
  console.log(relayerEnv(config, flags));
}

async function cmdRelayerStart(flags) {
  const dir = cfgDir(flags);
  const config = util.loadConfig(dir);
  if (!config.host.bridge) throw new Error('Deploy the Avalanche host first');
  const relayerDir = flags['relayer-dir'] || path.resolve(__dirname, '..', '..', 'coco-bridge-avalanche');
  const { Relayer } = require(path.join(relayerDir, 'relayer', 'relayer'));
  const relayerConfig = {
    avaxRpc: config.evmRpc,
    avaxChainId: Number(config.evmChainId),
    bridgeAddress: config.host.bridge,
    domainName: 'CocoBridgeHost',
    avaxConfirmations: Number(flags.confirmations || 0),
    cocoWs: config.cocoRpc,
    cocoAssetAvax: config.host.assets.AVAX.assetId,
    cocoAssetUsdc: config.host.assets.USDC.assetId,
    usdcAddress: config.usdc,
    keysFile: flags['relayer-keys'],
    stateDb: flags['state-db'] || path.join(dir, 'relayer.db'),
    gasWalletFile: flags['gas-wallet'] || '',
    gasWalletKey: process.env.GAS_WALLET_KEY || '',
    dryRun: !!flags['dry-run'],
    pollMs: Number(flags['poll-ms'] || 15000),
    startBlock: Number(flags['start-block'] || config.host.startBlock || 0),
    maxBatch: 100,
  };
  if (!relayerConfig.keysFile) throw new Error('--relayer-keys FILE is required');
  if (relayerConfig.cocoAssetAvax == null || relayerConfig.cocoAssetUsdc == null) {
    throw new Error('Register both AVAX and USDC assets before starting the relayer');
  }
  if (!relayerConfig.gasWalletFile && !process.env.GAS_WALLET_KEY) {
    throw new Error('--gas-wallet FILE or GAS_WALLET_KEY is required');
  }
  const relayer = new Relayer(relayerConfig);
  await relayer.init();
  console.log('Relayer started. Ctrl-C to stop.');
  let running = true;
  process.on('SIGINT', () => { running = false; });
  process.on('SIGTERM', () => { running = false; });
  while (running) {
    try { await relayer.tick(); } catch (err) { console.error('relayer tick:', err.message); }
    await new Promise((r) => setTimeout(r, relayerConfig.pollMs));
  }
}

async function main(argv) {
  const parsed = util.parseArgs(argv);
  const { command, flags } = parsed;
  if (!command || command === 'help' || flags.help) return help();
  if (command === 'init') return cmdInit(flags);
  if (command === 'status') return cmdStatus(flags);
  if (command === 'host') {
    const sub = parsed.args[0];
    if (sub === 'create') return cmdHostCreate(flags);
    if (sub === 'deploy') return cmdHostDeploy(flags);
    if (sub === 'register') return cmdHostRegister(flags);
    if (sub === 'configure') return cmdHostConfigure(flags);
    if (sub === 'pause') return cmdHostPause(flags);
    throw new Error(`unknown host command ${sub || ''}`);
  }
  if (command === 'bridge') {
    const sub = parsed.args[0];
    if (sub === 'deposit') return cmdBridgeDeposit(flags);
    if (sub === 'withdraw') return cmdBridgeWithdraw(flags);
    throw new Error(`unknown bridge command ${sub || ''}`);
  }
  if (command === 'relayer') {
    const sub = parsed.args[0];
    if (sub === 'env') return cmdRelayerEnv(flags);
    if (sub === 'start') return cmdRelayerStart(flags);
    throw new Error(`unknown relayer command ${sub || ''}`);
  }
  throw new Error(`unknown command ${command}`);
}

module.exports = { main, help };
