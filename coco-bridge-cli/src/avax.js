'use strict';

const { ethers } = require('ethers');

const FACTORY_ABI = [
  'function createBridge(address hostTaxes, address hostExpenses, uint256 hostFeeBps) returns (address)',
  'function isBridge(address) view returns (bool)',
  'function bridgeCount() view returns (uint256)',
  'function bridges(uint256) view returns (address)',
  'event BridgeDeployed(address indexed host, address indexed bridge, uint256 hostFeeBps, uint256 platformFeeBps)',
];

const HOST_ABI = [
  'function lockNative(bytes32 cocoAddress) payable',
  'function lockERC20(address asset, uint256 amount, bytes32 cocoAddress)',
  'function setAssetConfig(address asset, bool supported, uint256 minAmount, uint256 perTxCap, uint256 dailyCap)',
  'function unpause()',
  'function pause()',
  'function paused() view returns (bool)',
  'function owner() view returns (address)',
  'function hostTaxes() view returns (address)',
  'function hostExpenses() view returns (address)',
  'function hostFeeBps() view returns (uint256)',
  'function platformFeeBps() view returns (uint256)',
  'function totalLocked(address) view returns (uint256)',
  'function pendingHostFees(address) view returns (uint256)',
  'function pendingPlatformFees(address) view returns (uint256)',
  'function maxGasPrice() view returns (uint256)',
  'function assetConfig(address) view returns (bool supported, uint256 minAmount, uint256 perTxCap, uint256 dailyCap, uint256 depositedToday, uint256 releasedToday, uint256 day)',
];

const ERC20_ABI = [
  'function approve(address spender, uint256 amount) returns (bool)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function balanceOf(address owner) view returns (uint256)',
  'function decimals() view returns (uint8)',
];

function getProvider(config) {
  return new ethers.JsonRpcProvider(config.evmRpc, Number(config.evmChainId), {
    staticNetwork: true,
  });
}

function getWallet(keys, provider) {
  if (!keys.evmOwnerPrivateKey) throw new Error('Missing EVM owner key');
  return new ethers.Wallet(keys.evmOwnerPrivateKey, provider);
}

function assetAddress(config, symbol) {
  const s = String(symbol || '').toUpperCase();
  if (s === 'AVAX') return ethers.ZeroAddress;
  if (s === 'USDC') return config.usdc;
  throw new Error(`Unsupported asset ${symbol}`);
}

function assetDecimals(symbol) {
  return String(symbol).toUpperCase() === 'USDC' ? 6 : 18;
}

async function deployHost(config, keys) {
  if (!config.factory) throw new Error('No factory address in config. Set "factory" or pass --factory.');
  const provider = getProvider(config);
  const wallet = getWallet(keys, provider);
  const factory = new ethers.Contract(config.factory, FACTORY_ABI, wallet);
  const host = config.host || {};
  const tx = await factory.createBridge(
    host.taxes,
    host.expenses,
    Number(host.feeBps || 20)
  );
  const receipt = await tx.wait();
  const event = receipt.logs
    .map((log) => {
      try { return factory.interface.parseLog(log); } catch (_) { return null; }
    })
    .find((e) => e && e.name === 'BridgeDeployed');
  if (!event) throw new Error('BridgeDeployed event not found');
  return {
    bridge: event.args.bridge,
    txHash: tx.hash,
    blockNumber: receipt.blockNumber,
    host: event.args.host,
    hostFeeBps: Number(event.args.hostFeeBps),
    platformFeeBps: Number(event.args.platformFeeBps),
  };
}

async function configureHost(config, keys) {
  if (!config.host?.bridge) throw new Error('No bridge address in config. Run "host deploy" first.');
  const provider = getProvider(config);
  const wallet = getWallet(keys, provider);
  const host = new ethers.Contract(config.host.bridge, HOST_ABI, wallet);
  const out = [];
  const ownerAddress = await wallet.getAddress();
  let nonce = await provider.getTransactionCount(ownerAddress, 'pending');

  for (const [symbol, asset] of Object.entries(config.host.assets || {})) {
    const address = assetAddress(config, symbol);
    const tx = await host.setAssetConfig(
      address,
      true,
      String(asset.min),
      String(asset.cap),
      0,
      { nonce: nonce++ }
    );
    const receipt = await tx.wait();
    out.push({ symbol, txHash: tx.hash, blockNumber: receipt.blockNumber });
  }

  const unpauseTx = await host.unpause({ nonce: nonce++ });
  const unpauseReceipt = await unpauseTx.wait();
  out.push({ symbol: 'unpause', txHash: unpauseTx.hash, blockNumber: unpauseReceipt.blockNumber });
  return out;
}

async function pauseHost(config, keys) {
  if (!config.host?.bridge) throw new Error('No bridge address in config');
  const provider = getProvider(config);
  const wallet = getWallet(keys, provider);
  const host = new ethers.Contract(config.host.bridge, HOST_ABI, wallet);
  const tx = await host.pause();
  const receipt = await tx.wait();
  return { txHash: tx.hash, blockNumber: receipt.blockNumber };
}

async function deposit(config, keys, assetSymbol, amount, cocoPublicKeyHex) {
  if (!config.host?.bridge) throw new Error('No bridge address in config. Run "host deploy" first.');
  const symbol = String(assetSymbol || '').toUpperCase();
  const provider = getProvider(config);
  const wallet = getWallet(keys, provider);
  const host = new ethers.Contract(config.host.bridge, HOST_ABI, wallet);
  const cocoBytes = '0x' + String(cocoPublicKeyHex).replace(/^0x/i, '');
  if (!/^0x[0-9a-fA-F]{64}$/.test(cocoBytes)) throw new Error('Invalid CoCo public key');

  const units = ethers.parseUnits(String(amount), assetDecimals(symbol));
  let tx;
  if (symbol === 'AVAX') {
    tx = await host.lockNative(cocoBytes, { value: units });
  } else if (symbol === 'USDC') {
    const usdc = new ethers.Contract(config.usdc, ERC20_ABI, wallet);
    const owner = await wallet.getAddress();
    const allowance = await usdc.allowance(owner, config.host.bridge);
    if (BigInt(allowance) < units) {
      const approve = await usdc.approve(config.host.bridge, units);
      await approve.wait();
    }
    tx = await host.lockERC20(config.usdc, units, cocoBytes);
  } else {
    throw new Error(`Unsupported asset ${assetSymbol}`);
  }
  const receipt = await tx.wait();
  return { txHash: tx.hash, blockNumber: receipt.blockNumber, amount: units.toString(), asset: symbol };
}

async function hostState(config) {
  if (!config.host?.bridge) return null;
  const provider = getProvider(config);
  const host = new ethers.Contract(config.host.bridge, HOST_ABI, provider);
  const [paused, owner, hostTaxes, hostExpenses, hostFeeBps, platformFeeBps, maxGasPrice] =
    await Promise.all([
      host.paused(),
      host.owner(),
      host.hostTaxes(),
      host.hostExpenses(),
      host.hostFeeBps(),
      host.platformFeeBps(),
      host.maxGasPrice(),
    ]);
  return {
    paused,
    owner,
    hostTaxes,
    hostExpenses,
    hostFeeBps: Number(hostFeeBps),
    platformFeeBps: Number(platformFeeBps),
    maxGasPrice: maxGasPrice.toString(),
  };
}

module.exports = {
  getProvider,
  getWallet,
  assetAddress,
  assetDecimals,
  deployHost,
  configureHost,
  pauseHost,
  deposit,
  hostState,
  FACTORY_ABI,
  HOST_ABI,
  ERC20_ABI,
};
