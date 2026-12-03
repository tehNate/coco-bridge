#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const ganache = require('ganache');
const { ethers } = require('ethers');
const hostArtifact = require('../build/CocoBridgeHost.json');
const factoryArtifact = require('../build/CocoBridgeFactory.json');
const usdcArtifact = require('../build/MockUSDC.json');

const CHAIN_ID = 43113; // Fuji, for a realistic EIP-712 domain
const ZERO = ethers.ZeroAddress;
const BPS = 10_000n;

async function expectRevert(fn, name) {
  try {
    await fn();
  } catch (err) {
    const text = `${err.shortMessage || ''} ${err.message || ''} ${JSON.stringify(err.info || {})}`;
    const selector = ethers.id(`${name}()`).slice(0, 10);
    if (text.includes(name) || (err.data && String(err.data).startsWith(selector))) return;
    throw new Error(`expected revert ${name}, got: ${text.slice(0, 500)}`);
  }
  throw new Error(`expected revert ${name}, got success`);
}

async function main() {
  const server = ganache.server({
    chain: { chainId: CHAIN_ID },
    wallet: { totalAccounts: 12, defaultBalance: 100000 },
    logging: { quiet: true },
  });
  await new Promise((resolve, reject) =>
    server.listen(8546, '127.0.0.1', (err) => (err ? reject(err) : resolve()))
  );

  const provider = new ethers.JsonRpcProvider('http://127.0.0.1:8546', CHAIN_ID, {
    staticNetwork: true,
  });
  const platformOwner = await provider.getSigner(0);
  const hostOwner = await provider.getSigner(1);
  const user1 = await provider.getSigner(2);
  const user2 = await provider.getSigner(3);
  const outsider = await provider.getSigner(4);

  const relayers = Array.from({ length: 5 }, () => ethers.Wallet.createRandom());
  const platformAdminSigner = await provider.getSigner(7);
  const platformTaxes = await (await provider.getSigner(5)).getAddress();
  const platformExpenses = await (await provider.getSigner(6)).getAddress();
  const platformAdmin = await platformAdminSigner.getAddress();
  const hostTaxes = await (await provider.getSigner(8)).getAddress();
  const hostExpenses = await (await provider.getSigner(9)).getAddress();

  const factory = await new ethers.ContractFactory(
    factoryArtifact.abi,
    factoryArtifact.bytecode,
    platformOwner
  ).deploy(
    await platformOwner.getAddress(),
    platformTaxes,
    platformExpenses,
    platformAdmin,
    5, // 0.05% platform fee
    50_000_000_000n, // 50 nAVAX
    relayers.map((r) => r.address),
    3
  );
  await factory.waitForDeployment();
  const factoryAddress = await factory.getAddress();
  console.log('factory', factoryAddress);

  const hostOwnerAddress = await hostOwner.getAddress();
  const createTx = await factory.connect(hostOwner).createBridge(hostTaxes, hostExpenses, 20);
  const createReceipt = await createTx.wait();
  const deployed = createReceipt.logs
    .map((log) => { try { return factory.interface.parseLog(log); } catch { return null; } })
    .find((e) => e && e.name === 'BridgeDeployed');
  assert.ok(deployed, 'BridgeDeployed event missing');
  const hostAddress = deployed.args.bridge;
  console.log('host', hostAddress, 'owner', await hostOwner.getAddress());

  const host = new ethers.Contract(hostAddress, hostArtifact.abi, hostOwner);
  assert.equal(await host.owner(), hostOwnerAddress);
  assert.equal(await host.paused(), true);
  assert.equal(await host.relayerCount(), 5n);
  assert.equal(await host.threshold(), 3n);
  assert.equal(await host.hostFeeBps(), 20n);
  assert.equal(await host.platformFeeBps(), 5n);
  assert.equal(await host.hostTaxes(), hostTaxes);
  assert.equal(await host.hostExpenses(), hostExpenses);

  // Configure AVAX and USDC. 15.5 AVAX is the $100 floor at ~$6.46.
  const AVAX_MIN = ethers.parseEther('15.5');
  const AVAX_PER_TX = ethers.parseEther('100');
  const AVAX_DAILY = ethers.parseEther('500');
  const USDC_MIN = 100_000_000n; // 100 USDC
  const USDC_PER_TX = 1_000_000_000n; // 1,000 USDC
  const USDC_DAILY = 5_000_000_000n; // 5,000 USDC

  const usdc = await new ethers.ContractFactory(
    usdcArtifact.abi,
    usdcArtifact.bytecode,
    platformOwner
  ).deploy();
  await usdc.waitForDeployment();
  const usdcAddress = await usdc.getAddress();

  await (await host.connect(hostOwner).setAssetConfig(ZERO, true, AVAX_MIN, AVAX_PER_TX, AVAX_DAILY)).wait();
  await (await host.connect(hostOwner).setAssetConfig(usdcAddress, true, USDC_MIN, USDC_PER_TX, USDC_DAILY)).wait();
  await (await host.connect(hostOwner).unpause()).wait();
  assert.equal(await host.paused(), false);

  // Minimum amount is enforced on deposit.
  await expectRevert(
    () => host.connect(user1).lockNative.staticCall(ethers.id('coco-user-1'), { value: AVAX_MIN - 1n }),
    'BelowMinimum'
  );

  // Native deposit: 1 AVAX is below the AVAX minimum, so use 20 AVAX.
  const lockAmount = ethers.parseEther('20');
  const lockTx = await host.connect(user1).lockNative(ethers.id('coco-user-1'), { value: lockAmount });
  const lockReceipt = await lockTx.wait();
  const lockedEvent = lockReceipt.logs
    .map((log) => { try { return host.interface.parseLog(log); } catch { return null; } })
    .find((e) => e && e.name === 'Locked');
  assert.ok(lockedEvent, 'Locked event missing');
  const hostFee = (lockAmount * 20n) / BPS;
  const platformFee = (lockAmount * 5n) / BPS;
  const netLock = lockAmount - hostFee - platformFee;
  assert.equal(lockedEvent.args.amount, netLock);
  assert.equal(await host.totalLocked(ZERO), netLock);
  assert.equal(await host.pendingHostFees(ZERO), hostFee);
  assert.equal(await host.pendingPlatformFees(ZERO), platformFee);
  assert.equal(await provider.getBalance(hostAddress), lockAmount);

  // ERC-20 deposit.
  await (await usdc.mint(await user1.getAddress(), 2_000_000_000n)).wait();
  await (await usdc.connect(user1).approve(hostAddress, 2_000_000_000n)).wait();
  const usdcLock = 500_000_000n; // 500 USDC
  await (await host.connect(user1).lockERC20(usdcAddress, usdcLock, ethers.id('coco-user-2'))).wait();
  const usdcHostFee = (usdcLock * 20n) / BPS;
  const usdcPlatformFee = (usdcLock * 5n) / BPS;
  const usdcNet = usdcLock - usdcHostFee - usdcPlatformFee;
  assert.equal(await host.totalLocked(usdcAddress), usdcNet);
  assert.equal(await host.pendingHostFees(usdcAddress), usdcHostFee);
  assert.equal(await host.pendingPlatformFees(usdcAddress), usdcPlatformFee);

  // EIP-712 withdrawal.
  const domain = {
    name: 'CocoBridgeHost',
    version: '1',
    chainId: CHAIN_ID,
    verifyingContract: hostAddress,
  };
  const types = {
    Withdrawal: [
      { name: 'withdrawalId', type: 'uint256' },
      { name: 'asset', type: 'address' },
      { name: 'recipient', type: 'address' },
      { name: 'amount', type: 'uint256' },
    ],
  };

  async function signWithdrawal(id, asset, recipient, amount, signers) {
    const value = { withdrawalId: id, asset, recipient, amount };
    const digest = await host.withdrawalDigest(id, asset, recipient, amount);
    assert.equal(ethers.TypedDataEncoder.hash(domain, types, value), digest);
    const sigs = [];
    for (const signer of signers) sigs.push(await signer.signTypedData(domain, types, value));
    return ethers.concat(sigs);
  }

  const withdrawGross = netLock;
  const withdrawHostFee = (withdrawGross * 20n) / BPS;
  const withdrawPlatformFee = (withdrawGross * 5n) / BPS;
  const withdrawNet = withdrawGross - withdrawHostFee - withdrawPlatformFee;
  const recipient = await user2.getAddress();
  const before = await provider.getBalance(recipient);
  const sigs = await signWithdrawal(42n, ZERO, recipient, withdrawGross, relayers.slice(0, 3));
  await (await host.connect(outsider).releaseNative(42n, recipient, withdrawGross, sigs)).wait();
  const after = await provider.getBalance(recipient);
  assert.equal(after - before, withdrawNet);
  assert.equal(await host.totalLocked(ZERO), 0n);
  assert.equal(await host.pendingHostFees(ZERO), hostFee + withdrawHostFee);
  assert.equal(await host.pendingPlatformFees(ZERO), platformFee + withdrawPlatformFee);

  // Replay.
  await expectRevert(
    () => host.releaseNative.staticCall(42n, recipient, withdrawGross, sigs),
    'AlreadyProcessed'
  );

  // Below-minimum withdrawal.
  await expectRevert(
    () => host.releaseNative.staticCall(43n, recipient, AVAX_MIN - 1n, sigs),
    'BelowMinimum'
  );

  // Insufficient signatures.
  const sigs2 = await signWithdrawal(44n, ZERO, recipient, AVAX_MIN, relayers.slice(0, 2));
  await expectRevert(
    () => host.releaseNative.staticCall(44n, recipient, AVAX_MIN, sigs2),
    'InsufficientSignatures'
  );

  // Duplicate signer.
  const dup = await signWithdrawal(45n, ZERO, recipient, AVAX_MIN, [relayers[0], relayers[0], relayers[1]]);
  await expectRevert(
    () => host.releaseNative.staticCall(45n, recipient, AVAX_MIN, dup),
    'DuplicateSigner'
  );

  // Non-relayer signer.
  const bad = await signWithdrawal(46n, ZERO, recipient, AVAX_MIN, [relayers[0], relayers[1], ethers.Wallet.createRandom()]);
  await expectRevert(
    () => host.releaseNative.staticCall(46n, recipient, AVAX_MIN, bad),
    'NotRelayer'
  );

  // ERC-20 release. The user can only burn the net amount minted on deposit.
  const usdcOut = usdcNet;
  const usdcOutHostFee = (usdcOut * 20n) / BPS;
  const usdcOutPlatformFee = (usdcOut * 5n) / BPS;
  const usdcOutNet = usdcOut - usdcOutHostFee - usdcOutPlatformFee;
  const usdcBefore = await usdc.balanceOf(recipient);
  const usdcSigs = await signWithdrawal(47n, usdcAddress, recipient, usdcOut, [relayers[2], relayers[3], relayers[4]]);
  await (await host.connect(outsider).releaseERC20(47n, usdcAddress, recipient, usdcOut, usdcSigs)).wait();
  assert.equal(await usdc.balanceOf(recipient), usdcBefore + usdcOutNet);
  assert.equal(await host.totalLocked(usdcAddress), 0n);

  // Fee release splits 50/50 to host and platform recipients.
  const hostTaxesBefore = await provider.getBalance(hostTaxes);
  const hostExpensesBefore = await provider.getBalance(hostExpenses);
  const platformTaxesBefore = await provider.getBalance(platformTaxes);
  const platformExpensesBefore = await provider.getBalance(platformExpenses);
  const pendingHost = await host.pendingHostFees(ZERO);
  const pendingPlatform = await host.pendingPlatformFees(ZERO);
  await (await host.connect(outsider).releaseFees(ZERO)).wait();
  assert.equal(await host.pendingHostFees(ZERO), 0n);
  assert.equal(await host.pendingPlatformFees(ZERO), 0n);
  assert.equal((await provider.getBalance(hostTaxes)) - hostTaxesBefore, pendingHost / 2n);
  assert.equal((await provider.getBalance(hostExpenses)) - hostExpensesBefore, pendingHost - pendingHost / 2n);
  assert.equal((await provider.getBalance(platformTaxes)) - platformTaxesBefore, pendingPlatform / 2n);
  assert.equal((await provider.getBalance(platformExpenses)) - platformExpensesBefore, pendingPlatform - pendingPlatform / 2n);

  // Sweep only surplus, and only to host taxes. Donate USDC to create surplus.
  await (await usdc.mint(hostAddress, 10_000_000n)).wait();
  await expectRevert(
    () => host.connect(hostOwner).sweep.staticCall(usdcAddress, outsider, 1n),
    'InvalidRecipient'
  );
  const surplus = 10_000_000n;
  const hostTaxesUsdcBefore = await usdc.balanceOf(hostTaxes);
  await (await host.connect(hostOwner).sweep(usdcAddress, hostTaxes, surplus)).wait();
  assert.equal(await usdc.balanceOf(hostTaxes), hostTaxesUsdcBefore + surplus);
  await expectRevert(
    () => host.connect(hostOwner).sweep.staticCall(usdcAddress, hostTaxes, 1n),
    'NothingToSweep'
  );

  // Pause: platform admin can pause, host owner can unpause, platform admin cannot.
  await (await host.connect(platformAdminSigner).pause()).wait();
  assert.equal(await host.paused(), true);
  await expectRevert(() => host.connect(platformAdminSigner).unpause.staticCall(), 'OwnableUnauthorizedAccount');
  await (await host.connect(hostOwner).unpause()).wait();
  assert.equal(await host.paused(), false);

  // Gas-price ceiling setter (the revert path is exercised on a live RPC).
  await (await host.connect(platformAdminSigner).setMaxGasPrice(1n)).wait();
  assert.equal(await host.maxGasPrice(), 1n);
  await (await host.connect(platformAdminSigner).setMaxGasPrice(50_000_000_000n)).wait();
  assert.equal(await host.maxGasPrice(), 50_000_000_000n);

  // Caps.
  await expectRevert(
    () => host.connect(user1).lockNative.staticCall(ethers.id('coco-user-4'), { value: AVAX_PER_TX + 1n }),
    'CapExceeded'
  );

  console.log('host contract tests passed');
  await new Promise((resolve) => server.close(resolve));
}

main().catch((err) => {
  console.error('FAILED', err);
  process.exit(1);
});
