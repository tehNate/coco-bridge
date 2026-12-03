'use strict';

const num = (value, fallback) =>
  value === undefined || value === '' ? fallback : Number(value);

module.exports = {
  avaxRpc: process.env.AVAX_RPC || 'https://api.avax.network/ext/bc/C/rpc',
  avaxChainId: num(process.env.AVAX_CHAIN_ID, 43114),
  bridgeAddress: process.env.BRIDGE_CONTRACT || '',
  avaxConfirmations: num(process.env.AVAX_CONFIRMATIONS, 12),

  cocoWs: process.env.COCO_WS || 'ws://127.0.0.1:9944',
  cocoAssetAvax: num(process.env.COCO_ASSET_AVAX, 0),
  cocoAssetUsdc: num(process.env.COCO_ASSET_USDC, 1),
  usdcAddress:
    process.env.USDC_ADDRESS || '0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E',

  keysFile:
    process.env.RELAYER_KEYS_FILE || '/etc/coco/bridge/avalanche/relayer-keys.json',
  stateDb:
    process.env.STATE_DB || '/var/lib/coco-avalanche-relayer/relayer.db',
  gasWalletFile: process.env.GAS_WALLET_FILE || '',
  gasWalletKey: process.env.GAS_WALLET_KEY || '',

  dryRun: process.env.DRY_RUN === '1',
  pollMs: num(process.env.POLL_MS, 15000),
  startBlock: num(process.env.START_BLOCK, 0),
  maxBatch: num(process.env.MAX_BATCH, 100),
};
