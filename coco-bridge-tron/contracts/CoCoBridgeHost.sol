// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title CoCo Bridge Host — TRON/TVM side
/// @notice Isolated host bridge for TRC-20 assets. Relayers use an on-chain
///         propose/approve flow, so M-of-N is enforced without EIP-712.
///         Fees are collected in the bridged TRC-20 token and sent to
///         host/platform Taxes and Expenses.
contract CoCoBridgeHost {
    uint256 public constant BPS = 10_000;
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
        uint256 totalLocked;
    }

    struct Withdrawal {
        address token;
        address user;
        uint256 amount;
        uint256 approvals;
        bool processed;
    }

    address public owner;
    address private _ownerCandidate;
    address public platformAdmin;
    address public hostTaxes;
    address public hostExpenses;
    address public platformTaxes;
    address public platformExpenses;
    uint256 public hostFeeBps;
    uint256 public platformFeeBps;

    mapping(address => bool) public isRelayer;
    address[] private _relayers;
    uint256 public threshold;

    mapping(address => AssetConfig) public assetConfig;
    mapping(uint256 => Withdrawal) public withdrawals;
    mapping(uint256 => mapping(address => bool)) public approved;

    bool public paused;
    uint256 public depositNonce;

    event Locked(
        uint256 indexed nonce,
        address indexed token,
        address indexed sender,
        uint256 netAmount,
        bytes32 cocoAddress
    );
    event FeesAccrued(address indexed token, uint256 hostFee, uint256 platformFee);
    event WithdrawalProposed(
        uint256 indexed withdrawalId,
        address indexed token,
        address indexed user,
        uint256 amount
    );
    event WithdrawalApproved(
        uint256 indexed withdrawalId,
        address indexed relayer,
        uint256 approvals
    );
    event WithdrawalReleased(
        uint256 indexed withdrawalId,
        address indexed token,
        address indexed user,
        uint256 netAmount
    );
    event RelayerSet(address indexed relayer, bool allowed);
    event ThresholdChanged(uint256 threshold);
    event AssetConfigChanged(
        address indexed token,
        bool supported,
        uint256 minAmount,
        uint256 perTxCap,
        uint256 dailyCap
    );
    event Paused(bool paused);
    event FeeConfigChanged(uint256 hostFeeBps, address hostTaxes, address hostExpenses);
    event Swept(address indexed token, address indexed to, uint256 amount);
    event OwnershipTransferStarted(address indexed previousOwner, address indexed newOwner);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    error NotOwner();
    error NotRelayer();
    error BridgePaused();
    error UnsupportedAsset();
    error InvalidAmount();
    error BelowMinimum();
    error CapExceeded();
    error InvalidThreshold();
    error AlreadyApproved();
    error AlreadyProcessed();
    error InsufficientLocked();
    error NothingToSweep();
    error InvalidRecipient();
    error TransferFailed();

    uint256 private _reentrancy = 1;
    modifier nonReentrant() {
        require(_reentrancy == 1, "reentrant");
        _reentrancy = 2;
        _;
        _reentrancy = 1;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyRelayer() {
        if (!isRelayer[msg.sender]) revert NotRelayer();
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert BridgePaused();
        _;
    }

    constructor(
        address _owner,
        address _hostTaxes,
        address _hostExpenses,
        address _platformTaxes,
        address _platformExpenses,
        address _platformAdmin,
        uint256 _hostFeeBps,
        uint256 _platformFeeBps,
        address[] memory relayers_,
        uint256 _threshold
    ) {
        require(_owner != address(0), "owner zero");
        require(_hostTaxes != address(0), "host taxes zero");
        require(_hostExpenses != address(0), "host expenses zero");
        require(_platformTaxes != address(0), "platform taxes zero");
        require(_platformExpenses != address(0), "platform expenses zero");
        require(_platformAdmin != address(0), "platform admin zero");
        require(_hostFeeBps <= MAX_HOST_FEE_BPS, "host fee");
        require(_platformFeeBps <= MAX_PLATFORM_FEE_BPS, "platform fee");

        owner = _owner;
        hostTaxes = _hostTaxes;
        hostExpenses = _hostExpenses;
        platformTaxes = _platformTaxes;
        platformExpenses = _platformExpenses;
        platformAdmin = _platformAdmin;
        hostFeeBps = _hostFeeBps;
        platformFeeBps = _platformFeeBps;
        _setRelayers(relayers_, _threshold);

        paused = true;
        emit Paused(true);
    }

    // ── Admin ──────────────────────────────────────────────────────────

    function setRelayers(address[] calldata relayers_, uint256 newThreshold) external onlyOwner {
        _setRelayers(relayers_, newThreshold);
    }

    function setFeeConfig(
        uint256 newHostFeeBps,
        address newHostTaxes,
        address newHostExpenses
    ) external onlyOwner {
        require(newHostFeeBps <= MAX_HOST_FEE_BPS, "host fee");
        require(newHostTaxes != address(0), "host taxes zero");
        require(newHostExpenses != address(0), "host expenses zero");
        hostFeeBps = newHostFeeBps;
        hostTaxes = newHostTaxes;
        hostExpenses = newHostExpenses;
        emit FeeConfigChanged(newHostFeeBps, newHostTaxes, newHostExpenses);
    }

    function setAssetConfig(
        address token,
        bool supported,
        uint256 minAmount,
        uint256 perTxCap,
        uint256 dailyCap
    ) external onlyOwner {
        require(token != address(0), "token zero");
        require(dailyCap == 0 || perTxCap == 0 || perTxCap <= dailyCap, "cap");
        require(perTxCap == 0 || minAmount <= perTxCap, "min");
        AssetConfig storage cfg = assetConfig[token];
        cfg.supported = supported;
        cfg.minAmount = minAmount;
        cfg.perTxCap = perTxCap;
        cfg.dailyCap = dailyCap;
        emit AssetConfigChanged(token, supported, minAmount, perTxCap, dailyCap);
    }

    function pause() external {
        if (msg.sender != owner && msg.sender != platformAdmin) revert NotOwner();
        paused = true;
        emit Paused(true);
    }

    function unpause() external onlyOwner {
        paused = false;
        emit Paused(false);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        require(newOwner != address(0), "new owner zero");
        _ownerCandidate = newOwner;
        emit OwnershipTransferStarted(owner, newOwner);
    }

    function acceptOwnership() external {
        require(msg.sender == _ownerCandidate, "not candidate");
        address previous = owner;
        owner = _ownerCandidate;
        _ownerCandidate = address(0);
        emit OwnershipTransferred(previous, owner);
    }

    /// @notice Rescue only surplus above locked principal. Locked user funds
    ///         can never be swept.
    function sweep(address token, address to, uint256 amount) external onlyOwner nonReentrant {
        if (to != hostTaxes) revert InvalidRecipient();
        if (amount == 0) revert InvalidAmount();
        uint256 balance = _balanceOf(token, address(this));
        uint256 locked = assetConfig[token].totalLocked;
        if (balance <= locked) revert NothingToSweep();
        if (amount > balance - locked) revert NothingToSweep();
        _safeTransfer(token, to, amount);
        emit Swept(token, to, amount);
    }

    // ── Deposits ───────────────────────────────────────────────────────

    function lockTokens(
        address token,
        uint256 amount,
        bytes32 cocoAddress
    ) external whenNotPaused nonReentrant {
        if (token == address(0)) revert UnsupportedAsset();
        if (amount == 0) revert InvalidAmount();
        if (cocoAddress == bytes32(0)) revert InvalidRecipient();
        AssetConfig storage cfg = assetConfig[token];
        if (!cfg.supported) revert UnsupportedAsset();
        if (amount < cfg.minAmount) revert BelowMinimum();
        _spendCap(cfg, amount, true);

        uint256 before = _balanceOf(token, address(this));
        _safeTransferFrom(token, msg.sender, address(this), amount);
        uint256 received = _balanceOf(token, address(this)) - before;
        if (received != amount) revert InvalidAmount();

        (uint256 net, uint256 hostFee, uint256 platformFee) = _splitFee(amount);
        _payFees(token, hostFee, platformFee);
        cfg.totalLocked += net;

        uint256 nonce = depositNonce++;
        emit Locked(nonce, token, msg.sender, net, cocoAddress);
        emit FeesAccrued(token, hostFee, platformFee);
    }

    // ── Withdrawals ────────────────────────────────────────────────────

    function proposeWithdrawal(
        uint256 id,
        address token,
        address user,
        uint256 amount
    ) external onlyRelayer whenNotPaused {
        if (withdrawals[id].token != address(0)) revert AlreadyProcessed();
        if (token == address(0)) revert UnsupportedAsset();
        if (user == address(0)) revert InvalidRecipient();
        if (amount == 0) revert InvalidAmount();
        AssetConfig storage cfg = assetConfig[token];
        if (!cfg.supported) revert UnsupportedAsset();
        if (amount < cfg.minAmount) revert BelowMinimum();
        if (amount > cfg.totalLocked) revert InsufficientLocked();
        _spendCap(cfg, amount, false);

        withdrawals[id] = Withdrawal({
            token: token,
            user: user,
            amount: amount,
            approvals: 0,
            processed: false
        });
        emit WithdrawalProposed(id, token, user, amount);
    }

    /// @notice Relayer approval. The threshold-th approval releases the net
    ///         amount and marks the withdrawal processed.
    function approveWithdrawal(uint256 id) external onlyRelayer nonReentrant {
        Withdrawal storage w = withdrawals[id];
        if (w.token == address(0)) revert InvalidAmount();
        if (w.processed) revert AlreadyProcessed();
        if (approved[id][msg.sender]) revert AlreadyApproved();
        approved[id][msg.sender] = true;
        w.approvals += 1;
        emit WithdrawalApproved(id, msg.sender, w.approvals);

        if (w.approvals >= threshold) {
            AssetConfig storage cfg = assetConfig[w.token];
            if (w.amount > cfg.totalLocked) revert InsufficientLocked();
            cfg.totalLocked -= w.amount;
            w.processed = true;

            (uint256 net, uint256 hostFee, uint256 platformFee) = _splitFee(w.amount);
            _payFees(w.token, hostFee, platformFee);
            _safeTransfer(w.token, w.user, net);
            emit WithdrawalReleased(id, w.token, w.user, net);
            emit FeesAccrued(w.token, hostFee, platformFee);
        }
    }

    // ── Views ──────────────────────────────────────────────────────────

    function getRelayers() external view returns (address[] memory) {
        return _relayers;
    }

    function relayerCount() external view returns (uint256) {
        return _relayers.length;
    }

    function totalLocked(address token) external view returns (uint256) {
        return assetConfig[token].totalLocked;
    }

    // ── Internals ──────────────────────────────────────────────────────

    function _setRelayers(address[] memory relayers_, uint256 newThreshold) internal {
        for (uint256 i = 0; i < _relayers.length; i++) {
            isRelayer[_relayers[i]] = false;
            emit RelayerSet(_relayers[i], false);
        }
        delete _relayers;

        for (uint256 i = 0; i < relayers_.length; i++) {
            address relayer = relayers_[i];
            require(relayer != address(0), "relayer zero");
            if (isRelayer[relayer]) continue;
            isRelayer[relayer] = true;
            _relayers.push(relayer);
            emit RelayerSet(relayer, true);
        }
        if (newThreshold == 0 || newThreshold > _relayers.length) revert InvalidThreshold();
        threshold = newThreshold;
        emit ThresholdChanged(newThreshold);
    }

    function _splitFee(
        uint256 amount
    ) internal view returns (uint256 net, uint256 hostFee, uint256 platformFee) {
        hostFee = (amount * hostFeeBps) / BPS;
        platformFee = (amount * platformFeeBps) / BPS;
        net = amount - hostFee - platformFee;
    }

    function _payFees(address token, uint256 hostFee, uint256 platformFee) internal {
        if (hostFee > 0) {
            uint256 hostTax = hostFee / 2;
            _safeTransfer(token, hostTaxes, hostTax);
            _safeTransfer(token, hostExpenses, hostFee - hostTax);
        }
        if (platformFee > 0) {
            uint256 platformTax = platformFee / 2;
            _safeTransfer(token, platformTaxes, platformTax);
            _safeTransfer(token, platformExpenses, platformFee - platformTax);
        }
    }

    function _spendCap(AssetConfig storage cfg, uint256 amount, bool deposit) internal {
        if (cfg.perTxCap != 0 && amount > cfg.perTxCap) revert CapExceeded();
        uint256 today = block.timestamp / 1 days;
        if (cfg.day != today) {
            cfg.day = today;
            cfg.depositedToday = 0;
            cfg.releasedToday = 0;
        }
        if (deposit) {
            if (cfg.dailyCap != 0 && cfg.depositedToday + amount > cfg.dailyCap) revert CapExceeded();
            cfg.depositedToday += amount;
        } else {
            if (cfg.dailyCap != 0 && cfg.releasedToday + amount > cfg.dailyCap) revert CapExceeded();
            cfg.releasedToday += amount;
        }
    }

    function _balanceOf(address token, address who) internal view returns (uint256) {
        (bool ok, bytes memory data) = token.staticcall(
            abi.encodeWithSelector(0x70a08231, who)
        );
        require(ok && data.length >= 32, "balanceOf failed");
        return abi.decode(data, (uint256));
    }

    function _safeTransfer(address token, address to, uint256 amount) internal {
        (bool ok, bytes memory data) = token.call(
            abi.encodeWithSelector(0xa9059cbb, to, amount)
        );
        if (!ok || (data.length > 0 && !abi.decode(data, (bool)))) revert TransferFailed();
    }

    function _safeTransferFrom(address token, address from, address to, uint256 amount) internal {
        (bool ok, bytes memory data) = token.call(
            abi.encodeWithSelector(0x23b872dd, from, to, amount)
        );
        if (!ok || (data.length > 0 && !abi.decode(data, (bool)))) revert TransferFailed();
    }
}
