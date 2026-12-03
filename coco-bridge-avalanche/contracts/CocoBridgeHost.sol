// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @title CoCo Bridge Host - Avalanche C-Chain side
/// @notice A user-owned lock-and-mint bridge instance. Users lock AVAX/USDC
///         here; CoCo mints a per-host wrapped asset. Withdrawals burn the
///         wrapped asset on CoCo and release the underlying here against
///         M-of-N relayer signatures.
///
///         Bridge fees are collected on this chain in the source asset, not on
///         CoCo. That is deliberate: C-Chain gas is paid in AVAX, so a host
///         cannot be self-sustaining if all fees are trapped in wAVAX/wUSDC on
///         CoCo. Fees accrue to `pendingHostFees` / `pendingPlatformFees` and
///         are released in one batch by `releaseFees`.
contract CocoBridgeHost is Ownable2Step, ReentrancyGuard, EIP712 {
    using SafeERC20 for IERC20;

    bytes32 public constant WITHDRAWAL_TYPEHASH =
        keccak256("Withdrawal(uint256 withdrawalId,address asset,address recipient,uint256 amount)");

    uint256 public constant BPS_DENOMINATOR = 10_000;
    uint256 public constant MAX_HOST_FEE_BPS = 100; // 1.00%
    uint256 public constant MAX_PLATFORM_FEE_BPS = 25; // 0.25%

    struct AssetConfig {
        bool supported;
        uint256 minAmount;
        uint256 perTxCap;
        uint256 dailyCap;
        uint256 depositedToday;
        uint256 releasedToday;
        uint256 day;
    }

    mapping(address => bool) public isRelayer;
    address[] private _relayers;
    uint256 public relayerCount;
    uint256 public threshold;

    mapping(address => AssetConfig) public assetConfig;
    mapping(uint256 => bool) public processedWithdrawals;
    mapping(address => uint256) public totalLocked;
    mapping(address => uint256) public pendingHostFees;
    mapping(address => uint256) public pendingPlatformFees;

    bool public paused;
    uint256 public depositNonce;

    address public hostTaxes;
    address public hostExpenses;
    address public immutable platformTaxes;
    address public immutable platformExpenses;
    address public immutable platformAdmin;
    uint256 public hostFeeBps;
    uint256 public immutable platformFeeBps;
    uint256 public maxGasPrice;

    // Keep the legacy event signatures so the existing relayer can watch a
    // host contract with the CocoBridgeAvalanche ABI. `amount` is the net
    // amount after fees; FeesAccrued carries the gross fee split.
    event Locked(
        uint256 indexed nonce,
        address indexed asset,
        address indexed sender,
        uint256 amount,
        bytes32 cocoAddress
    );
    event Released(
        uint256 indexed withdrawalId,
        address indexed asset,
        address indexed recipient,
        uint256 amount,
        bytes32 digest
    );
    event FeesAccrued(address indexed asset, uint256 hostFee, uint256 platformFee);
    event RelayerSet(address indexed relayer, bool allowed);
    event ThresholdChanged(uint256 threshold);
    event AssetConfigChanged(
        address indexed asset,
        bool supported,
        uint256 minAmount,
        uint256 perTxCap,
        uint256 dailyCap
    );
    event Paused(bool paused);
    event FeeConfigChanged(uint256 hostFeeBps, address hostTaxes, address hostExpenses);
    event GasPriceLimitChanged(uint256 maxGasPrice);
    event FeesReleased(address indexed asset, uint256 hostAmount, uint256 platformAmount);
    event Swept(address indexed asset, address indexed to, uint256 amount);

    error NotRelayer();
    error InvalidThreshold();
    error InvalidAmount();
    error BelowMinimum();
    error UnsupportedAsset();
    error BridgePaused();
    error CapExceeded();
    error AlreadyProcessed();
    error InsufficientSignatures();
    error DuplicateSigner();
    error InvalidSignature();
    error InvalidRecipient();
    error InsufficientLocked();
    error NothingToSweep();
    error NothingToRelease();
    error ZeroAddress();
    error NativeTransferFailed();
    error InvalidFee();
    error GasPriceTooHigh();
    error Unauthorized();

    constructor(
        address initialOwner,
        address _hostTaxes,
        address _hostExpenses,
        address _platformTaxes,
        address _platformExpenses,
        address _platformAdmin,
        uint256 _hostFeeBps,
        uint256 _platformFeeBps,
        uint256 _maxGasPrice,
        address[] memory relayers,
        uint256 newThreshold
    ) Ownable(initialOwner) EIP712("CocoBridgeHost", "1") {
        if (
            initialOwner == address(0) ||
            _hostTaxes == address(0) ||
            _hostExpenses == address(0) ||
            _platformTaxes == address(0) ||
            _platformExpenses == address(0) ||
            _platformAdmin == address(0)
        ) revert ZeroAddress();
        if (_hostFeeBps > MAX_HOST_FEE_BPS || _platformFeeBps > MAX_PLATFORM_FEE_BPS) {
            revert InvalidFee();
        }

        hostTaxes = _hostTaxes;
        hostExpenses = _hostExpenses;
        platformTaxes = _platformTaxes;
        platformExpenses = _platformExpenses;
        platformAdmin = _platformAdmin;
        hostFeeBps = _hostFeeBps;
        platformFeeBps = _platformFeeBps;
        maxGasPrice = _maxGasPrice;

        _setRelayers(relayers, newThreshold);

        assetConfig[address(0)].supported = true;
        paused = true;
        emit Paused(true);
    }

    /// @dev Reject plain AVAX sends; deposits must use `lockNative`.
    receive() external payable {
        revert InvalidAmount();
    }

    // ------------------------------------------------------------------
    // Admin
    // ------------------------------------------------------------------

    function setRelayers(address[] calldata relayers, uint256 newThreshold) external onlyOwner {
        _setRelayers(relayers, newThreshold);
    }

    function setFeeConfig(
        uint256 newHostFeeBps,
        address newHostTaxes,
        address newHostExpenses
    ) external onlyOwner {
        if (newHostFeeBps > MAX_HOST_FEE_BPS) revert InvalidFee();
        if (newHostTaxes == address(0) || newHostExpenses == address(0)) revert ZeroAddress();
        hostFeeBps = newHostFeeBps;
        hostTaxes = newHostTaxes;
        hostExpenses = newHostExpenses;
        emit FeeConfigChanged(newHostFeeBps, newHostTaxes, newHostExpenses);
    }

    /// @notice Configure support, minimum amount, and caps for an asset.
    /// @dev address(0) is AVAX. Caps and minimums are in the asset's smallest
    ///      unit. A zero cap means unlimited.
    function setAssetConfig(
        address asset,
        bool supported,
        uint256 minAmount,
        uint256 perTxCap,
        uint256 dailyCap
    ) external onlyOwner {
        if (dailyCap != 0 && perTxCap > dailyCap) revert InvalidAmount();
        if (perTxCap != 0 && minAmount > perTxCap) revert InvalidAmount();

        AssetConfig storage config = assetConfig[asset];
        config.supported = supported;
        config.minAmount = minAmount;
        config.perTxCap = perTxCap;
        config.dailyCap = dailyCap;
        emit AssetConfigChanged(asset, supported, minAmount, perTxCap, dailyCap);
    }

    /// @notice Platform-controlled gas ceiling. Protects the relayer gas tank
    ///         from abnormal C-Chain fee spikes.
    function setMaxGasPrice(uint256 newMaxGasPrice) external {
        if (msg.sender != platformAdmin) revert Unauthorized();
        maxGasPrice = newMaxGasPrice;
        emit GasPriceLimitChanged(newMaxGasPrice);
    }

    function pause() external {
        if (msg.sender != owner() && msg.sender != platformAdmin) revert Unauthorized();
        paused = true;
        emit Paused(true);
    }

    function unpause() external onlyOwner {
        paused = false;
        emit Paused(false);
    }

    /// @notice Sweep only the surplus above locked principal and accrued fees.
    ///         Locked user funds and earned fees can never be swept.
    function sweep(address asset, address to, uint256 amount) external onlyOwner nonReentrant {
        if (to != hostTaxes) revert InvalidRecipient();
        if (amount == 0) revert InvalidAmount();

        uint256 balance = asset == address(0)
            ? address(this).balance
            : IERC20(asset).balanceOf(address(this));
        uint256 reserved = totalLocked[asset] + pendingHostFees[asset] + pendingPlatformFees[asset];
        if (balance <= reserved) revert NothingToSweep();
        if (amount > balance - reserved) revert NothingToSweep();

        _send(asset, to, amount);
        emit Swept(asset, to, amount);
    }

    /// @notice Release accrued host/platform fees. Anyone can call; the split
    ///         recipients are fixed on this contract.
    function releaseFees(address asset) external nonReentrant {
        uint256 host = pendingHostFees[asset];
        uint256 platform = pendingPlatformFees[asset];
        if (host == 0 && platform == 0) revert NothingToRelease();

        pendingHostFees[asset] = 0;
        pendingPlatformFees[asset] = 0;

        if (host > 0) {
            uint256 hostTax = host / 2;
            _send(asset, hostTaxes, hostTax);
            _send(asset, hostExpenses, host - hostTax);
        }
        if (platform > 0) {
            uint256 platformTax = platform / 2;
            _send(asset, platformTaxes, platformTax);
            _send(asset, platformExpenses, platform - platformTax);
        }

        emit FeesReleased(asset, host, platform);
    }

    // ------------------------------------------------------------------
    // Deposits (Avalanche -> CoCo)
    // ------------------------------------------------------------------

    /// @notice Lock AVAX and credit the CoCo account `cocoAddress` with the
    ///         net amount after the host and platform fees.
    function lockNative(bytes32 cocoAddress) external payable nonReentrant {
        if (paused) revert BridgePaused();
        if (cocoAddress == bytes32(0)) revert InvalidRecipient();
        _checkGasPrice();
        _validateAmount(address(0), msg.value, true);

        (uint256 net, uint256 hostFee, uint256 platformFee) = _splitFee(msg.value);
        _accrueFees(address(0), hostFee, platformFee);
        totalLocked[address(0)] += net;

        uint256 nonce = depositNonce++;
        emit Locked(nonce, address(0), msg.sender, net, cocoAddress);
        emit FeesAccrued(address(0), hostFee, platformFee);
    }

    /// @notice Lock an ERC-20 (native USDC) and credit `cocoAddress`.
    function lockERC20(address asset, uint256 amount, bytes32 cocoAddress) external nonReentrant {
        if (paused) revert BridgePaused();
        if (asset == address(0)) revert UnsupportedAsset();
        if (cocoAddress == bytes32(0)) revert InvalidRecipient();
        _checkGasPrice();
        _validateAmount(asset, amount, true);

        uint256 before = IERC20(asset).balanceOf(address(this));
        IERC20(asset).safeTransferFrom(msg.sender, address(this), amount);
        uint256 received = IERC20(asset).balanceOf(address(this)) - before;
        if (received != amount) revert InvalidAmount();

        (uint256 net, uint256 hostFee, uint256 platformFee) = _splitFee(amount);
        _accrueFees(asset, hostFee, platformFee);
        totalLocked[asset] += net;

        uint256 nonce = depositNonce++;
        emit Locked(nonce, asset, msg.sender, net, cocoAddress);
        emit FeesAccrued(asset, hostFee, platformFee);
    }

    // ------------------------------------------------------------------
    // Withdrawals (CoCo -> Avalanche)
    // ------------------------------------------------------------------

    /// @notice Release AVAX against a CoCo withdrawal id and M-of-N signatures.
    /// @dev `amount` is the gross amount burned on CoCo. The bridge fee is
    ///      deducted here and the recipient receives the net amount.
    function releaseNative(
        uint256 withdrawalId,
        address payable recipient,
        uint256 amount,
        bytes calldata signatures
    ) external nonReentrant {
        if (paused) revert BridgePaused();
        _checkGasPrice();
        _validateAmount(address(0), amount, false);
        bytes32 digest = _verifyWithdrawal(withdrawalId, address(0), recipient, amount, signatures);
        if (totalLocked[address(0)] < amount) revert InsufficientLocked();
        totalLocked[address(0)] -= amount;

        (uint256 net, uint256 hostFee, uint256 platformFee) = _splitFee(amount);
        _accrueFees(address(0), hostFee, platformFee);

        (bool ok, ) = recipient.call{value: net}("");
        if (!ok) revert NativeTransferFailed();
        emit Released(withdrawalId, address(0), recipient, net, digest);
        emit FeesAccrued(address(0), hostFee, platformFee);
    }

    /// @notice Release an ERC-20 against a CoCo withdrawal id and M-of-N signatures.
    function releaseERC20(
        uint256 withdrawalId,
        address asset,
        address recipient,
        uint256 amount,
        bytes calldata signatures
    ) external nonReentrant {
        if (paused) revert BridgePaused();
        if (asset == address(0)) revert UnsupportedAsset();
        _checkGasPrice();
        _validateAmount(asset, amount, false);
        bytes32 digest = _verifyWithdrawal(withdrawalId, asset, recipient, amount, signatures);
        if (totalLocked[asset] < amount) revert InsufficientLocked();
        totalLocked[asset] -= amount;

        (uint256 net, uint256 hostFee, uint256 platformFee) = _splitFee(amount);
        _accrueFees(asset, hostFee, platformFee);

        IERC20(asset).safeTransfer(recipient, net);
        emit Released(withdrawalId, asset, recipient, net, digest);
        emit FeesAccrued(asset, hostFee, platformFee);
    }

    // ------------------------------------------------------------------
    // Views
    // ------------------------------------------------------------------

    function withdrawalDigest(
        uint256 withdrawalId,
        address asset,
        address recipient,
        uint256 amount
    ) external view returns (bytes32) {
        return
            _hashTypedDataV4(
                keccak256(abi.encode(WITHDRAWAL_TYPEHASH, withdrawalId, asset, recipient, amount))
            );
    }

    function getRelayers() external view returns (address[] memory) {
        return _relayers;
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    function pendingFees(address asset) external view returns (uint256 host, uint256 platform) {
        return (pendingHostFees[asset], pendingPlatformFees[asset]);
    }

    // ------------------------------------------------------------------
    // Internals
    // ------------------------------------------------------------------

    function _setRelayers(address[] memory relayers, uint256 newThreshold) internal {
        for (uint256 i = 0; i < _relayers.length; i++) {
            isRelayer[_relayers[i]] = false;
            emit RelayerSet(_relayers[i], false);
        }
        delete _relayers;

        for (uint256 i = 0; i < relayers.length; i++) {
            address relayer = relayers[i];
            if (relayer == address(0)) revert ZeroAddress();
            if (isRelayer[relayer]) continue;
            isRelayer[relayer] = true;
            _relayers.push(relayer);
            emit RelayerSet(relayer, true);
        }

        relayerCount = _relayers.length;
        if (newThreshold == 0 || newThreshold > relayerCount) revert InvalidThreshold();
        threshold = newThreshold;
        emit ThresholdChanged(newThreshold);
    }

    function _checkGasPrice() internal view {
        if (maxGasPrice != 0 && tx.gasprice > maxGasPrice) revert GasPriceTooHigh();
    }

    function _validateAmount(address asset, uint256 amount, bool deposit) internal {
        if (amount == 0) revert InvalidAmount();
        AssetConfig storage config = assetConfig[asset];
        if (!config.supported) revert UnsupportedAsset();
        if (amount < config.minAmount) revert BelowMinimum();
        _spendCap(asset, amount, deposit);
    }

    function _spendCap(address asset, uint256 amount, bool deposit) internal {
        AssetConfig storage config = assetConfig[asset];

        uint256 today = block.timestamp / 1 days;
        if (config.day != today) {
            config.day = today;
            config.depositedToday = 0;
            config.releasedToday = 0;
        }

        if (config.perTxCap != 0 && amount > config.perTxCap) revert CapExceeded();
        if (deposit) {
            if (config.dailyCap != 0 && config.depositedToday + amount > config.dailyCap) {
                revert CapExceeded();
            }
            config.depositedToday += amount;
        } else {
            if (config.dailyCap != 0 && config.releasedToday + amount > config.dailyCap) {
                revert CapExceeded();
            }
            config.releasedToday += amount;
        }
    }

    function _splitFee(
        uint256 amount
    ) internal view returns (uint256 net, uint256 hostFee, uint256 platformFee) {
        hostFee = (amount * hostFeeBps) / BPS_DENOMINATOR;
        platformFee = (amount * platformFeeBps) / BPS_DENOMINATOR;
        net = amount - hostFee - platformFee;
    }

    function _accrueFees(address asset, uint256 hostFee, uint256 platformFee) internal {
        if (hostFee > 0) pendingHostFees[asset] += hostFee;
        if (platformFee > 0) pendingPlatformFees[asset] += platformFee;
    }

    function _verifyWithdrawal(
        uint256 withdrawalId,
        address asset,
        address recipient,
        uint256 amount,
        bytes calldata signatures
    ) internal returns (bytes32 digest) {
        if (processedWithdrawals[withdrawalId]) revert AlreadyProcessed();
        if (recipient == address(0)) revert InvalidRecipient();
        if (threshold == 0) revert InvalidThreshold();

        digest = _hashTypedDataV4(
            keccak256(abi.encode(WITHDRAWAL_TYPEHASH, withdrawalId, asset, recipient, amount))
        );

        if (signatures.length == 0 || signatures.length % 65 != 0) revert InvalidSignature();
        uint256 count = signatures.length / 65;
        address[] memory seen = new address[](count);
        uint256 valid = 0;

        for (uint256 i = 0; i < count; i++) {
            (address signer, ECDSA.RecoverError err, ) = ECDSA.tryRecover(
                digest,
                signatures[i * 65:(i + 1) * 65]
            );
            if (err != ECDSA.RecoverError.NoError) revert InvalidSignature();
            if (!isRelayer[signer]) revert NotRelayer();
            for (uint256 j = 0; j < valid; j++) {
                if (seen[j] == signer) revert DuplicateSigner();
            }
            seen[valid++] = signer;
        }

        if (valid < threshold) revert InsufficientSignatures();
        processedWithdrawals[withdrawalId] = true;
    }

    function _send(address asset, address to, uint256 amount) internal {
        if (amount == 0) return;
        if (asset == address(0)) {
            (bool ok, ) = payable(to).call{value: amount}("");
            if (!ok) revert NativeTransferFailed();
        } else {
            IERC20(asset).safeTransfer(to, amount);
        }
    }
}
