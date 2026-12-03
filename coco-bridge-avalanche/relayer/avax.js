'use strict';

const fs = require('node:fs');
const { ethers } = require('ethers');
const artifact = require('../build/CocoBridgeAvalanche.json');

function loadGasKey(config, relayers) {
  if (config.gasWalletFile) {
    const data = JSON.parse(fs.readFileSync(config.gasWalletFile, 'utf8'));
    if (!data.privateKey) throw new Error('gas wallet file has no privateKey');
    return data.privateKey;
  }
  if (config.gasWalletKey) return config.gasWalletKey;
  // The first relayer key can pay gas in a dev/test setup. For mainnet use a
  // dedicated gas wallet so the signer keys stay cold.
  return relayers[0].evm.privateKey;
}

function connect(config, relayers) {
  const provider = new ethers.JsonRpcProvider(config.avaxRpc, config.avaxChainId, {
    staticNetwork: true,
  });
  const wallet = new ethers.Wallet(loadGasKey(config, relayers), provider);
  const contract = new ethers.Contract(config.bridgeAddress, artifact.abi, wallet);
  return { provider, wallet, contract };
}

async function scanLocked(contract, fromBlock, toBlock) {
  return contract.queryFilter(contract.filters.Locked(), fromBlock, toBlock);
}

async function release(
  contract,
  asset,
  withdrawalId,
  recipient,
  amount,
  signatures,
  confirmations
) {
  const tx =
    asset === ethers.ZeroAddress
      ? await contract.releaseNative(withdrawalId, recipient, amount, signatures)
      : await contract.releaseERC20(
          withdrawalId,
          asset,
          recipient,
          amount,
          signatures
        );
  const receipt = await tx.wait(confirmations);
  return { hash: tx.hash, blockNumber: receipt.blockNumber };
}

module.exports = { connect, scanLocked, release, loadGasKey };
