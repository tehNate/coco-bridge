#!/usr/bin/env node
'use strict';

/**
 * EVM/TVM-logic test for CoCoBridgeHost.sol.
 *
 * The TRON host contract is self-contained Solidity. This test runs it on
 * Ganache with a mock 6-decimal token to prove the economics and guards before
 * a Shasta deployment.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ganache = require('ganache');
const { ethers } = require('ethers');
const solc = require('solc');
const hostSource = fs.readFileSync(path.resolve(__dirname, '../contracts/CoCoBridgeHost.sol'), 'utf8');
const hostCompiled = JSON.parse(solc.compile(JSON.stringify({
  language: 'Solidity',
  sources: { 'CoCoBridgeHost.sol': { content: hostSource } },
  settings: {
    optimizer: { enabled: true, runs: 200 },
    evmVersion: 'paris',
    outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } },
  },
})));
const hostErrors = (hostCompiled.errors || []).filter((e) => e.severity === 'error');
if (hostErrors.length) throw new Error(hostErrors.map((e) => e.formattedMessage).join('\n'));
const hostArtifact = hostCompiled.contracts['CoCoBridgeHost.sol'].CoCoBridgeHost;
if (!hostArtifact || !hostArtifact.evm.bytecode.object) throw new Error('host compile failed');
hostArtifact.bytecode = '0x' + hostArtifact.evm.bytecode.object;
const tokenArtifact = require(path.resolve(__dirname, '../../coco-bridge-avalanche/build/MockUSDC.json'));

const CHAIN_ID = 43113;
const U = (n) => ethers.parseUnits(String(n), 6);

async function expectRevert(fn, name) {
  try {
    await fn();
  } catch (err) {
    const text = `${err.shortMessage || ''} ${err.message || ''} ${JSON.stringify(err.info || {})}`;
    const selector = ethers.id(`${name}()`).slice(0, 10);
    if (text.includes(name) || (err.data && String(err.data).startsWith(selector))) return;
    throw new Error(`expected ${name}, got: ${text.slice(0, 500)}`);
  }
  throw new Error(`expected ${name}, got success`);
}

async function main() {
  const server = ganache.server({
    chain: { chainId: CHAIN_ID },
    wallet: { totalAccounts: 12, defaultBalance: 10000 },
    logging: { quiet: true },
  });
  await new Promise((resolve, reject) =>
    server.listen(8548, '127.0.0.1', (err) => (err ? reject(err) : resolve()))
  );

  const provider = new ethers.JsonRpcProvider('http://127.0.0.1:8548', CHAIN_ID, {
    staticNetwork: true,
  });
  const owner = await provider.getSigner(0);
  const relayer1 = await provider.getSigner(1);
  const relayer2 = await provider.getSigner(2);
  const relayer3 = await provider.getSigner(3);
  const user = await provider.getSigner(4);
  const user2 = await provider.getSigner(5);
  const userAddress = await user.getAddress();
  const user2Address = await user2.getAddress();
  const platformAdminSigner = await provider.getSigner(10);

  const hostTaxes = await (await provider.getSigner(6)).getAddress();
  const hostExpenses = await (await provider.getSigner(7)).getAddress();
  const platformTaxes = await (await provider.getSigner(8)).getAddress();
  const platformExpenses = await (await provider.getSigner(9)).getAddress();
  const platformAdmin = await (await provider.getSigner(10)).getAddress();

  const token = await new ethers.ContractFactory(
    tokenArtifact.abi,
    tokenArtifact.bytecode,
    owner
  ).deploy();
  await token.waitForDeployment();
  const tokenAddress = await token.getAddress();

  const host = await new ethers.ContractFactory(
    hostArtifact.abi,
    hostArtifact.bytecode,
    owner
  ).deploy(
    await owner.getAddress(),
    hostTaxes,
    hostExpenses,
    platformTaxes,
    platformExpenses,
    platformAdmin,
    20, // host 0.20%
    10, // platform 0.10%
    [await relayer1.getAddress(), await relayer2.getAddress(), await relayer3.getAddress()],
    2 // 2-of-3
  );
  await host.waitForDeployment();
  const hostAddress = await host.getAddress();
  console.log('host', hostAddress, 'token', tokenAddress);

  assert.equal(await host.paused(), true);
  assert.equal(await host.threshold(), 2n);
  assert.equal(await host.relayerCount(), 3n);

  await (await host.connect(owner).setAssetConfig(tokenAddress, true, U(100), U(1000), U(1000))).wait();
  await (await host.connect(owner).unpause()).wait();
  assert.equal(await host.paused(), false);

  await (await token.mint(userAddress, U(10000))).wait();
  await (await token.connect(user).approve(hostAddress, U(10000))).wait();

  // Below minimum.
  await expectRevert(
    () => host.connect(user).lockTokens.staticCall(tokenAddress, U(99), ethers.id('coco-user')),
    'BelowMinimum'
  );

  // Lock 500 USDC: host fee 1.00, platform 0.50, net 498.50.
  const lockTx = await host.connect(user).lockTokens(tokenAddress, U(500), ethers.id('coco-user'));
  const lockReceipt = await lockTx.wait();
  const lockedEvent = lockReceipt.logs
    .map((log) => { try { return host.interface.parseLog(log); } catch { return null; } })
    .find((e) => e && e.name === 'Locked');
  assert.ok(lockedEvent, 'Locked event missing');
  assert.equal(lockedEvent.args.token, tokenAddress);
  assert.equal(lockedEvent.args.netAmount, U(498.5));
  assert.equal(await host.totalLocked(tokenAddress), U(498.5));
  assert.equal(await token.balanceOf(hostAddress), U(498.5));
  assert.equal(await token.balanceOf(hostTaxes), U(0.5));
  assert.equal(await token.balanceOf(hostExpenses), U(0.5));
  assert.equal(await token.balanceOf(platformTaxes), U(0.25));
  assert.equal(await token.balanceOf(platformExpenses), U(0.25));

  // Non-relayer cannot propose.
  await expectRevert(
    () => host.connect(user).proposeWithdrawal.staticCall(1, tokenAddress, user2Address, U(200)),
    'NotRelayer'
  );

  // Relayer 1 proposes; one approval is not enough.
  await (await host.connect(relayer1).proposeWithdrawal(1, tokenAddress, user2Address, U(200))).wait();
  await (await host.connect(relayer1).approveWithdrawal(1)).wait();
  assert.equal(await token.balanceOf(user2Address), 0n);
  assert.equal((await host.withdrawals(1)).approvals, 1n);

  // Relayer 2 supplies the second approval; release happens.
  await (await host.connect(relayer2).approveWithdrawal(1)).wait();
  assert.equal(await token.balanceOf(user2Address), U(199.4));
  assert.equal(await host.totalLocked(tokenAddress), U(298.5));
  assert.equal(await token.balanceOf(hostAddress), U(298.5));
  assert.equal((await host.withdrawals(1)).processed, true);

  // Replay.
  await expectRevert(
    () => host.connect(relayer1).proposeWithdrawal.staticCall(1, tokenAddress, user2Address, U(1)),
    'AlreadyProcessed'
  );
  await expectRevert(
    () => host.connect(relayer3).approveWithdrawal.staticCall(1),
    'AlreadyProcessed'
  );

  // Non-relayer cannot approve a fresh proposal.
  await (await host.connect(relayer1).proposeWithdrawal(2, tokenAddress, user2Address, U(100))).wait();
  await expectRevert(
    () => host.connect(user).approveWithdrawal.staticCall(2),
    'NotRelayer'
  );

  // Per-transaction cap.
  await expectRevert(
    () => host.connect(user).lockTokens.staticCall(tokenAddress, U(1001), ethers.id('coco-user-2')),
    'CapExceeded'
  );

  // Daily cap: 500 already deposited, 501 more would exceed 1000.
  await expectRevert(
    () => host.connect(user).lockTokens.staticCall(tokenAddress, U(501), ethers.id('coco-user-3')),
    'CapExceeded'
  );

  // Sweep only surplus, only to host taxes.
  await (await token.mint(hostAddress, U(10))).wait();
  await expectRevert(
    () => host.connect(owner).sweep.staticCall(tokenAddress, userAddress, U(1)),
    'InvalidRecipient'
  );
  const hostTaxBefore = await token.balanceOf(hostTaxes);
  await (await host.connect(owner).sweep(tokenAddress, hostTaxes, U(10))).wait();
  assert.equal(await token.balanceOf(hostTaxes), hostTaxBefore + U(10));
  assert.equal(await host.totalLocked(tokenAddress), U(298.5));

  // Platform admin can pause; owner unpauses.
  await (await host.connect(platformAdminSigner).pause()).wait();
  assert.equal(await host.paused(), true);
  await expectRevert(
    () => host.connect(user).lockTokens.staticCall(tokenAddress, U(100), ethers.id('coco-user-4')),
    'BridgePaused'
  );
  await (await host.connect(owner).unpause()).wait();
  assert.equal(await host.paused(), false);

  console.log('TRON_HOST_EVM_E2E_OK');
  await new Promise((resolve) => server.close(resolve));
  process.exit(0);
}

main().catch((err) => {
  console.error('FAILED', err);
  process.exit(1);
});
