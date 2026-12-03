'use strict';

const { ethers } = require('ethers');

const TYPES = {
  Withdrawal: [
    { name: 'withdrawalId', type: 'uint256' },
    { name: 'asset', type: 'address' },
    { name: 'recipient', type: 'address' },
    { name: 'amount', type: 'uint256' },
  ],
};

function domain(chainId, verifyingContract, name) {
  return {
    name: name || 'CocoBridgeAvalanche',
    version: '1',
    chainId: Number(chainId),
    verifyingContract,
  };
}

function withdrawalValue(withdrawalId, asset, recipient, amount) {
  return {
    withdrawalId: BigInt(withdrawalId),
    asset: ethers.getAddress(asset),
    recipient: ethers.getAddress(recipient),
    amount: BigInt(amount),
  };
}

function digest(chainId, verifyingContract, withdrawalId, asset, recipient, amount) {
  return ethers.TypedDataEncoder.hash(
    domain(chainId, verifyingContract),
    TYPES,
    withdrawalValue(withdrawalId, asset, recipient, amount)
  );
}

/**
 * Sign with the first `threshold` relayer keys. The signatures are returned
 * as one concatenated 65-byte-per-signer blob for the contract.
 */
async function signWithdrawal(
  relayers,
  threshold,
  chainId,
  verifyingContract,
  withdrawalId,
  asset,
  recipient,
  amount,
  domainName
) {
  if (relayers.length < threshold) {
    throw new Error(`need ${threshold} relayer keys, have ${relayers.length}`);
  }
  const d = domain(chainId, verifyingContract, domainName);
  const value = withdrawalValue(withdrawalId, asset, recipient, amount);
  const signatures = [];
  for (const relayer of relayers.slice(0, threshold)) {
    signatures.push(await relayer.evm.signTypedData(d, TYPES, value));
  }
  return ethers.concat(signatures);
}

module.exports = { domain, TYPES, digest, signWithdrawal };
